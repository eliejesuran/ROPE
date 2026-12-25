import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Alert, AppState } from 'react-native';
import { api, isTransient } from '../services/api';
import { useAuth } from '../services/authContext';
import { drCanSend, wipeConversationCrypto } from '../services/crypto';
import { openSession, hasIdentityAlert, setIdentityAlert } from '../services/session';
import { onConnectionChange } from '../services/connection';
import { outbox } from '../services/outbox';
import { mergePage, upsertMessage, sameList } from '../services/messageList';
import {
  getPlaintext, getHistory, rememberMeta, deleteConversationStore,
} from '../services/messageStore';
import { openReceived, type ReceivedMessage } from '../services/inbox';
import { createCatchUp, fetchMissed, type CatchUp } from '../services/catchUp';
import { refreshConversations } from '../services/conversationCache';
import { contactLabel, originalName } from '../services/contact';
import { getContactBook, setNickname, type ContactBook } from '../services/contactBook';
import { fetchAllMedia } from '../services/media';
import { Conversation, StatusBanner, useMessages, type Message } from '../components/Conversation';
import { ReportReasons, REPORT_HELP } from '../components/ReportReasons';
import { Sheet, SheetAction, SheetField } from '../components/Sheet';
import { OfflineBanner } from '../components/OfflineBanner';
import {
  onNewMessage, offNewMessage, onGroupEvent, offGroupEvent, onReconnect, offReconnect, getSocket,
} from '../services/socket';

/** Tel que le serveur le rend : encore chiffré. */
type ServerMessage = ReceivedMessage & { client_id?: string | null };

interface Props {
  conversation: {
    conversation_id: string;
    contact_id: string;
    display_name: string | null;
    phone_last4: string;
    public_key: string;
    contact_deleted?: boolean;
  };
  /** Noms donnés aux contacts, déjà lus par la liste : pas de nom qui change à l'ouverture. */
  initialBook?: ContactBook | null;
  openAt?: string;                                 // message trouvé par la recherche générale
  onBack: () => void;
}

// 'offline' : pas encore de session, et pas de réseau pour l'établir
type KeyStatus = 'establishing' | 'ready' | 'offline' | 'error';

