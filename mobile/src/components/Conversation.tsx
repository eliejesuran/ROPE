/**
 * Une conversation à l'écran, à deux (ChatScreen) ou en groupe (GroupScreen) :
 * bulles, saisie, photos, vocaux, réponses et recherche. L'écran autour s'occupe
 * du reste : recevoir, chiffrer, et ce que propose son menu ⋯.
 */
import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  View, Text, FlatList, TextInput, TouchableOpacity,
  KeyboardAvoidingView, Platform, Alert,
  ActivityIndicator, AppState, Image, Keyboard, Linking, ScrollView,
  type NativeScrollEvent, type NativeSyntheticEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import { outbox, type Outgoing } from '../services/outbox';
import { upsertMessage } from '../services/messageList';
import { markUnread } from '../services/conversationCache';
import { createEchoGuard } from '../services/composer';
import {
  decodeContent, encodeContent, isQuiet, quoteOf, summary, type Content, type MediaRef, type Quote,
} from '../services/content';
import { NOTE } from '../services/groupStore';
import { hasLink } from '../services/links';
import { forgetFile, sealFile } from '../services/mediaFiles';
import {
  askCamera, CAN_TAKE_PHOTO, PHOTOS_MAX, pickPhotos, preparePhoto, takePhoto, type ReadyPhoto,
} from '../services/photos';
import { askMicrophone, voicePlayer } from '../services/voice';
import { dayLabel, startsNewDay } from '../services/dates';
import { makeStyles, useTheme, TOUCH, INPUT_RESET } from '../services/theme';
import { Sheet, SheetAction, useAfterSheet } from './Sheet';
import { LinkedText } from './LinkedText';
import { MessageSearch } from './MessageSearch';
import { PhotoBubble, PhotoViewer } from './Photo';
import { QuoteView } from './QuoteView';
import { SwipeRow } from './SwipeRow';
import { VoiceBubble } from './VoiceBubble';
import { VoiceRecorder } from './VoiceRecorder';
import { useKeyboardOpen } from './useKeyboardOpen';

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

export interface Message {
  id: string;
  client_id?: string | null;   // identifiant d'envoi, sur mes propres messages
  sender_id: string;           // NOTE : une ligne écrite par l'app, dans un groupe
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
/** `id` : l'identifiant du message, ou celui qu'il avait avant d'être confirmé. */
const isMessage = (m: Message, id: string | null) => id !== null && (m.id === id || m.client_id === id);

function formatExpiry(expiresAt: string): string {
  const ms = new Date(expiresAt).getTime() - Date.now();
  if (ms <= 0) return 'expiré';
  const secs = Math.floor(ms / 1000);
  if (secs < 3600) return `${Math.floor(secs / 60)}min`;
  if (secs < 86400) return `${Math.floor(secs / 3600)}h`;
  return `${Math.floor(secs / 86400)}j`;
}

/** Messages rangés, et ceux qui attendent d'être confirmés par le serveur. */
export function useMessages(convId: string) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [pending, setPending] = useState<Outgoing[]>([]);

  // Confirmé, un message passe de la file à la liste d'un seul coup : il ne
  // disparaît pas de l'écran entre les deux.
  useEffect(() => {
    let mounted = true;
    outbox.pending(convId).then(p => { if (mounted) setPending(p); });
    const unsubscribe = outbox.subscribe(convId, ({ pending, sent }) => {
      setPending(pending);
      if (!sent) return;
      setMessages(prev => upsertMessage(prev, {
        id: sent.result.id, client_id: sent.id, sender_id: sent.senderId,
        sent_at: sent.result.sentAt, expires_at: sent.result.expiresAt, plaintext: sent.text,
      }));
    });
    return () => { mounted = false; unsubscribe(); };
  }, [convId]);

  return { messages, setMessages, pending };
}

export interface Author { name: string; color: string; tag?: string }

