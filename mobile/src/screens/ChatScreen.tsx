import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  View, Text, FlatList, TextInput, TouchableOpacity,
  KeyboardAvoidingView, Platform, Alert,
  ActivityIndicator, AppState, Image, Keyboard, Linking, ScrollView,
  type NativeScrollEvent, type NativeSyntheticEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import { api, isTransient } from '../services/api';
import { useAuth } from '../services/authContext';
import { drCanSend, wipeConversationCrypto } from '../services/crypto';
import { openSession, hasIdentityAlert, setIdentityAlert } from '../services/session';
import { onConnectionChange } from '../services/connection';
import { outbox, type Outgoing } from '../services/outbox';
import { mergePage, upsertMessage, sameList } from '../services/messageList';
import {
  getPlaintext, getHistory, rememberMeta, deleteConversationStore,
} from '../services/messageStore';
import { openReceived } from '../services/inbox';
import { createCatchUp, fetchMissed, type CatchUp } from '../services/catchUp';
import { markUnread, refreshConversations } from '../services/conversationCache';
import { contactLabel, originalName } from '../services/contact';
import { getContactBook, setNickname, type ContactBook } from '../services/contactBook';
import { createEchoGuard } from '../services/composer';
import {
  decodeContent, encodeContent, quoteOf, summary, type Content, type MediaRef, type Quote,
} from '../services/content';
import { hasLink } from '../services/links';
import { fetchAllMedia } from '../services/media';
import { forgetFile, sealFile } from '../services/mediaFiles';
import {
  askCamera, CAN_TAKE_PHOTO, PHOTOS_MAX, pickPhotos, preparePhoto, takePhoto, type ReadyPhoto,
} from '../services/photos';
import { askMicrophone, voicePlayer } from '../services/voice';
import { dayLabel, startsNewDay } from '../services/dates';
import { makeStyles, useTheme, TOUCH, TOUCH_PRIMARY, INPUT_RESET } from '../services/theme';
import { Sheet, SheetAction } from '../components/Sheet';
import { OfflineBanner } from '../components/OfflineBanner';
import { LinkedText } from '../components/LinkedText';
import { MessageSearch } from '../components/MessageSearch';
import { PhotoBubble, PhotoViewer } from '../components/Photo';
import { QuoteView } from '../components/QuoteView';
import { SwipeRow } from '../components/SwipeRow';
import { VoiceBubble } from '../components/VoiceBubble';
import { VoiceRecorder } from '../components/VoiceRecorder';
import { useKeyboardOpen } from '../components/useKeyboardOpen';
import { onNewMessage, offNewMessage, onReconnect, offReconnect, getSocket } from '../services/socket';

const TTL_OPTIONS: Array<{ label: string; name: string; value: number | null }> = [
  { label: '∞', name: 'Conserver le message', value: null },
  { label: '1h', name: '🔥 Effacer après 1 heure', value: 3600 },
  { label: '24h', name: '🔥 Effacer après 24 heures', value: 86400 },
  { label: '7j', name: '🔥 Effacer après 7 jours', value: 604800 },
];

const NONE: ReadonlySet<string> = new Set();
const DOUBLE_TAP_MS = 500;
const REPLY_HINT = '↩\uFE0E';     // la flèche en texte, pas l'emoji

// Le serveur accepte 64 ko par message chiffré : 10 000 caractères y tiennent toujours
const MAX_LENGTH = 10000;

interface Message {
  id: string;
  client_id?: string | null;   // identifiant d'envoi, sur mes propres messages
  sender_id: string;
  ciphertext: string;
  iv: string;
  ratchet_header?: string | null;
  sent_at: string;
  expires_at?: string | null;
  plaintext?: string;
  error?: boolean;
  outgoing?: Outgoing;         // pas encore confirmé par le serveur (outbox.ts)
}

/** Message affiché : `content` est absent s'il n'a pas pu être déchiffré. */
type Row = Message & { content?: Content };

/** Un message garde sa place à l'écran quand le serveur lui donne son identifiant. */
const rowKey = (m: Message) => m.client_id ?? m.id;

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

