/**
 * Ce que ce téléphone sait des contacts, et que le serveur ignore :
 *   - le nom que l'utilisateur leur donne (« pour moi ») ;
 *   - s'il l'a demandé, ceux de son carnet d'adresses qui ont ROPE.
 *
 * Fichier chiffré (secureFiles.ts), effacé avec le reste à la suppression du
 * compte ou quand un autre compte se connecte sur le téléphone.
 *
 * Synchronisation : facultative, désactivée par défaut. Les numéros partent en
 * HTTPS vers POST /api/contacts/match, qui répond lesquels ont un compte et
 * n'enregistre rien. Les noms du carnet ne quittent jamais le téléphone.
 */
import * as SecureStore from 'expo-secure-store';
import { getJSON, setJSON } from './secureFiles';
import { api } from './api';
import { toE164 } from './phone';

const FILE = 'contact_book';
const BATCH = 250;                              // limite du serveur par requête
export const SYNC_EVERY_MS = 24 * 60 * 60 * 1000;

export interface PhonebookMatch {
  id: string;            // identifiant ROPE
  name: string;          // nom dans le carnet d'adresses
  phone: string;         // E.164
  phoneLast4: string;
  displayName: string | null;
}

export interface ContactBook {
  nicknames: Record<string, string>;            // contact_id → nom choisi
  sync: boolean;
  lastSyncAt: number | null;
  matches: PhonebookMatch[];
}

const EMPTY: ContactBook = { nicknames: {}, sync: false, lastSyncAt: null, matches: [] };

export interface PhonebookEntry {
  name: string;
  numbers: string[];
}

export async function getContactBook(): Promise<ContactBook> {
  return { ...EMPTY, ...(await getJSON<ContactBook>(FILE)) };
}

// Lecture-modification-écriture : une à la fois, sinon deux modifications
// simultanées (surnom + synchronisation) en perdraient une
let queue: Promise<unknown> = Promise.resolve();
function update(change: (book: ContactBook) => ContactBook): Promise<ContactBook> {
  const run = queue.then(async () => {
    const next = change(await getContactBook());
    await setJSON(FILE, next);
    return next;
  });
  queue = run.catch(() => {});
  return run;
}

/** Nom choisi pour un contact ; vide = revenir à son nom d'origine. */
export function setNickname(contactId: string, name: string): Promise<ContactBook> {
  return update(book => {
    const nicknames = { ...book.nicknames };
    const clean = name.trim();
    if (clean) nicknames[contactId] = clean; else delete nicknames[contactId];
    return { ...book, nicknames };
  });
}

/** Compare le carnet d'adresses au serveur et garde les correspondances. */
export async function syncPhonebook(entries: PhonebookEntry[]): Promise<ContactBook> {
  const own = await SecureStore.getItemAsync('state_owner_phone');
  const names = new Map<string, string>();      // numéro → premier nom rencontré
  for (const { name, numbers } of entries) {
    for (const raw of numbers) {
      const phone = toE164(raw, own);
      if (phone && phone !== own && !names.has(phone)) names.set(phone, name);
    }
  }

  const phones = [...names.keys()];
  const matches: PhonebookMatch[] = [];
  for (let i = 0; i < phones.length; i += BATCH) {
    const res = await api.contacts.match(phones.slice(i, i + BATCH));
    for (const m of res.matches) {
      if (names.has(m.phone)) matches.push({ ...m, name: names.get(m.phone)! });
    }
  }
  return update(book => ({ ...book, sync: true, lastSyncAt: Date.now(), matches }));
}

/** Arrête la synchronisation et oublie ce qui venait du carnet d'adresses. */
export function stopSync(): Promise<ContactBook> {
  return update(book => ({ ...book, sync: false, lastSyncAt: null, matches: [] }));
}