interface Props {
  convId: string;
  selfId: string;
  title: string;
  subtitle: string;
  busy?: boolean;
  onTitle?: () => void;
  menuLabel: string;                             // ce que VoiceOver dit du bouton ⋯
  onMenu: () => void;
  onBack: () => void;
  banners?: React.ReactNode;
  messages: Message[];
  pending: Outgoing[];
  loading: boolean;
  /** À garder d'un rendu à l'autre (`useCallback`), comme `author` et `onStartReached` : la liste en dépend. */
  nameOf: (senderId: string) => string;
  /** Dans un groupe : qui écrit, au-dessus de sa bulle. */
  author?: (senderId: string) => Author;
  onStartReached?: () => void;
  autoPhotos?: boolean;                          // faux : une photo ne vient que si on la touche
  readOnly: boolean;                             // historique seulement
  canWrite: boolean;
  placeholder: string;
  hiddenHelp: string;                            // qui doit toucher un message caché
  send: (message: { text: string; expiresIn: number | null; mediaId?: string }) => Promise<void>;
  searching: boolean;
  onSearchEnd: () => void;
  /** Message à montrer à l'ouverture, au lieu du dernier (recherche générale). */
  openAt?: string;
  /** Feuilles du menu ⋯. */
  children?: React.ReactNode;
}