// 'offline' : pas encore de session, et pas de réseau pour l'établir
type KeyStatus = 'establishing' | 'ready' | 'offline' | 'error';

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
  const [pending, setPending] = useState<Outgoing[]>([]);   // écrits ici, pas encore confirmés
  const [ttlIndex, setTtlIndex] = useState(0);
  const [hidden, setHidden] = useState(false);     // le contact devra toucher le message pour le lire
  const [revealed, setRevealed] = useState(NONE);  // messages cachés que j'ai touchés
  const revealedRef = useRef(revealed);
  revealedRef.current = revealed;
  const typing = input !== '';     // toute la place au texte ; 📷 et 🎤 reviennent quand il est effacé
  const [keyStatus, setKeyStatus] = useState<KeyStatus>('establishing');
  const [drReady, setDrReady] = useState(false);   // true when CKs exists (can send)
  const [loading, setLoading] = useState(true);
  const [hasMore, setHasMore] = useState(true);    // older pages left to fetch
  const [tick, setTick] = useState(0);             // re-render driver for 🔥 countdowns
  const [identityChanged, setIdentityChanged] = useState(false); // reset-protocol banner
  const [blocked, setBlocked] = useState(false);       // contact bloqué par moi
  // Une seule feuille dont le contenu change : iOS n'enchaîne pas bien deux Modal
  const [sheet, setSheet] = useState<'menu' | 'report' | 'rename' | 'message' | 'photo' | 'timer'>('menu');
  const [sheetOpen, setSheetOpen] = useState(false);
  const [selected, setSelected] = useState<Row | null>(null);   // message touché longuement
  const [replyTo, setReplyTo] = useState<Quote | null>(null);
  const [photos, setPhotos] = useState<ReadyPhoto[]>([]);       // choisies, pas encore envoyées
  const [preparing, setPreparing] = useState(false);
  const [recording, setRecording] = useState(false);
  const [viewing, setViewing] = useState<Extract<Content, { kind: 'photo' }> | null>(null);
  const [searching, setSearching] = useState(false);
  const [found, setFound] = useState<string | null>(null);   // résultat de recherche, encadré
  const [nickname, setNicknameInput] = useState('');
  const flatListRef = useRef<FlatList>(null);
  const loadingOlder = useRef(false);
  const atBottom = useRef(true);                   // l'utilisateur n'est pas remonté dans l'historique
  const dragged = useRef(false);                   // défilement dû au doigt, pas à l'app
  const lastRow = useRef<string | undefined>(undefined);
  const countStale = useRef(true);                 // la pastille de l'icône est à recalculer
  const identityRecheckDone = useRef(false);       // one identity re-check per mount
  const identityRecheckRef = useRef<(() => void) | null>(null);
  const convId = conversation.conversation_id;
  // Compte supprimé : plus de clés ni de messages côté serveur. L'historique
  // déjà déchiffré reste sur ce téléphone, en lecture seule.
  const contactDeleted = conversation.contact_deleted === true;
  const echoGuard = useRef(createEchoGuard()).current;
  // Contenu du champ, à jour tout de suite : l'état React, lui, ne l'est qu'au
  // rendu suivant, et un double appui enverrait deux fois le même texte
  const draft = useRef('');
  const sentAt = useRef(0);
  const photosRef = useRef<ReadyPhoto[]>([]);
  const choosePhotos = (next: ReadyPhoto[]) => { photosRef.current = next; setPhotos(next); };

  useEffect(() => {
    if (!initialBook) getContactBook().then(setBook);
    markUnread(convId, false).catch(() => {});
    // Un message caché se recache quand l'app n'est plus devant, même en plein
    // écran, et ne continue pas de parler
    const sub = AppState.addEventListener('change', s => {
      if (s === 'active') return;
      if (revealedRef.current.size > 0) voicePlayer.stop();
      setRevealed(NONE);
      setViewing(v => (v?.hidden ? null : v));
    });
    return () => {
      sub.remove();
      voicePlayer.stop();
      for (const p of photosRef.current) forgetFile(p.uri);
    };
  }, []);

  // Resolve one message to plaintext.
  // DR keys are single-use (forward secrecy): a message decrypts exactly ONCE,
  // then its plaintext lives in the local store. Order matters:
  //   1. local store hit  → done (covers everything already seen + own sends)
  //   2. own message miss → undecryptable by design (sending-chain key), placeholder
  //   3. never-seen incoming message → decrypt once, persist plaintext (inbox.ts)
  const decryptOnce = useCallback(async (msg: Message): Promise<Message> => {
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
      const { messages: raw, reachedStart } = await fetchMissed<Message>(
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
    // 🔥 countdowns are computed at render time — tick to refresh them
    const tickId = setInterval(() => setTick(t => t + 1), 30000);

    return () => {
      catchUp.stop();
      offNewMessage();
      offReconnect();
      offConnection();
      appStateSub.remove();
      clearInterval(pollId);
      clearInterval(tickId);
    };
  }, [convId]);

  // Clavier affiché : les derniers messages restent visibles au-dessus du champ
  // (sauf le clavier de la recherche, qui ne doit pas déplacer la conversation)
  useEffect(() => {
    if (searching) return;
    const sub = Keyboard.addListener('keyboardDidShow', () => {
      scrollToBottom(true);
    });
    return () => sub.remove();
  }, [searching]);

  // Android : la touche retour ferme le clavier, mais laisse le champ actif
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const sub = Keyboard.addListener('keyboardDidHide', Keyboard.dismiss);
    return () => sub.remove();
  }, []);

  // Messages en attente. Confirmé, un message passe de la file à la liste d'un
  // seul coup : il ne disparaît pas de l'écran entre les deux.
  useEffect(() => {
    let mounted = true;
    outbox.pending(convId).then(p => { if (mounted) setPending(p); });
    const unsubscribe = outbox.subscribe(convId, ({ pending, sent }) => {
      setPending(pending);
      // Identité changée, découverte par la file pendant que l'écran est ouvert
      if (pending.some(p => p.refused)) {
        hasIdentityAlert(convId).then(on => { if (mounted && on) setIdentityChanged(true); });
      }
      if (!sent) return;
      setMessages(prev => upsertMessage(prev, {
        id: sent.result.id, client_id: sent.id, sender_id: sent.senderId, ciphertext: '', iv: '',
        sent_at: sent.result.sentAt, expires_at: sent.result.expiresAt, plaintext: sent.text,
      }));
    });
    return () => { mounted = false; unsubscribe(); };
  }, [convId]);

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
            await outbox.removeConversation(convId);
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
    draft.current = text;
    setInput(text);
  };

  // Le message rejoint la file d'envoi, qui le chiffre et l'envoie : tout de
  // suite, ou au retour du réseau (outbox.ts)
  const handleSend = async () => {
    const typed = draft.current.trim();
    const chosen = photosRef.current;
    if ((!typed && chosen.length === 0) || preparing || !canTypeAndSend) return;
    sentAt.current = Date.now();
    draft.current = '';
    setInput('');
    choosePhotos([]);
    const quote = takeQuote();
    const text = typed ? await echoGuard.sent(typed) : '';
    if (chosen.length === 0) {
      await enqueue({ kind: 'text', text, ...quote });
      return;
    }
    // Un message par photo ; le texte tapé accompagne la dernière
    let failed = 0;
    for (const [i, photo] of chosen.entries()) {
      const caption = i === chosen.length - 1 ? text : '';
      const reply = i === 0 ? quote : undefined;
      const { uri, width, height } = photo;
      const media = await seal(uri);
      if (media) {
        await enqueue({ kind: 'photo', text: caption, media, width, height, ...reply }, media);
        continue;
      }
      failed++;
      if (caption) await enqueue({ kind: 'text', text: caption, ...reply });
    }
    if (failed) Alert.alert('Photo non envoyée', 'Réessayez avec cette photo dans un instant.');
  };

  const enqueue = async (content: Exclude<Content, { kind: 'unknown' }>, media?: MediaRef) => {
    atBottom.current = true;
    try {
      await outbox.add({
        convId, contactId, mediaId: media?.id,
        text: encodeContent(hidden ? { ...content, hidden } : content),
        expiresIn: TTL_OPTIONS[ttlIndex].value,
      });
    } catch (err: any) {
      // Affiché et envoyé, mais pas gardé si l'app se ferme avant
      console.warn('[Outbox] File non enregistrée :', err.message);
    }
  };

  /** Chiffre un fichier prêt à partir et efface sa copie lisible. */
  const seal = async (uri: string): Promise<MediaRef | null> => {
    try {
      return await sealFile(convId, uri);
    } catch (err: any) {
      console.warn('[Média] Chiffrement impossible :', err.message);
      return null;
    } finally {
      forgetFile(uri);
    }
  };

  /** La citation en cours, pour un seul message. */
  const takeQuote = (): { quote?: Quote } => {
    setReplyTo(null);
    return replyTo ? { quote: replyTo } : {};
  };

  // iOS n'ouvre ni galerie ni appareil photo tant que la feuille n'est pas refermée
  const afterSheet = useRef<(() => void) | null>(null);
  const closeSheetThen = (action: () => void) => {
    setSheetOpen(false);
    if (Platform.OS === 'ios') afterSheet.current = action;
    else action();
  };
  const handleSheetClosed = () => {
    const action = afterSheet.current;
    afterSheet.current = null;
    action?.();
  };

  const addPhotos = async (pick: () => ReturnType<typeof pickPhotos>) => {
    try {
      const assets = await pick();
      if (assets.length === 0) return;
      setPreparing(true);
      for (const asset of assets) choosePhotos([...photosRef.current, await preparePhoto(asset)]);
    } catch (err: any) {
      console.warn('[Photo] Ajout impossible :', err.message);
      Alert.alert('Photo non ajoutée', 'Essayez avec une autre photo.');
    } finally {
      setPreparing(false);
    }
  };

  const addFromGallery = () => addPhotos(() => pickPhotos(PHOTOS_MAX - photosRef.current.length));

  const addFromCamera = async () => {
    if (await askCamera().catch(() => false)) await addPhotos(takePhoto);
    else offerSettings('Appareil photo désactivé', 'Pour prendre une photo, autorisez l\'appareil photo');
  };

  const offerSettings = (title: string, text: string) => {
    Alert.alert(title, `${text} pour ROPE dans les réglages du téléphone.`, [
      { text: 'Annuler', style: 'cancel' },
      { text: 'Ouvrir les réglages', onPress: () => { Linking.openSettings(); } },
    ]);
  };

  const dropPhoto = (photo: ReadyPhoto) => {
    choosePhotos(photosRef.current.filter(p => p !== photo));
    forgetFile(photo.uri);
  };

  const startRecording = async () => {
    // Le micro prend la place du bouton d'envoi : un double toucher n'enregistre pas
    if (Date.now() - sentAt.current < DOUBLE_TAP_MS) return;
    if (await askMicrophone().catch(() => false)) {
      Keyboard.dismiss();
      setRecording(true);
      return;
    }
    offerSettings('Micro désactivé', 'Pour envoyer un message vocal, autorisez le micro');
  };

  const sendVoice = async ({ uri, seconds, levels }: { uri: string; seconds: number; levels: number[] }) => {
    sentAt.current = Date.now();
    setRecording(false);
    const quote = takeQuote();
    const media = await seal(uri);
    if (media) await enqueue({ kind: 'voice', text: '', media, seconds, levels, ...quote }, media);
    else Alert.alert('Message vocal non envoyé', 'Réessayez dans un instant.');
  };

  const showOutgoing = (item: Outgoing) => {
    if (item.refused) {
      Alert.alert('Message non envoyé', item.refused, [
        { text: 'Annuler', style: 'cancel' },
        { text: 'Supprimer', style: 'destructive', onPress: () => { outbox.remove(item.id); } },
        { text: 'Renvoyer', onPress: () => { outbox.retry(item.id); } },
      ]);
      return;
    }
    Alert.alert('Message en attente', 'Il partira dès que la connexion le permettra.');
  };

  // Un message éphémère quitte l'écran à l'expiration, sans attendre la réouverture
  // Les messages en attente suivent, à la fin
  const rows = useMemo<Row[]>(() => [
    ...messages.filter(m => !m.expires_at || new Date(m.expires_at).getTime() > Date.now()),
    ...pending.map(p => ({
      id: p.id, client_id: p.id, sender_id: p.senderId, ciphertext: '', iv: '',
      sent_at: p.createdAt, plaintext: p.text, outgoing: p,
    })),
  ].map((m: Message) => ({
    ...m, content: m.error || m.plaintext === undefined ? undefined : decodeContent(m.plaintext),
  })), [messages, pending, tick]);
  const rowById = useMemo(() => new Map(rows.map(r => [r.id, r])), [rows]);

  // La vue native, et pas FlatList.scrollToEnd : celle-ci vise la fin d'après
  // ses propres mesures, en retard quand le clavier s'ouvre ou qu'une bulle
  // vient d'arriver, et s'arrête avant le dernier message.
  const scrollToBottom = (animated: boolean) => {
    atBottom.current = true;
    dragged.current = false;
    // (React Native annonce ici un élément JSX ; c'est la ScrollView)
    const scroll = flatListRef.current?.getScrollResponder() as unknown as ScrollView | null;
    scroll?.scrollToEnd({ animated });
  };

  const handleContentSizeChange = () => {
    const last = rows.length ? rowKey(rows[rows.length - 1]) : undefined;
    const added = last !== lastRow.current;
    // Une page plus ancienne ajoutée en haut ne ramène pas en bas
    if (added || atBottom.current) scrollToBottom(added && lastRow.current !== undefined);
    lastRow.current = last;
  };

  const handleScrollEnd = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (!dragged.current) return;
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    atBottom.current = contentOffset.y + layoutMeasurement.height >= contentSize.height - 80;
  };

  // ── Réponse, copie et recherche ───────────────────────────────────────────
  /** Message caché reçu, pas encore touché. */
  const isConcealed = (row: Row) =>
    !!row.content?.hidden && row.sender_id !== user?.id && !revealed.has(rowKey(row));

  const toggleRevealed = (row: Row) => {
    if (row.content?.kind === 'voice' && !isConcealed(row)) voicePlayer.stop();
    setRevealed(prev => {
      const next = new Set(prev);
      if (!next.delete(rowKey(row))) next.add(rowKey(row));
      return next;
    });
  };

  const openMessageMenu = (row: Row) => {
    setSelected(row);
    setSheet('message');
    setSheetOpen(true);
  };

  const nameOf = (senderId: string) => (senderId === user?.id ? 'Vous' : contactLabel(conversation, book));

  const replyToSelected = () => {
    setSheetOpen(false);
    if (selected?.content) setReplyTo(quoteOf(selected, selected.content));
  };

  const copySelected = () => {
    setSheetOpen(false);
    Clipboard.setStringAsync(selected?.content?.text ?? '')
      .catch(() => Alert.alert('Copie impossible', 'Réessayez dans un instant.'));
  };

  const closeSearch = useCallback(() => setSearching(false), []);

  // Une photo ou un vocal se retrouve par « photo » ou « vocal »
  const searchable = useMemo(
    () => (searching ? rows.map(r => ({ ...r, plaintext: r.content && summary(r.content) })) : []),
    [searching, rows],
  );

  const showFound = (item: Message) => {
    Keyboard.dismiss();
    setSearching(false);
    setFound(rowKey(item));
    atBottom.current = false;
    scrollToRow(rows.findIndex(m => rowKey(m) === rowKey(item)));
  };

  const scrollToRow = (index: number) => {
    if (index >= 0) flatListRef.current?.scrollToIndex({ index, viewPosition: 0.5, animated: false });
  };

  const renderQuote = (quote: Quote, trusted: boolean, onLongPress?: () => void) => {
    // L'original d'abord : l'extrait n'est que ce que l'expéditeur en a recopié.
    // Sans lui, un contact pourrait nous prêter des mots : on le signale
    const original = rowById.get(quote.id);
    return (
      <QuoteView
        author={original || trusted ? nameOf(original?.sender_id ?? quote.from) : `${nameOf(quote.from)} (non vérifié)`}
        text={original?.content ? summary(original.content) : quote.text}
        onPress={original && (() => showFound(original))}
        onLongPress={onLongPress}
      />
    );
  };

  const renderMessage = ({ item, index }: { item: Row; index: number }) => {
    const isMine = item.sender_id === user?.id;
    const expiryLabel = item.expires_at ? formatExpiry(item.expires_at) : null;
    const { content, outgoing } = item;
    const readable = content && content.kind !== 'unknown';
    // Pas encore chez le contact : il n'aurait rien à quoi rattacher la réponse
    const canReply = readable && !outgoing && !contactDeleted;
    const concealed = isConcealed(item);
    const canCopy = readable && !!content.text && !concealed;
    const onLongPress = canReply || canCopy ? () => openMessageMenu(item) : undefined;
    const bubble = (
      <View style={[
        styles.bubble, isMine ? styles.bubbleMine : styles.bubbleTheirs,
        rowKey(item) === found && styles.bubbleFound,
      ]}>
        {concealed ? (
          <>
            <Text style={styles.bubbleText}>🙈 Message caché</Text>
            <Text style={[styles.bubbleText, styles.bubbleNote]}>Toucher pour lire</Text>
          </>
        ) : <>
        {content && 'quote' in content && content.quote && renderQuote(content.quote, isMine, onLongPress)}
        {content?.kind === 'photo' && (
          <PhotoBubble
            convId={convId}
            media={content.media}
            width={content.width}
            height={content.height}
            caption={content.text}
            onOpen={() => setViewing(content)}
            onLongPress={onLongPress}
          />
        )}
        {content?.kind === 'voice' && (
          <VoiceBubble
            convId={convId}
            media={content.media}
            seconds={content.seconds}
            levels={content.levels}
            onLongPress={onLongPress}
          />
        )}
        {content?.kind === 'unknown' && (
          <Text style={[styles.bubbleText, styles.bubbleNote]}>
            Ce message demande une version plus récente de ROPE.
          </Text>
        )}
        {!content && (
          <Text style={[styles.bubbleText, item.error && styles.bubbleError]}>{item.plaintext ?? '…'}</Text>
        )}
        {!!content?.text && (
          <LinkedText
            text={content.text}
            style={[styles.bubbleText, content.kind === 'photo' && styles.caption]}
            onLongPress={onLongPress}
          />
        )}
        </>}
        <View style={styles.bubbleMeta}>
          {outgoing?.refused && <Text style={styles.bubbleRefused}>⚠️ Non envoyé</Text>}
          {outgoing && !outgoing.refused && (
            <Text style={styles.bubbleTime} accessibilityLabel="En attente d'envoi">🕓</Text>
          )}
          {content?.hidden && !concealed && <Text style={styles.bubbleTime}>🙈 Caché</Text>}
          <Text style={styles.bubbleTime}>
            {new Date(item.sent_at).toLocaleTimeString('fr-BE', { hour: '2-digit', minute: '2-digit' })}
          </Text>
          {expiryLabel && (
            <Text style={styles.bubbleExpiry}>🔥 {expiryLabel}</Text>
          )}
        </View>
      </View>
    );
    return (
      <>
        {startsNewDay(item.sent_at, rows[index - 1]?.sent_at) && (
          <Text style={styles.day} accessibilityRole="header">{dayLabel(item.sent_at)}</Text>
        )}
        <SwipeRow
          hint={REPLY_HINT}
          enabled={!!canReply}
          onSwipe={() => { if (content) setReplyTo(quoteOf(item, content)); }}
        >
          <TouchableOpacity
            activeOpacity={0.7}
            onPress={outgoing ? () => showOutgoing(outgoing)
              : content?.hidden && !isMine ? () => toggleRevealed(item)
              : Keyboard.dismiss}
            onLongPress={onLongPress}
            // Une bulle lue d'un bloc cacherait ses liens à VoiceOver
            accessible={concealed || !content || content.kind === 'unknown'
              || (content.kind === 'text' && !hasLink(content.text))}
            accessibilityRole={concealed ? 'button' : undefined}
            accessibilityHint={onLongPress ? 'Appui long pour répondre ou copier' : undefined}
          >
            {bubble}
          </TouchableOpacity>
        </SwipeRow>
      </>
    );
  };

  // Redessinée quand son contenu change, pas à chaque lettre tapée
  const messageList = useMemo(() => (
    <FlatList
      ref={flatListRef}
      data={rows}
      extraData={tick}
      keyExtractor={rowKey}
      renderItem={renderMessage}
      contentContainerStyle={styles.messageList}
      keyboardShouldPersistTaps="handled"
      onLayout={() => { if (atBottom.current) scrollToBottom(false); }}
      onContentSizeChange={handleContentSizeChange}
      onScrollBeginDrag={() => {
        dragged.current = true;
        atBottom.current = false;
        setFound(null);
      }}
      onScrollToIndexFailed={({ index, averageItemLength }) => {
        // Bulle pas encore mesurée : s'en approcher, puis viser juste
        flatListRef.current?.scrollToOffset({ offset: averageItemLength * index, animated: false });
        setTimeout(() => scrollToRow(index), 100);
      }}
      onScrollEndDrag={handleScrollEnd}
      onMomentumScrollEnd={handleScrollEnd}
      onScrollToTop={() => { atBottom.current = false; }}
      onStartReached={loadOlder}
      onStartReachedThreshold={0.1}
      maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
    />
  ), [rows, found, revealed, loadOlder, styles, user, book]);

  const isEstablished = keyStatus === 'ready';
  // Sans réseau, on écrit quand même : le message attend dans la file d'envoi
  const waitingForContact = isEstablished && !drReady;
  const canTypeAndSend = keyStatus !== 'error' && !waitingForContact && !blocked;
  const ttl = TTL_OPTIONS[ttlIndex];
  const nothingToSend = !input.trim() && photos.length === 0 && !preparing;
  const hasNickname = !!book?.nicknames[contactId];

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
              : keyStatus === 'offline'    ? '⏳ En attente de connexion…'
              : !drReady                   ? '⏳ En attente du premier message…'
              :                             '🔒 Chiffré de bout en bout'}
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
      {!contactDeleted && (
        <OfflineBanner text="Pas de connexion. Vos messages partiront dès son retour." />
      )}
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
      {loading && rows.length === 0
        ? <ActivityIndicator style={{ flex: 1 }} color={theme.accent} />
        : messageList}

      {/* Réponse en cours, photos choisies */}
      {!contactDeleted && (replyTo || photos.length > 0 || preparing) && (
        <View style={styles.compose}>
          {replyTo && (
            <QuoteView author={nameOf(replyTo.from)} text={replyTo.text} onRemove={() => setReplyTo(null)} />
          )}
          {(photos.length > 0 || preparing) && (
            <ScrollView
              horizontal
              contentContainerStyle={styles.tray}
              keyboardShouldPersistTaps="handled"
              showsHorizontalScrollIndicator={false}
            >
              {photos.map((p, i) => (
                <View key={p.uri}>
                  <Image source={{ uri: p.uri }} style={styles.thumb} accessibilityLabel={`Photo ${i + 1} à envoyer`} />
                  <TouchableOpacity
                    style={styles.dropBtn}
                    onPress={() => dropPhoto(p)}
                    accessibilityRole="button"
                    accessibilityLabel={`Retirer la photo ${i + 1}`}
                  >
                    <Text style={styles.dropText} maxFontSizeMultiplier={1.2}>✕</Text>
                  </TouchableOpacity>
                </View>
              ))}
              {preparing && <View style={styles.thumb}><ActivityIndicator color={theme.accent} /></View>}
            </ScrollView>
          )}
        </View>
      )}

      {/* Input */}
      {!contactDeleted && <View
        style={[
          styles.inputBar,
          (replyTo || photos.length > 0 || preparing) && styles.inputBarJoined,
          { paddingBottom: keyboardOpen ? 8 : Math.max(insets.bottom, 8) },
        ]}
      >
        {recording ? <VoiceRecorder onSend={sendVoice} onClose={() => setRecording(false)} /> : <>
        {!typing && (
          <TouchableOpacity
            style={styles.toolBtn}
            hitSlop={TOOL_SLOP}
            onPress={() => { setSheet('photo'); setSheetOpen(true); }}
            disabled={!canTypeAndSend || preparing || photos.length >= PHOTOS_MAX}
            accessibilityRole="button"
            accessibilityLabel="Joindre des photos"
          >
            <Text style={[styles.toolText, !canTypeAndSend && styles.sendBtnDisabled]} maxFontSizeMultiplier={1.3}>📷</Text>
          </TouchableOpacity>
        )}
        <TouchableOpacity
          style={styles.ttlBtn}
          accessibilityRole="button"
          accessibilityLabel={`Messages éphémères : ${ttl.value ? ttl.label : 'désactivés'}. Messages cachés : ${hidden ? 'activés' : 'désactivés'}`}
          onPress={() => { setSheet('timer'); setSheetOpen(true); }}
          disabled={!canTypeAndSend}
        >
          <Text style={[styles.ttlText, ttl.value !== null && styles.ttlActive]} maxFontSizeMultiplier={1.3}>
            {hidden && '🙈'}{ttl.value ? `🔥${ttl.label}` : !hidden && '∞'}
          </Text>
        </TouchableOpacity>
        <TextInput
          style={[styles.textInput, !canTypeAndSend && styles.textInputDisabled]}
          placeholder={
            blocked                       ? 'Contact bloqué'
            : keyStatus === 'error'       ? 'Chiffrement non disponible'
            : waitingForContact           ? 'En attente du premier message…'
            :                              'Message…'
          }
          placeholderTextColor={theme.textFaint}
          value={input}
          onChangeText={handleChangeText}
          multiline
          maxLength={MAX_LENGTH}
          editable={canTypeAndSend}
          onSubmitEditing={handleSend}
          blurOnSubmit={false}
        />
        {/* `key` : sinon React garde le même bouton, et le micro hérite de la pâleur de l'autre */}
        {nothingToSend && !typing ? (
          <TouchableOpacity
            key="micro"
            style={[styles.toolBtn, !canTypeAndSend && styles.sendBtnDisabled]}
            hitSlop={TOOL_SLOP}
            onPress={startRecording}
            disabled={!canTypeAndSend}
            accessibilityRole="button"
            accessibilityLabel="Enregistrer un message vocal"
          >
            <Text style={styles.toolText} maxFontSizeMultiplier={1.3}>🎤</Text>
          </TouchableOpacity>
        ) : (
          <TouchableOpacity
            key="envoyer"
            style={[styles.sendBtn, (!canTypeAndSend || preparing || nothingToSend) && styles.sendBtnDisabled]}
            onPress={handleSend}
            disabled={!canTypeAndSend || preparing || nothingToSend}
            accessibilityRole="button"
            accessibilityLabel="Envoyer"
          >
            <Text style={styles.sendBtnText}>↑</Text>
          </TouchableOpacity>
        )}
        </>}
      </View>}

      <Sheet
        visible={sheetOpen}
        title={sheet === 'message' ? 'Message'
          : sheet === 'rename' ? 'Modifier le nom'
          : sheet === 'report' ? 'Signaler ce contact'
          : sheet === 'photo' ? 'Envoyer une photo'
          : sheet === 'timer' ? 'Vos prochains messages'
          : contactLabel(conversation, book)}
        text={sheet === 'message' || sheet === 'photo' ? undefined
          : sheet === 'timer'
            ? 'Un message caché ne s\'affiche que si votre contact le touche. La liste des conversations n\'en montre rien.'
          : sheet === 'rename'
            ? `Ce nom n'est visible que par vous, sur ce téléphone. Laissez vide pour revenir à « ${originalName(conversation, book)} ».`
          : sheet === 'report'
            ? 'Seul le motif est transmis. Le contenu de vos messages n\'est jamais envoyé au serveur.'
          : contactDeleted ? undefined
          : `Numéro se terminant par ${conversation.phone_last4}`}
        onClose={() => setSheetOpen(false)}
        onClosed={handleSheetClosed}
      >
        {sheet === 'photo' && CAN_TAKE_PHOTO && (
          <SheetAction label="Prendre une photo" onPress={() => closeSheetThen(addFromCamera)} />
        )}
        {sheet === 'photo' && (
          <SheetAction label="Choisir dans la galerie" onPress={() => closeSheetThen(addFromGallery)} />
        )}

        {sheet === 'timer' && TTL_OPTIONS.map((o, i) => (
          <SheetAction
            key={o.label}
            label={o.name}
            selected={i === ttlIndex}
            onPress={() => { setTtlIndex(i); setSheetOpen(false); }}
          />
        ))}
        {sheet === 'timer' && (
          <View style={styles.sheetGroup}>
            <SheetAction
              label="🙈 Cacher le message"
              selected={hidden}
              onPress={() => { setHidden(h => !h); setSheetOpen(false); }}
            />
          </View>
        )}

        {sheet === 'message' && !selected?.outgoing && !contactDeleted && (
          <SheetAction label="Répondre" onPress={replyToSelected} />
        )}
        {sheet === 'message' && !!selected?.content?.text && !isConcealed(selected) && (
          <SheetAction label="Copier le texte" onPress={copySelected} />
        )}

        {sheet === 'menu' && (
          <SheetAction
            label="Rechercher un message"
            onPress={() => { setSheetOpen(false); setSearching(true); }}
          />
        )}
        {sheet === 'menu' && !contactDeleted && (
          <SheetAction label="Modifier le nom" onPress={openRename} />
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

      {searching && (
        <MessageSearch
          messages={searchable}
          authorOf={m => nameOf(m.sender_id)}
          onPick={showFound}
          onClose={closeSearch}
        />
      )}

      {viewing && (
        <PhotoViewer
          convId={convId}
          media={viewing.media}
          caption={viewing.text}
          onClose={() => setViewing(null)}
        />
      )}
    </KeyboardAvoidingView>
  );
}

