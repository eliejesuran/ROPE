/**
 * Local plaintext store — Signal model.
 *
 * Double Ratchet message keys are single-use (forward secrecy): a message can
 * only ever be decrypted ONCE. So the plaintext is persisted locally right
 * after the first decryption (or at send time for own messages) and served
 * from here on every subsequent display. The server is only used to fetch
 * never-seen ciphertexts: sender and date are stored too, so the history stays
 * readable offline, and after the contact deletes their account (the server
 * then erases its copy, the received messages stay on this phone).
 *
 * Storage: one JSON file per conversation in the app's document directory,
 * encrypted with AES-256-GCM under a device-local key held in SecureStore.
 * Entries carry the message's expiry so ephemeral messages also vanish from
 * the local store, even offline.
 */

import * as FileSystem from 'expo-file-system/legacy';
import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';
import { aesGcmEncryptString, aesGcmDecryptString, b64ToU8 } from './aes';
import { isQuiet, mediaOf } from './content';
import { removeConversationMedia, removeMedia, wipeMediaFiles } from './mediaFiles';

const STORE_DIR = `${FileSystem.documentDirectory}msgstore/`;

interface StoredMessage {
  p: string;             // plaintext
  exp?: string | null;   // expires_at ISO — pruned locally once past
  s?: string;            // sender_id  ┐ absent from entries written before
  t?: string;            // sent_at ISO ┘ these fields existed (see rememberMeta)
}

export interface MessageMeta {
  id: string;
  sender_id: string;
  sent_at: string;
}

export interface HistoryMessage extends MessageMeta {
  plaintext: string;
  expires_at: string | null;
}

type ConvStore = Record<string, StoredMessage>; // messageId → entry

// In-memory cache + per-conversation write serialization
const memCache     = new Map<string, ConvStore>();
const fileLocks    = new Map<string, Promise<void>>();
const loadPromises = new Map<string, Promise<ConvStore>>();

function withFileLock(convId: string, fn: () => Promise<void>): Promise<void> {
  const prev = fileLocks.get(convId) ?? Promise.resolve();
  const run  = prev.then(fn);
  fileLocks.set(convId, run.then(() => undefined, () => undefined));
  return run;
}

// Promesse EN VOL mémoïsée (même raison que secureFiles.ts) : à l'ouverture
// d'une conversation, la boucle loadMissed() et le handler socket écrivent
// du clair en concurrence. Sur une installation neuve, deux clés générées =
// un clair définitivement illisible, car sa clé Double Ratchet est déjà
// consommée et le message ne peut pas être re-déchiffré.
let storeKeyPromise: Promise<Uint8Array> | null = null;

async function loadOrCreateStoreKey(): Promise<Uint8Array> {
  let keyB64 = await SecureStore.getItemAsync('msgstore_key');
  if (!keyB64) {
    const bytes = await Crypto.getRandomBytesAsync(32);
    keyB64 = btoa(String.fromCharCode(...bytes));
    await SecureStore.setItemAsync('msgstore_key', keyB64);
  }
  return b64ToU8(keyB64);
}

function getStoreKey(): Promise<Uint8Array> {
  if (!storeKeyPromise) {
    storeKeyPromise = loadOrCreateStoreKey().catch((err) => {
      storeKeyPromise = null;
      throw err;
    });
  }
  return storeKeyPromise;
}

function fileFor(convId: string): string {
  return `${STORE_DIR}${convId}.json`;
}

/** Message éphémère expiré : sa photo ou sa voix part avec son texte. */
function forget(convId: string, store: ConvStore, msgId: string): void {
  const media = mediaOf(store[msgId].p);
  if (media) removeMedia(convId, media.id);
  delete store[msgId];
}

function loadConvStore(convId: string): Promise<ConvStore> {
  const cached = memCache.get(convId);
  if (cached) return Promise.resolve(cached);

  // Memoise the in-flight load so concurrent callers share ONE store object —
  // two parallel loads would each build their own copy and lose writes.
  let pending = loadPromises.get(convId);
  if (!pending) {
    pending = doLoadConvStore(convId).finally(() => loadPromises.delete(convId));
    loadPromises.set(convId, pending);
  }
  return pending;
}

