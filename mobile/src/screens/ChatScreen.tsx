import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  View, Text, FlatList, TextInput, TouchableOpacity,
  KeyboardAvoidingView, Platform, Alert,
  ActivityIndicator, AppState, Keyboard, ScrollView,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as SecureStore from 'expo-secure-store';
import { api, isTransient } from '../services/api';
import { useAuth } from '../services/authContext';
import {
  decryptMessage,
  hasDRState, drCanSend, drEncrypt, drDecrypt,
  getKnownPeerIk, setKnownPeerIk, wipeConversationCrypto,
  type DRHeader,
} from '../services/crypto';
import { ensureSession } from '../services/session';
import { mergePage, upsertMessage, sameList } from '../services/messageList';
import {
  getPlaintext, setPlaintext, getHistory, rememberMeta, deleteConversationStore,
} from '../services/messageStore';
import { createCatchUp, fetchMissed, type CatchUp } from '../services/catchUp';
import { contactLabel, originalName } from '../services/contact';
import { getContactBook, setNickname, type ContactBook } from '../services/contactBook';
import { createEchoGuard } from '../services/composer';
import { makeStyles, useTheme, TOUCH, TOUCH_PRIMARY, INPUT_RESET } from '../services/theme';
import { Sheet, SheetAction } from '../components/Sheet';
import { useKeyboardOpen } from '../components/useKeyboardOpen';
import { onNewMessage, offNewMessage, onReconnect, offReconnect, getSocket } from '../services/socket';

const TTL_OPTIONS: Array<{ label: string; value: number | null }> = [
  { label: '∞', value: null },
  { label: '1h', value: 3600 },
  { label: '24h', value: 86400 },
  { label: '7j', value: 604800 },
];

interface Message {
  id: string;
  sender_id: string;
  ciphertext: string;
  iv: string;
  ratchet_header?: string | null;
  sent_at: string;
  expires_at?: string | null;
  plaintext?: string;
  error?: boolean;
}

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
  onBack: () => void;
}

type KeyStatus = 'establishing' | 'ready' | 'error';

type ReportReason = 'harassment' | 'spam' | 'illegal' | 'other';

const REPORT_REASONS: Array<{ value: ReportReason; label: string }> = [
  { value: 'harassment', label: 'Harcèlement ou menaces' },
  { value: 'spam', label: 'Spam ou arnaque' },
  { value: 'illegal', label: 'Contenu illégal' },
  { value: 'other', label: 'Autre' },
];

function formatExpiry(expiresAt: string): string {
  const ms = new Date(expiresAt).getTime() - Date.now();
  if (ms <= 0) return 'expiré';
  const secs = Math.floor(ms / 1000);
  if (secs < 3600) return `${Math.floor(secs / 60)}min`;
  if (secs < 86400) return `${Math.floor(secs / 3600)}h`;
  return `${Math.floor(secs / 86400)}j`;
}