// Petits à l'œil, mais touchés sur la largeur de TOUCH
const TOOL_WIDTH = 34;
const TOOL_SLOP = { left: (TOUCH - TOOL_WIDTH) / 2, right: (TOUCH - TOOL_WIDTH) / 2 };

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
  bubbleMine: { alignSelf: 'flex-end', backgroundColor: t.bubbleMine, borderBottomRightRadius: 4 },
  bubbleTheirs: { alignSelf: 'flex-start', backgroundColor: t.bubbleTheirs, borderBottomLeftRadius: 4 },
  bubbleFound: { outlineWidth: 2, outlineColor: t.accent },
  day: {
    color: t.textSoft, fontSize: 13, fontWeight: '600', textAlign: 'center',
    marginTop: 8, marginBottom: 12,
  },
  bubbleText: { color: t.text, fontSize: 16, lineHeight: 22 },
  bubbleError: { color: t.danger, fontStyle: 'italic' },
  bubbleNote: { color: t.textSoft, fontStyle: 'italic' },
  caption: { marginTop: 6 },
  bubbleMeta: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: 6, marginTop: 3 },
  bubbleRefused: { color: t.danger, fontSize: 12, fontWeight: '600' },
  bubbleTime: { color: t.textSoft, fontSize: 11 },
  bubbleExpiry: { color: t.ephemeral, fontSize: 11 },
  inputBar: {
    flexDirection: 'row', alignItems: 'flex-end', gap: 8,
    paddingHorizontal: 12, paddingTop: 8,
    borderTopWidth: 1, borderTopColor: t.line, backgroundColor: t.bg,
  },
  inputBarJoined: { borderTopWidth: 0 },
  compose: { borderTopWidth: 1, borderTopColor: t.line, backgroundColor: t.bg },
  tray: { gap: 8, paddingHorizontal: 12, paddingTop: 8 },
  thumb: {
    width: 84, height: 84, borderRadius: 10, backgroundColor: t.surface,
    alignItems: 'center', justifyContent: 'center',
  },
  dropBtn: {
    position: 'absolute', top: 0, right: 0, width: TOUCH, height: TOUCH,
    alignItems: 'flex-end', padding: 4,
  },
  dropText: {
    width: 24, height: 24, borderRadius: 12, overflow: 'hidden', textAlign: 'center', lineHeight: 24,
    color: t.onAccent, backgroundColor: t.accentFill, fontSize: 13, fontWeight: '700',
  },
  toolBtn: { width: TOOL_WIDTH, height: TOUCH, alignItems: 'center', justifyContent: 'center' },
  toolText: { fontSize: 18 },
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
  sheetGroup: { marginTop: 4, paddingTop: 12, borderTopWidth: 1, borderTopColor: t.border },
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