async function doLoadConvStore(convId: string): Promise<ConvStore> {
  let store: ConvStore = {};
  try {
    const info = await FileSystem.getInfoAsync(fileFor(convId));
    if (info.exists) {
      const raw = await FileSystem.readAsStringAsync(fileFor(convId));
      const { iv, data } = JSON.parse(raw);
      const key = await getStoreKey();
      store = JSON.parse(await aesGcmDecryptString(key, data, iv));
    }
  } catch {
    // Unreadable/corrupt store — start fresh rather than blocking the chat
    store = {};
  }

  // Honour ephemeral expiry locally, even if the server purge hasn't run
  const now = Date.now();
  let pruned = false;
  for (const [id, entry] of Object.entries(store)) {
    if (entry.exp && new Date(entry.exp).getTime() <= now) {
      forget(convId, store, id);
      pruned = true;
    }
  }

  memCache.set(convId, store);
  if (pruned) await persistConvStore(convId);
  return store;
}

async function persistConvStore(convId: string): Promise<void> {
  return withFileLock(convId, async () => {
    const store = memCache.get(convId) ?? {};
    const key   = await getStoreKey();
    const { ciphertext, iv } = await aesGcmEncryptString(key, JSON.stringify(store));
    await FileSystem.makeDirectoryAsync(STORE_DIR, { intermediates: true }).catch(() => {});
    await FileSystem.writeAsStringAsync(fileFor(convId), JSON.stringify({ iv, data: ciphertext }));
  });
}

/** Returns the cached plaintext for a message, or null if never decrypted here. */
export async function getPlaintext(convId: string, msgId: string): Promise<string | null> {
  const store = await loadConvStore(convId);
  const entry = store[msgId];
  if (!entry) return null;
  if (entry.exp && new Date(entry.exp).getTime() <= Date.now()) {
    forget(convId, store, msgId);
    await persistConvStore(convId);
    return null;
  }
  return entry.p;
}

/** Persists a decrypted (or just-sent) plaintext. Write-through to disk. */
export async function setPlaintext(
  convId: string,
  msgId: string,
  plaintext: string,
  expiresAt?: string | null,
  meta?: { senderId: string; sentAt: string }
): Promise<void> {
  const store = await loadConvStore(convId);
  store[msgId] = {
    p: plaintext,
    ...(expiresAt ? { exp: expiresAt } : {}),
    ...(meta ? { s: meta.senderId, t: meta.sentAt } : {}),
  };
  await persistConvStore(convId);
}

/**
 * Adds sender and date to entries that lack them (written by an older version),
 * while the server still knows them. One disk write at most.
 */
export async function rememberMeta(convId: string, messages: MessageMeta[]): Promise<void> {
  const store = await loadConvStore(convId);
  let changed = false;
  for (const m of messages) {
    const entry = store[m.id];
    if (!entry || (entry.s && entry.t)) continue;
    entry.s = m.sender_id;
    entry.t = m.sent_at;
    changed = true;
  }
  if (changed) await persistConvStore(convId);
}

/** Everything to show on this phone for a conversation, oldest first. */
export async function getHistory(convId: string): Promise<HistoryMessage[]> {
  const store = await loadConvStore(convId);
  const now = Date.now();
  return Object.entries(store)
    .filter(([, e]) => e.s && e.t && !(e.exp && new Date(e.exp).getTime() <= now) && !isQuiet(e.p))
    .map(([id, e]) => ({
      id, sender_id: e.s!, sent_at: e.t!, plaintext: e.p, expires_at: e.exp ?? null,
    }))
    .sort((a, b) => new Date(a.sent_at).getTime() - new Date(b.sent_at).getTime());
}

/** Deletes one conversation's local history (e.g. conversation removal). */
export async function deleteConversationStore(convId: string): Promise<void> {
  memCache.delete(convId);
  await FileSystem.deleteAsync(fileFor(convId), { idempotent: true }).catch(() => {});
  await removeConversationMedia(convId);
}

/** Erases the whole local message store + its encryption key (GDPR deletion). */
export async function wipeMessageStore(): Promise<void> {
  memCache.clear();
  await FileSystem.deleteAsync(STORE_DIR, { idempotent: true }).catch(() => {});
  await wipeMediaFiles();
  await SecureStore.deleteItemAsync('msgstore_key');
  storeKeyPromise = null;   // sinon la clé effacée resterait mémoïsée
}