export default function ChatScreen({ conversation, initialBook, openAt, onBack }: Props) {
  const { user } = useAuth();
  const convId = conversation.conversation_id;
  const [book, setBook] = useState<ContactBook | null>(initialBook ?? null);
  const { messages, setMessages, pending } = useMessages(convId);
  const [keyStatus, setKeyStatus] = useState<KeyStatus>('establishing');
  const [drReady, setDrReady] = useState(false);   // true when CKs exists (can send)
  const [loading, setLoading] = useState(true);
  const [hasMore, setHasMore] = useState(true);    // older pages left to fetch
  const [identityChanged, setIdentityChanged] = useState(false); // reset-protocol banner
  const [blocked, setBlocked] = useState(false);       // contact bloqué par moi
  // Une seule feuille dont le contenu change : iOS n'enchaîne pas bien deux Modal
  const [sheet, setSheet] = useState<'menu' | 'report' | 'rename'>('menu');
  const [sheetOpen, setSheetOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const loadingOlder = useRef(false);
  const countStale = useRef(true);                 // la pastille de l'icône est à recalculer
  const identityRecheckDone = useRef(false);       // one identity re-check per mount
  const identityRecheckRef = useRef<(() => void) | null>(null);
  // Compte supprimé : plus de clés ni de messages côté serveur. L'historique
  // déjà déchiffré reste sur ce téléphone, en lecture seule.
  const contactDeleted = conversation.contact_deleted === true;

  useEffect(() => {
    if (!initialBook) getContactBook().then(setBook);
  }, []);

  // Resolve one message to plaintext.
  // DR keys are single-use (forward secrecy): a message decrypts exactly ONCE,
  // then its plaintext lives in the local store. Order matters:
  //   1. local store hit  → done (covers everything already seen + own sends)
  //   2. own message miss → undecryptable by design (sending-chain key), placeholder
  //   3. never-seen incoming message → decrypt once, persist plaintext (inbox.ts)
  const decryptOnce = useCallback(async (msg: ServerMessage): Promise<Message> => {
    const cached = await getPlaintext(convId, msg.id);
    if (cached !== null) return { ...msg, plaintext: cached };

    if (msg.sender_id === user!.id) {
      // Réponse perdue en route : le message attend encore dans la file d'envoi.
      // Sinon, sa confirmation a pu arriver pendant qu'on cherchait.
      const text = await outbox.recognise(msg) ?? await getPlaintext(convId, msg.id);
      if (text !== null) return { ...msg, plaintext: text };
      return { ...msg, plaintext: '[Envoyé depuis un autre appareil]', error: true };
    }

    try {
      const plaintext = await openReceived(convId, msg);
      // After DR decrypt, the responder may now have a sending chain
      const canSend = await drCanSend(convId);
      setDrReady(canSend);
      if (canSend) outbox.kick();
      return { ...msg, plaintext };
    } catch {
      // Lost a race: a concurrent path (socket vs catch-up fetch) may have
      // decrypted this exact message while we waited on the ratchet lock —
      // its single-use key is consumed but the plaintext is already cached.
      const late = await getPlaintext(convId, msg.id);
      if (late !== null) return { ...msg, plaintext: late };
      // A fresh message we can't decrypt can mean the peer rebuilt the session
      // (reinstall, new init) — reconcile once with the server.
      identityRecheckRef.current?.();
      return { ...msg, plaintext: '[Clé incorrecte ou manquante]', error: true };
    }
  }, [convId, user]);

  // One decryption per message id at a time: the socket and a reload can hand
  // us the same message concurrently, and its single-use key only works once.
  // Concurrent callers share the same result instead of racing for the key.
  const decryptInFlight = useRef(new Map<string, Promise<Message>>());
  const decrypt = useCallback((msg: ServerMessage): Promise<Message> => {
    const pending = decryptInFlight.current.get(msg.id);
    if (pending) return pending;
    const run = decryptOnce(msg).finally(() => decryptInFlight.current.delete(msg.id));
    decryptInFlight.current.set(msg.id, run);
    return run;
  }, [decryptOnce]);

  // Merge: keep what isn't in this page (live arrivals, older pages), never
  // downgrade a decrypted message to an error, restore chronological order
  const showMessages = useCallback((page: Message[]) => {
    setMessages(prev => {
      const merged = mergePage(prev, page);
      return sameList(merged, prev) ? prev : merged;
    });
  }, [setMessages]);

  // What this phone already knows, without waiting for the network
  const loadLocal = useCallback(async () => {
    const local = await getHistory(convId).catch(() => []);   // never blocks the session
    if (local.length === 0) return;
    showMessages(local);
    setLoading(false);
  }, [convId, showMessages]);

  // Conversation lue ici, messages arrivés ailleurs : la pastille suit
  const refreshCount = useCallback(() => {
    countStale.current = false;
    refreshConversations(user!.id, convId).catch(() => { countStale.current = true; });
  }, [convId, user]);

  // Non lus à la première ouverture, demandés avant que la lecture ne les efface
  const unreadAtFirst = useRef<number | null>(null);

  // One catch-up pass. Throws when the server can't be reached: createCatchUp
  // decides when to run it, and retries it (services/catchUp.ts).
  const loadMissed = useCallback(async () => {
    try {
      const local = await getHistory(convId);
      if (local.length === 0) {
        unreadAtFirst.current ??= (await refreshConversations(user!.id))
          .find(c => c.conversation_id === convId)?.unread_count ?? 0;
      }
      const { messages: raw, reachedStart } = await fetchMissed<ServerMessage>(
        async before => (await api.messages.get(convId, before)).messages,
        local, undefined, undefined,
        read => read.filter(m => m.sender_id !== user!.id).length >= (unreadAtFirst.current ?? 0),
      );
      if (reachedStart) setHasMore(false);
      const decrypted: Message[] = [];
      for (const msg of raw) {
        decrypted.push(await decrypt(msg));
      }
      await rememberMeta(convId, raw);
      showMessages(decrypted);
      getHistory(convId).then(all => fetchAllMedia(convId, all)).catch(() => {});
      if (countStale.current) refreshCount();
    } catch (err: any) {
      console.warn('Failed to load messages', err.message);
      throw err;
    } finally {
      setLoading(false);
    }
  }, [convId, user, decrypt, showMessages, refreshCount]);

  // Pagination: fetch the previous page when the user scrolls to the top
  const loadOlder = useCallback(async () => {
    if (contactDeleted || loadingOlder.current || !hasMore || messages.length === 0) return;
    loadingOlder.current = true;
    try {
      const { messages: raw } = await api.messages.get(convId, messages[0].sent_at);
      if (raw.length < 50) setHasMore(false);
      if (raw.length === 0) return;
      const older: Message[] = [];
      for (const msg of raw) {
        older.push(await decrypt(msg));
      }
      await rememberMeta(convId, raw);
      setMessages(prev => {
        const have = new Set(prev.map(m => m.id));
        return [...older.filter(o => !have.has(o.id)), ...prev];
      });
    } catch (err: any) {
      console.warn('Failed to load older messages', err.message);
    } finally {
      loadingOlder.current = false;
    }
  }, [convId, contactDeleted, decrypt, hasMore, messages]);

  // ── Session establishment (X3DH + DR) — includes the reset protocol ───────
  const sessionFailed = useRef(false);   // to retry once the network is back
  const establishSession = useCallback(async () => {
    // Session déjà en place : elle sert pendant qu'on la vérifie
    const usable = await drCanSend(convId);
    setDrReady(usable);
    setKeyStatus(usable ? 'ready' : 'establishing');
    try {
      await openSession(convId, user!.id, conversation.contact_id, api.keys);
      setDrReady(await drCanSend(convId));
      sessionFailed.current = false;
      setKeyStatus('ready');
      outbox.kick();
    } catch (err: any) {
      console.warn('[X3DH] Session establishment failed', err.message);
      sessionFailed.current = true;
      setKeyStatus(isTransient(err) ? 'offline' : 'error');
    }
    if (await hasIdentityAlert(convId)) setIdentityChanged(true);
  }, [convId, conversation.contact_id, user]);

  useEffect(() => {
    if (contactDeleted) {
      loadLocal().finally(() => setLoading(false));
      return;
    }

    const catchUp: CatchUp = createCatchUp(loadMissed, isTransient);
    // Network back: a session that could not be established offline comes first,
    // messages can't be decrypted without it
    const resume = async () => {
      countStale.current = true;
      if (sessionFailed.current) await establishSession();
      await catchUp.request();
    };

    identityRecheckDone.current = false;
    // A fresh message we couldn't decrypt while the conversation is open can
    // mean the peer rebuilt the session (reinstall, new identity, or a new
    // init with the same identity). One reconciliation per mount: ensureSession
    // keeps the session if the server confirms it, otherwise rebuilds it, then
    // we catch up — the failed message becomes decryptable if it belongs to
    // the server's current session.
    identityRecheckRef.current = () => {
      if (identityRecheckDone.current) return;
      identityRecheckDone.current = true;
      (async () => {
        try {
          await establishSession();
          await catchUp.request();
        } catch { /* offline — ignore */ }
      })();
    };

    (async () => {
      await loadLocal();
      await establishSession();
      await catchUp.request();
    })();

    onNewMessage(async (msg: any) => {
      if (msg.conversationId !== convId) { refreshCount(); return; }
      const normalised: ServerMessage = {
        id:             msg.id,
        sender_id:      msg.senderId || msg.sender_id,
        ciphertext:     msg.ciphertext,
        iv:             msg.iv,
        ratchet_header: msg.ratchetHeader ?? msg.ratchet_header ?? null,
        sent_at:        msg.sentAt || msg.sent_at,
        expires_at:     msg.expiresAt ?? msg.expires_at ?? null,
      };
      const decrypted = await decrypt(normalised);
      // Dedup with loadMissed; an error placeholder is upgraded, never the reverse
      setMessages(prev => upsertMessage(prev, decrypted));
      getSocket()?.emit('message:read', { messageId: msg.id, conversationId: convId });
    });

    onGroupEvent(() => refreshCount());

    // Catch-up: iOS drops the socket in background, and push doesn't reach
    // Expo Go — messages sent meanwhile only exist on the server. Refetch on
    // reconnect/foreground + a light poll while the conversation is open;
    // the local store makes each pass cheap and idempotent (cache hits).
    onReconnect(resume);
    // Réseau revenu sans le socket : la session manquante est établie quand même
    const offConnection = onConnectionChange(offline => {
      if (!offline && sessionFailed.current) resume();
    });
    const appStateSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') resume();
    });
    // Filet de sécurité seulement : le socket livre les messages en temps réel.
    // On ne rafraîchit par polling que lorsque le socket est déconnecté, pour
    // ne pas consommer le quota de requêtes à chaque ouverture de conversation.
    // Jamais en arrière-plan (Android) : ce qui est récupéré compte comme lu.
    const pollId = setInterval(() => {
      if (AppState.currentState === 'active' && !getSocket()?.connected) catchUp.request();
    }, 8000);

    return () => {
      catchUp.stop();
      offNewMessage();
      offGroupEvent();
      offReconnect();
      offConnection();
      appStateSub.remove();
      clearInterval(pollId);
    };
  }, [convId]);

  // Identité changée, découverte par la file d'envoi pendant que l'écran est ouvert
  const refused = pending.filter(p => p.refused).length;
  useEffect(() => {
    if (refused) hasIdentityAlert(convId).then(on => { if (on) setIdentityChanged(true); });
  }, [refused, convId]);

  // L'alerte de changement d'identité a été vue : elle ne revient pas
  useEffect(() => {
    if (!identityChanged) return;
    return () => { setIdentityAlert(convId, false).catch(() => {}); };
  }, [identityChanged, convId]);

  // ── Signalement et blocage ────────────────────────────────────────────────
  const contactId = conversation.contact_id;

  useEffect(() => {
    if (contactDeleted) return;
    api.moderation.blockedIds()
      .then(ids => setBlocked(ids.includes(contactId)))
      .catch(() => {});
  }, [contactId, contactDeleted]);

  const toggleBlock = () => {
    if (blocked) {
      api.moderation.unblock(contactId)
        .then(() => setBlocked(false))
        .catch((err: any) => Alert.alert('Échec', err.message));
      return;
    }
    Alert.alert(
      'Bloquer ce contact ?',
      'Vous ne recevrez plus ses messages et il ne pourra plus vous écrire. Vous pourrez le débloquer à tout moment.',
      [
        { text: 'Annuler', style: 'cancel' },
        {
          text: 'Bloquer',
          style: 'destructive',
          onPress: () => api.moderation.block(contactId)
            .then(() => setBlocked(true))
            .catch((err: any) => Alert.alert('Échec', err.message)),
        },
      ]
    );
  };

  // Compte supprimé : le serveur n'a plus rien, tout est sur ce téléphone.
  // Sans historique local, la liste n'affiche plus la conversation.
  const confirmDeleteConversation = () => {
    Alert.alert(
      'Supprimer la conversation ?',
      'Les messages seront effacés de ce téléphone. Cette action est irréversible.',
      [
        { text: 'Annuler', style: 'cancel' },
        {
          text: 'Supprimer',
          style: 'destructive',
          onPress: async () => {
            await outbox.removeConversation(convId);
            await deleteConversationStore(convId);
            await wipeConversationCrypto(convId);
            onBack();
          },
        },
      ]
    );
  };

  const saveNickname = async (name: string) => {
    setSheetOpen(false);
    try {
      setBook(await setNickname(contactId, name));
    } catch {
      Alert.alert('Nom non enregistré', 'Réessayez dans un instant.');
    }
  };

  const closeSearch = useCallback(() => setSearching(false), []);

  const nameOf = useCallback((senderId: string) =>
    (senderId === user!.id ? 'Vous' : contactLabel(conversation, book)), [user, conversation, book]);

  const isEstablished = keyStatus === 'ready';
  // Sans réseau, on écrit quand même : le message attend dans la file d'envoi
  const waitingForContact = isEstablished && !drReady;
  const hasNickname = !!book?.nicknames[contactId];

  return (
    <Conversation
      convId={convId}
      selfId={user!.id}
      title={contactLabel(conversation, book)}
      subtitle={contactDeleted ? 'Historique conservé sur ce téléphone'
        : keyStatus === 'establishing' ? '🔄 Chiffrement en cours…'
        : keyStatus === 'error'      ? '⚠️ Chiffrement non établi'
        : keyStatus === 'offline'    ? '⏳ En attente de connexion…'
        : !drReady                   ? '⏳ En attente du premier message…'
        :                             '🔒 Chiffré de bout en bout'}
      busy={!contactDeleted && keyStatus === 'establishing'}
      menuLabel="Options du contact"
      onMenu={() => { setSheet('menu'); setSheetOpen(true); }}
      onBack={onBack}
      messages={messages}
      pending={pending}
      loading={loading}
      nameOf={nameOf}
      onStartReached={loadOlder}
      readOnly={contactDeleted}
      canWrite={keyStatus !== 'error' && !waitingForContact && !blocked}
      placeholder={
        blocked                       ? 'Contact bloqué'
        : keyStatus === 'error'       ? 'Chiffrement non disponible'
        : waitingForContact           ? 'En attente du premier message…'
        :                              'Message…'
      }
      hiddenHelp="Un message caché ne s'affiche que si votre contact le touche. La liste des conversations n'en montre rien."
      send={message => outbox.add({ convId, contactId, ...message })}
      searching={searching}
      onSearchEnd={closeSearch}
      openAt={openAt}
      banners={<>
        {!contactDeleted && (
          <OfflineBanner text="Pas de connexion. Vos messages partiront dès son retour." />
        )}
        {contactDeleted && (
          <StatusBanner kind="warn">
            Ce contact a supprimé son compte. Vous pouvez relire vos messages, mais plus lui écrire.
          </StatusBanner>
        )}
        {blocked && (
          <StatusBanner kind="warn">Contact bloqué. Débloquez-le pour échanger à nouveau.</StatusBanner>
        )}
        {!contactDeleted && keyStatus === 'establishing' && (
          <StatusBanner>Établissement du chiffrement de bout en bout…</StatusBanner>
        )}
        {keyStatus === 'error' && (
          <StatusBanner kind="error">
            Impossible d'établir le chiffrement. Demandez à votre contact de rouvrir l'app.
          </StatusBanner>
        )}
        {identityChanged && (
          <StatusBanner kind="warn">
            🔑 L'identité de votre contact a changé (réinstallation ou nouvel appareil).
            Le chiffrement a été ré-établi avec ses nouvelles clés.
          </StatusBanner>
        )}
        {waitingForContact && (
          <StatusBanner>En attente du premier message de votre contact pour activer l'envoi.</StatusBanner>
        )}
      </>}
    >
      <Sheet
        visible={sheetOpen}
        title={sheet === 'rename' ? 'Modifier le nom'
          : sheet === 'report' ? 'Signaler ce contact'
          : contactLabel(conversation, book)}
        text={sheet === 'rename'
          ? `Ce nom n'est visible que par vous, sur ce téléphone. Laissez vide pour revenir à « ${originalName(conversation, book)} ».`
          : sheet === 'report' ? REPORT_HELP
          : contactDeleted ? undefined
          : `Numéro se terminant par ${conversation.phone_last4}`}
        onClose={() => setSheetOpen(false)}
      >
        {sheet === 'menu' && (
          <SheetAction
            label="Rechercher un message"
            onPress={() => { setSheetOpen(false); setSearching(true); }}
          />
        )}
        {sheet === 'menu' && !contactDeleted && (
          <SheetAction label="Modifier le nom" onPress={() => setSheet('rename')} />
        )}
        {sheet === 'menu' && !contactDeleted && hasNickname && (
          <SheetAction
            label={`Rétablir le nom d'origine : ${originalName(conversation, book)}`}
            onPress={() => saveNickname('')}
          />
        )}
        {sheet === 'menu' && <SheetAction label="Signaler" onPress={() => setSheet('report')} />}
        {sheet === 'menu' && (contactDeleted
          ? <SheetAction
              label="Supprimer la conversation"
              destructive
              onPress={() => { setSheetOpen(false); confirmDeleteConversation(); }}
            />
          : <SheetAction
              label={blocked ? 'Débloquer' : 'Bloquer'}
              destructive={!blocked}
              onPress={() => { setSheetOpen(false); toggleBlock(); }}
            />)}

        {sheet === 'rename' && (
          <SheetField
            label="Nom du contact"
            initial={book?.nicknames[contactId] ?? ''}
            placeholder={originalName(conversation, book)}
            maxLength={40}
            onSave={saveNickname}
          />
        )}

        {sheet === 'report' && (
          <ReportReasons send={reason => api.moderation.report(convId, reason)} onDone={() => setSheetOpen(false)} />
        )}
      </Sheet>
    </Conversation>
  );
}