export default function ChatScreen({ conversation, initialBook, onBack }: Props) {
  const { user } = useAuth();
  const styles = useStyles();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const keyboardOpen = useKeyboardOpen();
  const [book, setBook] = useState<ContactBook | null>(initialBook ?? null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [ttlIndex, setTtlIndex] = useState(0);
  const [keyStatus, setKeyStatus] = useState<KeyStatus>('establishing');
  const [drReady, setDrReady] = useState(false);   // true when CKs exists (can send)
  const [loading, setLoading] = useState(true);
  const [hasMore, setHasMore] = useState(true);    // older pages left to fetch
  const [tick, setTick] = useState(0);             // re-render driver for 🔥 countdowns
  const [identityChanged, setIdentityChanged] = useState(false); // reset-protocol banner
  const [blocked, setBlocked] = useState(false);       // contact bloqué par moi
  // Une seule feuille dont le contenu change : iOS n'enchaîne pas bien deux Modal
  const [sheet, setSheet] = useState<'menu' | 'report' | 'rename'>('menu');
  const [sheetOpen, setSheetOpen] = useState(false);
  const [nickname, setNicknameInput] = useState('');
  const flatListRef = useRef<FlatList>(null);
  const loadingOlder = useRef(false);
  const suppressAutoScroll = useRef(false);        // pagination prepend must not yank to bottom
  const identityRecheckDone = useRef(false);       // one identity re-check per mount
  const identityRecheckRef = useRef<(() => void) | null>(null);
  const convId = conversation.conversation_id;
  // Compte supprimé : plus de clés ni de messages côté serveur. L'historique
  // déjà déchiffré reste sur ce téléphone, en lecture seule.
  const contactDeleted = conversation.contact_deleted === true;
  const echoGuard = useRef(createEchoGuard()).current;
  // Envois dont la réponse n'est pas (encore) arrivée, par iv. Si elle s'est
  // perdue en route, le message est peut-être quand même sur le serveur : on l'y
  // reconnaît, au lieu de laisser croire à un échec et de le faire renvoyer.
  const unconfirmed = useRef(new Map<string, string>()).current;

  useEffect(() => {
    if (!initialBook) getContactBook().then(setBook);
  }, []);

  // Resolve one message to plaintext.
  // DR keys are single-use (forward secrecy): a message decrypts exactly ONCE,
  // then its plaintext lives in the local store. Order matters:
  //   1. local store hit  → done (covers everything already seen + own sends)
  //   2. own message miss → undecryptable by design (sending-chain key), placeholder
  //   3. never-seen incoming message → decrypt once, persist plaintext
  const decryptOnce = useCallback(async (msg: Message): Promise<Message> => {
    const cached = await getPlaintext(convId, msg.id);
    if (cached !== null) return { ...msg, plaintext: cached };

    if (msg.sender_id === user!.id) {
      const text = unconfirmed.get(msg.iv);
      if (text !== undefined) {
        await setPlaintext(convId, msg.id, text, msg.expires_at,
          { senderId: msg.sender_id, sentAt: msg.sent_at });
        unconfirmed.delete(msg.iv);
        setInput(current => (current.trim() === text ? '' : current));
        return { ...msg, plaintext: text };
      }
      return { ...msg, plaintext: '[Envoyé depuis un autre appareil]', error: true };
    }

    try {
      let plaintext: string;
      if (msg.ratchet_header) {
        const header: DRHeader = JSON.parse(msg.ratchet_header);
        plaintext = await drDecrypt(convId, msg.ciphertext, msg.iv, header);
        // After DR decrypt, the responder may now have a sending chain
        const canSend = await drCanSend(convId);
        setDrReady(canSend);
      } else {
        plaintext = await decryptMessage(msg.ciphertext, msg.iv, convId);
      }
      await setPlaintext(convId, msg.id, plaintext, msg.expires_at,
        { senderId: msg.sender_id, sentAt: msg.sent_at });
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
  const decrypt = useCallback((msg: Message): Promise<Message> => {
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
  }, []);

  // What this phone already knows, without waiting for the network
  const loadLocal = useCallback(async () => {
    const local = await getHistory(convId).catch(() => []);   // never blocks the session
    if (local.length === 0) return;
    showMessages(local.map(m => ({ ...m, ciphertext: '', iv: '' })));
    setLoading(false);
  }, [convId, showMessages]);

  // One catch-up pass. Throws when the server can't be reached: createCatchUp
  // decides when to run it, and retries it (services/catchUp.ts).
  const loadMissed = useCallback(async () => {
    try {
      const { messages: raw, reachedStart } = await fetchMissed<Message>(
        async before => (await api.messages.get(convId, before)).messages,
        await getHistory(convId),
      );
      if (reachedStart) setHasMore(false);
      const decrypted: Message[] = [];
      for (const msg of raw) {
        decrypted.push(await decrypt(msg));
      }
      await rememberMeta(convId, raw);
      showMessages(decrypted);
    } catch (err: any) {
      console.warn('Failed to load messages', err.message);
      throw err;
    } finally {
      setLoading(false);
    }
  }, [convId, decrypt, showMessages]);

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
      suppressAutoScroll.current = true;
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
    // Identity check: if the contact's IK changed (reinstall / new device),
    // our ratchet can never re-synchronise — tear it down and re-handshake.
    // The decrypted history (messageStore) is kept.
    try {
      const { ikPub: peerIk } = await api.keys.getIdentity(conversation.contact_id);
      const known = await getKnownPeerIk(convId);
      if (known && known !== peerIk) {
        console.warn('[X3DH] Peer identity changed — resetting session');
        await wipeConversationCrypto(convId);
        setIdentityChanged(true);
      } else if (!known && (await hasDRState(convId))) {
        // Session predates identity pinning — trust on first use
        await setKnownPeerIk(convId, peerIk);
      }
    } catch { /* offline or contact has no bundle yet — keep local state */ }

    // Session réconciliée avec ce que le serveur détient (services/session.ts) :
    // une session locale non confirmée par le serveur est reconstruite.
    setKeyStatus('establishing');
    try {
      const myIkPub = (await SecureStore.getItemAsync('ik_pub'))!;
      await ensureSession(convId, user!.id, conversation.contact_id, myIkPub, api.keys);
      setDrReady(await drCanSend(convId));
      sessionFailed.current = false;
      setKeyStatus('ready');
    } catch (err: any) {
      console.warn('[X3DH] Session establishment failed', err.message);
      sessionFailed.current = true;
      setKeyStatus('error');
    }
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
      if (msg.conversationId !== convId) return;
      const normalised: Message = {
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

    // Catch-up: iOS drops the socket in background, and push doesn't reach
    // Expo Go — messages sent meanwhile only exist on the server. Refetch on
    // reconnect/foreground + a light poll while the conversation is open;
    // the local store makes each pass cheap and idempotent (cache hits).
    onReconnect(resume);
    const appStateSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') resume();
    });
    // Filet de sécurité seulement : le socket livre les messages en temps réel.
    // On ne rafraîchit par polling que lorsque le socket est déconnecté, pour
    // ne pas consommer le quota de requêtes à chaque ouverture de conversation.
    const pollId = setInterval(() => {
      if (!getSocket()?.connected) catchUp.request();
    }, 8000);
    // 🔥 countdowns are computed at render time — tick to refresh them
    const tickId = setInterval(() => setTick(t => t + 1), 30000);

    return () => {
      catchUp.stop();
      offNewMessage();
      offReconnect();
      appStateSub.remove();
      clearInterval(pollId);
      clearInterval(tickId);
    };
  }, [convId]);

  // Clavier affiché : les derniers messages restent visibles au-dessus du champ.
  // La vue native, et pas FlatList.scrollToEnd : pendant l'animation, un
  // événement de défilement lui rend l'ancienne hauteur, et elle ne bouge pas.
  useEffect(() => {
    const sub = Keyboard.addListener('keyboardDidShow', () => {
      // (React Native annonce ici un élément JSX ; c'est la ScrollView)
      const scroll = flatListRef.current?.getScrollResponder() as unknown as ScrollView | null;
      scroll?.scrollToEnd({ animated: true });
    });
    return () => sub.remove();
  }, []);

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

  const sendReport = async (reason: ReportReason) => {
    setSheetOpen(false);
    try {
      await api.moderation.report(convId, reason);
      Alert.alert('Merci', 'Votre signalement a bien été envoyé. Notre équipe l\'examinera.');
    } catch (err: any) {
      Alert.alert('Échec', err.message);
    }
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
            await deleteConversationStore(convId);
            await wipeConversationCrypto(convId);
            onBack();
          },
        },
      ]
    );
  };

  const openRename = () => {
    setNicknameInput(book?.nicknames[contactId] ?? '');
    setSheet('rename');
  };

  const saveNickname = async (name: string) => {
    setSheetOpen(false);
    try {
      setBook(await setNickname(contactId, name));
    } catch {
      Alert.alert('Nom non enregistré', 'Réessayez dans un instant.');
    }
  };

  // ── Send message ──────────────────────────────────────────────────────────
  const handleChangeText = (text: string) => {
    if (echoGuard.isEcho(text)) return;   // le message parti qui revient (composer.ts)
    setInput(text);
  };

  const handleSend = async () => {
    if (!input.trim() || !drReady || sending) return;
    const text = input.trim();
    echoGuard.sent(text);
    setInput('');
    setSending(true);
    let sentIv: string | null = null;
    try {
      const { ciphertext, iv, header } = await drEncrypt(convId, text);
      const ratchetHeader = JSON.stringify(header);
      const expiresIn = TTL_OPTIONS[ttlIndex].value;
      sentIv = iv;
      unconfirmed.set(iv, text);
      const { id, sentAt, expiresAt } = await api.messages.send(convId, ciphertext, iv, ratchetHeader, expiresIn);
      // Own messages can never be re-decrypted (sending-chain key) — persist
      // before any reload can look them up, or they'd show as "other device"
      await setPlaintext(convId, id, text, expiresAt, { senderId: user!.id, sentAt }).catch(() => {});
      unconfirmed.delete(iv);
      // upsert: a catch-up pass may already have listed it
      setMessages(prev => upsertMessage(prev, {
        id, sender_id: user!.id,
        ciphertext, iv, ratchet_header: ratchetHeader, sent_at: sentAt,
        expires_at: expiresAt, plaintext: text,
      }));
    } catch (err: any) {
      if (sentIv && isTransient(err)) {
        // Réponse perdue : le serveur a peut-être reçu le message. S'il l'a,
        // loadMissed l'affiche et le retire de `unconfirmed`.
        await loadMissed().catch(() => {});
        if (!unconfirmed.has(sentIv)) return;
      } else if (sentIv) {
        unconfirmed.delete(sentIv);   // refusé par le serveur : jamais envoyé
      }
      setInput(current => current || text);
      Alert.alert('Message non envoyé', err.message);
    } finally {
      setSending(false);
    }
  };

  // Un message éphémère quitte l'écran à l'expiration, sans attendre la réouverture
  const visibleMessages = useMemo(
    () => messages.filter(m => !m.expires_at || new Date(m.expires_at).getTime() > Date.now()),
    [messages, tick],
  );

  const renderMessage = ({ item }: { item: Message }) => {
    const isMine = item.sender_id === user?.id;
    const expiryLabel = item.expires_at ? formatExpiry(item.expires_at) : null;
    return (
      <View style={[styles.bubble, isMine ? styles.bubbleMine : styles.bubbleTheirs]}>
        <Text style={[styles.bubbleText, item.error && styles.bubbleError]}>
          {item.plaintext ?? '…'}
        </Text>
        <View style={styles.bubbleMeta}>
          <Text style={styles.bubbleTime}>
            {new Date(item.sent_at).toLocaleTimeString('fr-BE', { hour: '2-digit', minute: '2-digit' })}
          </Text>
          {expiryLabel && (
            <Text style={styles.bubbleExpiry}>🔥 {expiryLabel}</Text>
          )}
        </View>
      </View>
    );
  };

  const isEstablished = keyStatus === 'ready';
  const canTypeAndSend = isEstablished && drReady && !blocked;
  const ttl = TTL_OPTIONS[ttlIndex];

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      {/* Header */}
      <View style={[styles.header, { paddingTop: insets.top + 4 }]}>
        <TouchableOpacity
          onPress={onBack}
          style={styles.iconBtn}
          accessibilityRole="button"
          accessibilityLabel="Retour"
        >
          <Text style={styles.backText}>←</Text>
        </TouchableOpacity>
        <View style={styles.headerInfo}>
          <Text style={styles.headerName} numberOfLines={1}>
            {contactLabel(conversation, book)}
          </Text>
          <Text style={styles.headerSub}>
            {contactDeleted ? 'Historique conservé sur ce téléphone'
              : keyStatus === 'establishing' ? '🔄 Chiffrement en cours…'
              : keyStatus === 'error'      ? '⚠️ Chiffrement non établi'
              : !drReady                   ? '⏳ En attente du premier message…'
              :                             '🔒 Chiffré de bout en bout (Double Ratchet)'}
          </Text>
        </View>
        {!contactDeleted && keyStatus === 'establishing' && (
          <ActivityIndicator color={theme.accent} size="small" />
        )}
        <TouchableOpacity
          onPress={() => { setSheet('menu'); setSheetOpen(true); }}
          style={styles.iconBtn}
          accessibilityRole="button"
          accessibilityLabel="Options du contact"
        >
          <Text style={styles.menuText}>⋯</Text>
        </TouchableOpacity>
      </View>

      {/* Statut */}
      {contactDeleted && (
        <View style={[styles.statusBanner, styles.statusBannerWarn]}>
          <Text style={styles.statusText}>
            Ce contact a supprimé son compte. Vous pouvez relire vos messages, mais plus lui écrire.
          </Text>
        </View>
      )}
      {blocked && (
        <View style={[styles.statusBanner, styles.statusBannerWarn]}>
          <Text style={styles.statusText}>
            Contact bloqué. Débloquez-le pour échanger à nouveau.
          </Text>
        </View>
      )}
      {!contactDeleted && keyStatus === 'establishing' && (
        <View style={styles.statusBanner}>
          <Text style={styles.statusText}>
            Établissement du chiffrement de bout en bout…
          </Text>
        </View>
      )}
      {keyStatus === 'error' && (
        <View style={[styles.statusBanner, styles.statusBannerError]}>
          <Text style={styles.statusText}>
            Impossible d'établir le chiffrement. Demandez à votre contact de rouvrir l'app.
          </Text>
        </View>
      )}
      {identityChanged && (
        <View style={[styles.statusBanner, styles.statusBannerWarn]}>
          <Text style={styles.statusText}>
            🔑 L'identité de votre contact a changé (réinstallation ou nouvel appareil).
            Le chiffrement a été ré-établi avec ses nouvelles clés.
          </Text>
        </View>
      )}
      {isEstablished && !drReady && (
        <View style={styles.statusBanner}>
          <Text style={styles.statusText}>
            En attente du premier message de votre contact pour activer l'envoi.
          </Text>
        </View>
      )}

      {/* Messages */}
      {loading
        ? <ActivityIndicator style={{ flex: 1 }} color={theme.accent} />
        : (
          <FlatList
            ref={flatListRef}
            data={visibleMessages}
            extraData={tick}
            keyExtractor={(item) => item.id}
            renderItem={renderMessage}
            contentContainerStyle={styles.messageList}
            onLayout={() => flatListRef.current?.scrollToEnd({ animated: false })}
            onContentSizeChange={() => {
              // Pagination prepends above the viewport — don't yank to bottom
              if (suppressAutoScroll.current) { suppressAutoScroll.current = false; return; }
              flatListRef.current?.scrollToEnd({ animated: true });
            }}
            onStartReached={loadOlder}
            onStartReachedThreshold={0.1}
            maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
          />
        )
      }

      {/* Input */}
      {!contactDeleted && <View
        style={[styles.inputBar, { paddingBottom: keyboardOpen ? 8 : Math.max(insets.bottom, 8) }]}
      >
        <TouchableOpacity
          style={styles.ttlBtn}
          accessibilityRole="button"
          accessibilityLabel={ttl.value ? `Messages éphémères : ${ttl.label}` : 'Messages éphémères : désactivés'}
          onPress={() => setTtlIndex(i => (i + 1) % TTL_OPTIONS.length)}
          disabled={!canTypeAndSend}
        >
          <Text style={[styles.ttlText, ttl.value !== null && styles.ttlActive]} maxFontSizeMultiplier={1.3}>
            {ttl.value ? `🔥${ttl.label}` : '∞'}
          </Text>
        </TouchableOpacity>
        <TextInput
          style={[styles.textInput, !canTypeAndSend && styles.textInputDisabled]}
          placeholder={
            blocked                       ? 'Contact bloqué'
            : keyStatus === 'establishing' ? 'Chiffrement en cours…'
            : keyStatus === 'error'       ? 'Chiffrement non disponible'
            : !drReady                    ? 'En attente du premier message…'
            :                              'Message…'
          }
          placeholderTextColor={theme.textFaint}
          value={input}
          onChangeText={handleChangeText}
          multiline
          editable={canTypeAndSend}
          onSubmitEditing={handleSend}
          blurOnSubmit={false}
        />
        <TouchableOpacity
          style={[styles.sendBtn, (!canTypeAndSend || !input.trim() || sending) && styles.sendBtnDisabled]}
          onPress={handleSend}
          disabled={!canTypeAndSend || !input.trim() || sending}
          accessibilityRole="button"
          accessibilityLabel="Envoyer"
        >
          {sending
            ? <ActivityIndicator color={theme.onAccent} size="small" />
            : <Text style={styles.sendBtnText}>↑</Text>
          }
        </TouchableOpacity>
      </View>}

      <Sheet
        visible={sheetOpen}
        title={sheet === 'rename' ? 'Modifier le nom'
          : sheet === 'report' ? 'Signaler ce contact'
          : contactLabel(conversation, book)}
        text={sheet === 'rename'
            ? `Ce nom n'est visible que par vous, sur ce téléphone. Laissez vide pour revenir à « ${originalName(conversation, book)} ».`
          : sheet === 'report'
            ? 'Seul le motif est transmis. Le contenu de vos messages n\'est jamais envoyé au serveur.'
          : contactDeleted ? undefined
          : `Numéro se terminant par ${conversation.phone_last4}`}
        onClose={() => setSheetOpen(false)}
      >
        {sheet === 'menu' && !contactDeleted && (
          <SheetAction label="Modifier le nom" onPress={openRename} />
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
          <>
            <TextInput
              style={styles.renameInput}
              value={nickname}
              onChangeText={setNicknameInput}
              placeholder={originalName(conversation, book)}
              placeholderTextColor={theme.textFaint}
              maxLength={40}
              autoFocus
              returnKeyType="done"
              onSubmitEditing={() => saveNickname(nickname)}
              accessibilityLabel="Nom du contact"
            />
            <TouchableOpacity
              style={styles.renameSave}
              onPress={() => saveNickname(nickname)}
              accessibilityRole="button"
            >
              <Text style={styles.renameSaveText}>Enregistrer</Text>
            </TouchableOpacity>
          </>
        )}

        {sheet === 'report' && REPORT_REASONS.map(r => (
          <SheetAction key={r.value} label={r.label} onPress={() => sendReport(r.value)} />
        ))}
      </Sheet>
    </KeyboardAvoidingView>
  );
}

