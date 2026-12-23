import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  View, Text, FlatList, TextInput, TouchableOpacity,
  StyleSheet, KeyboardAvoidingView, Platform, Alert,
  ActivityIndicator, AppState, Modal,
} from 'react-native';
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
import { contactLabel } from '../services/contact';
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

export default function ChatScreen({ conversation, onBack }: Props) {
  const { user } = useAuth();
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
  const [reportOpen, setReportOpen] = useState(false); // choix du motif de signalement
  const flatListRef = useRef<FlatList>(null);
  const loadingOlder = useRef(false);
  const suppressAutoScroll = useRef(false);        // pagination prepend must not yank to bottom
  const identityRecheckDone = useRef(false);       // one identity re-check per mount
  const identityRecheckRef = useRef<(() => void) | null>(null);
  const convId = conversation.conversation_id;
  // Compte supprimé : plus de clés ni de messages côté serveur. L'historique
  // déjà déchiffré reste sur ce téléphone, en lecture seule.
  const contactDeleted = conversation.contact_deleted === true;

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
    setReportOpen(false);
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

  const openContactMenu = () => {
    Alert.alert(
      contactLabel(conversation),
      undefined,
      [
        { text: 'Signaler', onPress: () => setReportOpen(true) },
        contactDeleted
          ? { text: 'Supprimer la conversation', style: 'destructive', onPress: confirmDeleteConversation }
          : blocked
            ? { text: 'Débloquer', onPress: toggleBlock }
            : { text: 'Bloquer', style: 'destructive', onPress: toggleBlock },
        { text: 'Annuler', style: 'cancel' },
      ]
    );
  };

  // ── Send message ──────────────────────────────────────────────────────────
  const handleSend = async () => {
    if (!input.trim() || !drReady || sending) return;
    const text = input.trim();
    setInput('');
    setSending(true);
    try {
      const { ciphertext, iv, header } = await drEncrypt(convId, text);
      const ratchetHeader = JSON.stringify(header);
      const expiresIn = TTL_OPTIONS[ttlIndex].value;
      const { id, sentAt, expiresAt } = await api.messages.send(convId, ciphertext, iv, ratchetHeader, expiresIn);
      // Own messages can never be re-decrypted (sending-chain key) — persist
      // before any reload can look them up, or they'd show as "other device"
      await setPlaintext(convId, id, text, expiresAt, { senderId: user!.id, sentAt }).catch(() => {});
      // upsert: a catch-up pass may already have listed it
      setMessages(prev => upsertMessage(prev, {
        id, sender_id: user!.id,
        ciphertext, iv, ratchet_header: ratchetHeader, sent_at: sentAt,
        expires_at: expiresAt, plaintext: text,
      }));
    } catch (err: any) {
      Alert.alert('Message non envoyé', err.message);
      setInput(text);
    } finally {
      setSending(false);
    }
  };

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

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity onPress={onBack} style={styles.backBtn}>
          <Text style={styles.backText}>←</Text>
        </TouchableOpacity>
        <View style={styles.headerInfo}>
          <Text style={styles.headerName}>
            {contactLabel(conversation)}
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
          <ActivityIndicator color="#4f9eff" size="small" style={{ marginRight: 4 }} />
        )}
        <TouchableOpacity
          onPress={openContactMenu}
          style={styles.menuBtn}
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
        ? <ActivityIndicator style={{ flex: 1 }} color="#4f9eff" />
        : (
          <FlatList
            ref={flatListRef}
            data={messages}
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
      {!contactDeleted && <View style={styles.inputBar}>
        <TouchableOpacity
          style={styles.ttlBtn}
          onPress={() => setTtlIndex(i => (i + 1) % TTL_OPTIONS.length)}
          disabled={!canTypeAndSend}
        >
          <Text style={[styles.ttlText, TTL_OPTIONS[ttlIndex].value !== null && styles.ttlActive]}>
            {TTL_OPTIONS[ttlIndex].value ? `🔥${TTL_OPTIONS[ttlIndex].label}` : '∞'}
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
          placeholderTextColor="#444"
          value={input}
          onChangeText={setInput}
          multiline
          editable={canTypeAndSend}
          onSubmitEditing={handleSend}
          blurOnSubmit={false}
        />
        <TouchableOpacity
          style={[styles.sendBtn, (!canTypeAndSend || !input.trim() || sending) && styles.sendBtnDisabled]}
          onPress={handleSend}
          disabled={!canTypeAndSend || !input.trim() || sending}
        >
          {sending
            ? <ActivityIndicator color="#fff" size="small" />
            : <Text style={styles.sendBtnText}>↑</Text>
          }
        </TouchableOpacity>
      </View>}

      {/* Choix du motif de signalement */}
      <Modal
        visible={reportOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setReportOpen(false)}
      >
        <TouchableOpacity
          style={styles.modalBackdrop}
          activeOpacity={1}
          onPress={() => setReportOpen(false)}
        >
          <View style={styles.modalSheet}>
            <Text style={styles.modalTitle}>Signaler ce contact</Text>
            <Text style={styles.modalText}>
              Seul le motif est transmis. Le contenu de vos messages n'est jamais envoyé au serveur.
            </Text>
            {REPORT_REASONS.map(r => (
              <TouchableOpacity
                key={r.value}
                style={styles.modalOption}
                onPress={() => sendReport(r.value)}
              >
                <Text style={styles.modalOptionText}>{r.label}</Text>
              </TouchableOpacity>
            ))}
            <TouchableOpacity style={styles.modalCancel} onPress={() => setReportOpen(false)}>
              <Text style={styles.modalCancelText}>Annuler</Text>
            </TouchableOpacity>
          </View>
        </TouchableOpacity>
      </Modal>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0a0a0f' },
  header: {
    flexDirection: 'row', alignItems: 'center',
    paddingTop: 60, paddingBottom: 14, paddingHorizontal: 16,
    borderBottomWidth: 1, borderBottomColor: '#1a1a2e', gap: 12,
  },
  backBtn: { padding: 4 },
  backText: { color: '#4f9eff', fontSize: 22 },
  menuBtn: { paddingHorizontal: 10, paddingVertical: 4 },
  menuText: { color: '#4f9eff', fontSize: 22, fontWeight: '700' },
  modalBackdrop: {
    flex: 1, backgroundColor: 'rgba(0,0,0,0.6)',
    justifyContent: 'flex-end', padding: 12,
  },
  modalSheet: {
    backgroundColor: '#161622', borderRadius: 16,
    borderWidth: 1, borderColor: '#2a2a40', padding: 16, gap: 8,
  },
  modalTitle: { color: '#fff', fontSize: 16, fontWeight: '700' },
  modalText: { color: '#aaa', fontSize: 13, lineHeight: 18, marginBottom: 6 },
  modalOption: {
    backgroundColor: '#1a1a2e', borderRadius: 12,
    paddingVertical: 14, paddingHorizontal: 14,
  },
  modalOptionText: { color: '#fff', fontSize: 15 },
  modalCancel: { paddingVertical: 12, alignItems: 'center' },
  modalCancelText: { color: '#4f9eff', fontSize: 15, fontWeight: '700' },
  headerInfo: { flex: 1 },
  headerName: { color: '#fff', fontSize: 16, fontWeight: '700' },
  headerSub: { color: '#3a7a3a', fontSize: 11, marginTop: 2 },
  statusBanner: {
    backgroundColor: '#0f1a2e', borderBottomWidth: 1,
    borderBottomColor: '#1a2a4a', padding: 12,
  },
  statusBannerError: { backgroundColor: '#1a0f00', borderBottomColor: '#3a2000' },
  statusBannerWarn: { backgroundColor: '#1a1505', borderBottomColor: '#3a3000' },
  statusText: { color: '#aaa', fontSize: 12, textAlign: 'center', lineHeight: 17 },
  messageList: { padding: 16, paddingBottom: 8 },
  bubble: { maxWidth: '78%', borderRadius: 16, padding: 10, marginBottom: 8 },
  bubbleMine: { alignSelf: 'flex-start', backgroundColor: '#1a3a6a', borderBottomLeftRadius: 4 },
  bubbleTheirs: { alignSelf: 'flex-end', backgroundColor: '#1a1a2e', borderBottomRightRadius: 4 },
  bubbleText: { color: '#fff', fontSize: 15, lineHeight: 20 },
  bubbleError: { color: '#f66', fontStyle: 'italic' },
  bubbleMeta: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: 6, marginTop: 4 },
  bubbleTime: { color: '#555', fontSize: 10 },
  bubbleExpiry: { color: '#c65', fontSize: 10 },
  inputBar: {
    flexDirection: 'row', alignItems: 'flex-end',
    padding: 12, gap: 8,
    borderTopWidth: 1, borderTopColor: '#1a1a2e', backgroundColor: '#0a0a0f',
  },
  textInput: {
    flex: 1, backgroundColor: '#161622', borderRadius: 20,
    paddingHorizontal: 16, paddingVertical: 10, color: '#fff',
    fontSize: 15, maxHeight: 120, borderWidth: 1, borderColor: '#2a2a40',
  },
  textInputDisabled: { opacity: 0.4 },
  sendBtn: {
    backgroundColor: '#4f9eff', width: 42, height: 42,
    borderRadius: 21, alignItems: 'center', justifyContent: 'center',
  },
  sendBtnDisabled: { backgroundColor: '#1a2a4a' },
  sendBtnText: { color: '#fff', fontSize: 18, fontWeight: '700' },
  ttlBtn: {
    width: 36, height: 36, borderRadius: 10,
    backgroundColor: '#161622', borderWidth: 1, borderColor: '#2a2a40',
    alignItems: 'center', justifyContent: 'center',
  },
  ttlText: { color: '#555', fontSize: 12, fontWeight: '600' },
  ttlActive: { color: '#c65' },
});