export function Conversation({
  convId, selfId, title, subtitle, busy, onTitle, menuLabel, onMenu, onBack, banners, messages, pending, loading,
  nameOf, author, onStartReached, autoPhotos = true, readOnly, canWrite, placeholder, hiddenHelp, send,
  searching, onSearchEnd, openAt, children,
}: Props) {
  const styles = useStyles();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const keyboardOpen = useKeyboardOpen();
  const [input, setInput] = useState('');
  const [ttlIndex, setTtlIndex] = useState(0);
  const [hidden, setHidden] = useState(false);     // le contact devra toucher le message pour le lire
  const [revealed, setRevealed] = useState(NONE);  // messages cachés que j'ai touchés
  const revealedRef = useRef(revealed);
  revealedRef.current = revealed;
  const typing = input !== '';     // toute la place au texte ; 📷 et 🎤 reviennent quand il est effacé
  const [tick, setTick] = useState(0);             // les 🔥 comptent à rebours
  // Une seule feuille dont le contenu change : iOS n'enchaîne pas bien deux Modal
  const [sheet, setSheet] = useState<'message' | 'photo' | 'timer'>('message');
  const [sheetOpen, setSheetOpen] = useState(false);
  const [selected, setSelected] = useState<Row | null>(null);   // message touché longuement
  const [replyTo, setReplyTo] = useState<Quote | null>(null);
  const [photos, setPhotos] = useState<ReadyPhoto[]>([]);       // choisies, pas encore envoyées
  const [preparing, setPreparing] = useState(false);
  const [recording, setRecording] = useState(false);
  const [viewing, setViewing] = useState<Extract<Content, { kind: 'photo' }> | null>(null);
  const [found, setFound] = useState(openAt ?? null);       // message cherché, encadré
  const flatListRef = useRef<FlatList>(null);
  // Message cherché : il reste à l'écran quoi qu'il arrive autour (photos qui
  // se chargent, messages reçus), tant qu'on ne touche pas à la conversation
  const goingTo = useRef(openAt ?? null);
  const atBottom = useRef(!openAt);                // l'utilisateur n'est pas remonté dans l'historique
  const dragged = useRef(false);                   // défilement dû au doigt, pas à l'app
  const lastRow = useRef<string | undefined>(undefined);
  const echoGuard = useRef(createEchoGuard()).current;
  // Contenu du champ, à jour tout de suite : l'état React, lui, ne l'est qu'au
  // rendu suivant, et un double appui enverrait deux fois le même texte
  const draft = useRef('');
  const sentAt = useRef(0);
  const photosRef = useRef<ReadyPhoto[]>([]);
  const choosePhotos = (next: ReadyPhoto[]) => { photosRef.current = next; setPhotos(next); };

  useEffect(() => {
    markUnread(convId, false).catch(() => {});
    // Un message caché se recache quand l'app n'est plus devant, même en plein
    // écran, et ne continue pas de parler
    const sub = AppState.addEventListener('change', s => {
      if (s === 'active') return;
      if (revealedRef.current.size > 0) voicePlayer.stop();
      setRevealed(NONE);
      setViewing(v => (v?.hidden ? null : v));
    });
    // 🔥 countdowns are computed at render time — tick to refresh them
    const tickId = setInterval(() => setTick(t => t + 1), 30000);
    return () => {
      sub.remove();
      clearInterval(tickId);
      voicePlayer.stop();
      for (const p of photosRef.current) forgetFile(p.uri);
    };
  }, []);

  // Clavier affiché : les derniers messages restent visibles au-dessus du champ
  // (sauf le clavier de la recherche, qui ne doit pas déplacer la conversation)
  useEffect(() => {
    if (searching) return;
    const sub = Keyboard.addListener('keyboardDidShow', () => {
      goingTo.current = null;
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
    if ((!typed && chosen.length === 0) || preparing || !canWrite) return;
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
    goingTo.current = null;
    try {
      await send({
        mediaId: media?.id,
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

  const { closeThen: closeSheetThen, onClosed: handleSheetClosed } = useAfterSheet(() => setSheetOpen(false));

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
    ...messages.filter(m => (!m.expires_at || new Date(m.expires_at).getTime() > Date.now())
      && (m.plaintext === undefined || !isQuiet(m.plaintext))),
    // Dans un groupe, le message garde l'identifiant tiré ici : déjà rangé, il n'attend plus
    ...pending.filter(p => !messages.some(m => m.id === p.id)).map(p => ({
      id: p.id, client_id: p.id, sender_id: p.senderId,
      sent_at: p.createdAt, plaintext: p.text, outgoing: p,
    })),
  ].map((m: Message) => ({
    ...m, content: m.error || m.plaintext === undefined ? undefined : decodeContent(m.plaintext),
  })), [messages, pending, tick]);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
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
    const opening = lastRow.current === undefined;
    lastRow.current = last;
    if (scrollToFound()) return;
    // Une page plus ancienne ajoutée en haut ne ramène pas en bas
    if (added || atBottom.current) scrollToBottom(added && !opening);
  };

  const handleScrollEnd = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (!dragged.current) return;
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    atBottom.current = contentOffset.y + layoutMeasurement.height >= contentSize.height - 80;
  };

  // ── Réponse, copie et recherche ───────────────────────────────────────────
  /** Message caché reçu, pas encore touché. */
  const isConcealed = (row: Row) =>
    !!row.content?.hidden && row.sender_id !== selfId && !revealed.has(rowKey(row));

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

  const replyToSelected = () => {
    setSheetOpen(false);
    if (selected?.content) setReplyTo(quoteOf(selected, selected.content));
  };

  const copySelected = () => {
    setSheetOpen(false);
    Clipboard.setStringAsync(selected?.content?.text ?? '')
      .catch(() => Alert.alert('Copie impossible', 'Réessayez dans un instant.'));
  };

  // Une photo ou un vocal se retrouve par « photo » ou « vocal »
  const searchable = useMemo(
    () => (searching ? rows.filter(r => r.sender_id !== NOTE)
      .map(r => ({ ...r, plaintext: r.content && summary(r.content) })) : []),
    [searching, rows],
  );

  const showFound = (item: Message) => {
    Keyboard.dismiss();
    onSearchEnd();
    setFound(item.id);
    goingTo.current = item.id;
    scrollToFound();
  };

  /** Faux s'il n'y a pas de message cherché, ou s'il n'est pas (encore) là. */
  const scrollToFound = (): boolean => {
    const index = rowsRef.current.findIndex(m => isMessage(m, goingTo.current));
    if (index < 0) return false;
    atBottom.current = false;
    flatListRef.current?.scrollToIndex({ index, viewPosition: 0.5, animated: false });
    return true;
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
    const isMine = item.sender_id === selfId;
    const newDay = startsNewDay(item.sent_at, rows[index - 1]?.sent_at);
    const day = newDay && (
      <Text style={styles.day} accessibilityRole="header">{dayLabel(item.sent_at)}</Text>
    );
    if (item.sender_id === NOTE) return <>{day}<Text style={styles.note}>{item.plaintext}</Text></>;
    // Dit une fois pour une suite de messages de la même personne
    const by = !isMine && (newDay || rows[index - 1].sender_id !== item.sender_id) ? author?.(item.sender_id) : undefined;
    const expiryLabel = item.expires_at ? formatExpiry(item.expires_at) : null;
    const { content, outgoing } = item;
    const readable = content && content.kind !== 'unknown';
    // Pas encore chez le contact : il n'aurait rien à quoi rattacher la réponse
    const canReply = readable && !outgoing && !readOnly;
    const concealed = isConcealed(item);
    const canCopy = readable && !!content.text && !concealed;
    const onLongPress = canReply || canCopy ? () => openMessageMenu(item) : undefined;
    const bubble = (
      <View style={[
        styles.bubble, isMine ? styles.bubbleMine : styles.bubbleTheirs,
        isMessage(item, found) && styles.bubbleFound,
      ]}>
        {by && (
          <Text style={[styles.author, { color: by.color }]} numberOfLines={1}>
            {by.name}{!!by.tag && <Text style={styles.tag}>  {by.tag}</Text>}
          </Text>
        )}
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
            auto={autoPhotos}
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
        {day}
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
      contentContainerStyle={[styles.messageList, readOnly && { paddingBottom: insets.bottom + 8 }]}
      keyboardShouldPersistTaps="handled"
      onLayout={() => { if (atBottom.current) scrollToBottom(false); }}
      onContentSizeChange={handleContentSizeChange}
      onScrollBeginDrag={() => {
        dragged.current = true;
        atBottom.current = false;
        goingTo.current = null;
        setFound(null);
      }}
      onScrollToIndexFailed={({ index, averageItemLength }) => {
        // Bulle pas encore mesurée : s'en approcher, puis viser juste
        flatListRef.current?.scrollToOffset({ offset: averageItemLength * index, animated: false });
        setTimeout(scrollToFound, 100);
      }}
      onScrollEndDrag={handleScrollEnd}
      onMomentumScrollEnd={handleScrollEnd}
      onScrollToTop={() => { atBottom.current = false; goingTo.current = null; }}
      onStartReached={onStartReached}
      onStartReachedThreshold={0.1}
      maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
    />
  ), [rows, found, revealed, onStartReached, styles, selfId, nameOf, author, readOnly, autoPhotos, insets.bottom]);

  const ttl = TTL_OPTIONS[ttlIndex];
  const nothingToSend = !input.trim() && photos.length === 0 && !preparing;

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <View style={[styles.header, { paddingTop: insets.top + 4 }]}>
        <TouchableOpacity
          onPress={onBack}
          style={styles.iconBtn}
          accessibilityRole="button"
          accessibilityLabel="Retour"
        >
          <Text style={styles.backText}>←</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.headerInfo} onPress={onTitle} disabled={!onTitle} activeOpacity={0.7}>
          <Text style={styles.headerName} numberOfLines={1}>{title}</Text>
          <Text style={styles.headerSub} numberOfLines={1}>{subtitle}</Text>
        </TouchableOpacity>
        {busy && <ActivityIndicator color={theme.accent} size="small" />}
        <TouchableOpacity
          onPress={onMenu}
          style={styles.iconBtn}
          accessibilityRole="button"
          accessibilityLabel={menuLabel}
        >
          <Text style={styles.menuText}>⋯</Text>
        </TouchableOpacity>
      </View>

      {banners}

      {/* Messages */}
      {loading && rows.length === 0
        ? <ActivityIndicator style={{ flex: 1 }} color={theme.accent} />
        : messageList}

      {/* Réponse en cours, photos choisies */}
      {!readOnly && (replyTo || photos.length > 0 || preparing) && (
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
      {!readOnly && <View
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
            disabled={!canWrite || preparing || photos.length >= PHOTOS_MAX}
            accessibilityRole="button"
            accessibilityLabel="Joindre des photos"
          >
            <Text style={[styles.toolText, !canWrite && styles.sendBtnDisabled]} maxFontSizeMultiplier={1.3}>📷</Text>
          </TouchableOpacity>
        )}
        <TouchableOpacity
          style={styles.ttlBtn}
          accessibilityRole="button"
          accessibilityLabel={`Messages éphémères : ${ttl.value ? ttl.label : 'désactivés'}. Messages cachés : ${hidden ? 'activés' : 'désactivés'}`}
          onPress={() => { setSheet('timer'); setSheetOpen(true); }}
          disabled={!canWrite}
        >
          <Text style={[styles.ttlText, ttl.value !== null && styles.ttlActive]} maxFontSizeMultiplier={1.3}>
            {hidden && '🙈'}{ttl.value ? `🔥${ttl.label}` : !hidden && '∞'}
          </Text>
        </TouchableOpacity>
        <TextInput
          style={[styles.textInput, !canWrite && styles.textInputDisabled]}
          placeholder={placeholder}
          placeholderTextColor={theme.textFaint}
          value={input}
          onChangeText={handleChangeText}
          multiline
          maxLength={MAX_LENGTH}
          editable={canWrite}
          onSubmitEditing={handleSend}
          blurOnSubmit={false}
        />
        {/* `key` : sinon React garde le même bouton, et le micro hérite de la pâleur de l'autre */}
        {nothingToSend && !typing ? (
          <TouchableOpacity
            key="micro"
            style={[styles.toolBtn, !canWrite && styles.sendBtnDisabled]}
            hitSlop={TOOL_SLOP}
            onPress={startRecording}
            disabled={!canWrite}
            accessibilityRole="button"
            accessibilityLabel="Enregistrer un message vocal"
          >
            <Text style={styles.toolText} maxFontSizeMultiplier={1.3}>🎤</Text>
          </TouchableOpacity>
        ) : (
          <TouchableOpacity
            key="envoyer"
            style={[styles.sendBtn, (!canWrite || preparing || nothingToSend) && styles.sendBtnDisabled]}
            onPress={handleSend}
            disabled={!canWrite || preparing || nothingToSend}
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
        title={sheet === 'message' ? 'Message' : sheet === 'photo' ? 'Envoyer une photo' : 'Vos prochains messages'}
        text={sheet === 'timer' ? hiddenHelp : undefined}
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

        {sheet === 'message' && !selected?.outgoing && !readOnly && (
          <SheetAction label="Répondre" onPress={replyToSelected} />
        )}
        {sheet === 'message' && !!selected?.content?.text && !isConcealed(selected) && (
          <SheetAction label="Copier le texte" onPress={copySelected} />
        )}
      </Sheet>

      {children}

      {searching && (
        <MessageSearch
          messages={searchable}
          authorOf={m => nameOf(m.sender_id)}
          onPick={showFound}
          onClose={onSearchEnd}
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

/** Bandeau sous l'en-tête : ce qui empêche d'écrire, ou ce qu'il faut savoir. */
export function StatusBanner({ kind, children }: { kind?: 'warn' | 'error'; children: React.ReactNode }) {
  const styles = useStyles();
  return (
    <View style={[styles.statusBanner, kind === 'warn' && styles.statusBannerWarn, kind === 'error' && styles.statusBannerError]}>
      <Text style={styles.statusText}>{children}</Text>
    </View>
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
  note: {
    color: t.textSoft, fontSize: 13, lineHeight: 18, textAlign: 'center',
    paddingHorizontal: 24, marginBottom: 10,
  },
  author: { fontSize: 14, fontWeight: '700', marginBottom: 2 },
  tag: { fontSize: 12, fontWeight: '400' },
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
}));