const useStyles = makeStyles(t => ({
  container: { flex: 1, backgroundColor: t.bg },
  header: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    paddingBottom: 8, paddingHorizontal: 8,
    borderBottomWidth: 1, borderBottomColor: t.line,
  },
  iconBtn: { minWidth: TOUCH, minHeight: TOUCH, alignItems: 'center', justifyContent: 'center' },
  backText: { color: t.accent, fontSize: 24 },
  menuText: { color: t.accent, fontSize: 24, fontWeight: '700' },
  headerInfo: { flex: 1 },
  headerName: { color: t.text, fontSize: 17, fontWeight: '700' },
  headerSub: { color: t.ok, fontSize: 12, marginTop: 2 },
  statusBanner: {
    backgroundColor: t.infoBg, borderBottomWidth: 1,
    borderBottomColor: t.line, padding: 12,
  },
  statusBannerError: { backgroundColor: t.errorBg },
  statusBannerWarn: { backgroundColor: t.warnBg },
  statusText: { color: t.textSoft, fontSize: 13, textAlign: 'center', lineHeight: 18 },
  messageList: { padding: 16, paddingBottom: 8 },
  bubble: { maxWidth: '78%', borderRadius: 16, paddingHorizontal: 12, paddingVertical: 9, marginBottom: 8 },
  bubbleMine: { alignSelf: 'flex-start', backgroundColor: t.bubbleMine, borderBottomLeftRadius: 4 },
  bubbleTheirs: { alignSelf: 'flex-end', backgroundColor: t.bubbleTheirs, borderBottomRightRadius: 4 },
  bubbleText: { color: t.text, fontSize: 16, lineHeight: 22 },
  bubbleError: { color: t.danger, fontStyle: 'italic' },
  bubbleMeta: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: 6, marginTop: 3 },
  bubbleTime: { color: t.textSoft, fontSize: 11 },
  bubbleExpiry: { color: t.ephemeral, fontSize: 11 },
  inputBar: {
    flexDirection: 'row', alignItems: 'flex-end', gap: 8,
    paddingHorizontal: 12, paddingTop: 8,
    borderTopWidth: 1, borderTopColor: t.line, backgroundColor: t.bg,
  },
  textInput: {
    flex: 1, minHeight: TOUCH, maxHeight: 132, backgroundColor: t.surface,
    borderRadius: TOUCH / 2, borderWidth: 1, borderColor: t.border,
    paddingHorizontal: 16, paddingTop: 11, paddingBottom: 11,
    color: t.text, fontSize: 16, ...INPUT_RESET,
  },
  textInputDisabled: { opacity: 0.6 },
  sendBtn: {
    width: TOUCH, height: TOUCH, borderRadius: TOUCH / 2,
    backgroundColor: t.accentFill, alignItems: 'center', justifyContent: 'center',
  },
  sendBtnDisabled: { opacity: 0.4 },
  sendBtnText: { color: t.onAccent, fontSize: 20, fontWeight: '700' },
  ttlBtn: {
    minWidth: TOUCH, minHeight: TOUCH, borderRadius: 12, paddingHorizontal: 4,
    backgroundColor: t.surface, borderWidth: 1, borderColor: t.border,
    alignItems: 'center', justifyContent: 'center',
  },
  ttlText: { color: t.textSoft, fontSize: 14, fontWeight: '600' },
  ttlActive: { color: t.ephemeral },
  renameInput: {
    minHeight: TOUCH_PRIMARY, backgroundColor: t.bg, color: t.text, fontSize: 17, ...INPUT_RESET,
    borderWidth: 1, borderColor: t.border, borderRadius: 12, paddingHorizontal: 16, paddingVertical: 10,
  },
  renameSave: {
    minHeight: TOUCH_PRIMARY, borderRadius: 12, backgroundColor: t.accentFill,
    alignItems: 'center', justifyContent: 'center',
  },
  renameSaveText: { color: t.onAccent, fontSize: 16, fontWeight: '700' },
}));
