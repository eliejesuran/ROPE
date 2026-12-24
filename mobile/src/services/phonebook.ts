/** Accès au carnet d'adresses du téléphone (module natif, autorisation). */
import * as Contacts from 'expo-contacts';
import {
  getContactBook, syncPhonebook, stopSync, SYNC_EVERY_MS,
  type ContactBook, type PhonebookEntry,
} from './contactBook';

export class ContactsDenied extends Error {}

async function readPhonebook(): Promise<PhonebookEntry[]> {
  const { data } = await Contacts.getContactsAsync({ fields: [Contacts.Fields.PhoneNumbers] });
  return data
    .filter(c => c.name && c.phoneNumbers?.length)
    .map(c => ({ name: c.name, numbers: c.phoneNumbers!.map(p => p.number ?? '') }));
}

/** À la demande de l'utilisateur : demande l'autorisation, puis synchronise. */
export async function enableSync(): Promise<ContactBook> {
  const { granted } = await Contacts.requestPermissionsAsync();
  if (!granted) throw new ContactsDenied();
  return syncPhonebook(await readPhonebook());
}

/**
 * À l'ouverture de la liste : une fois par jour au plus, et seulement si
 * l'utilisateur l'a activée. Autorisation retirée dans les réglages du
 * téléphone : on oublie ce qui venait du carnet.
 */
export async function refreshSync(): Promise<ContactBook> {
  const book = await getContactBook();
  if (!book.sync) return book;
  const { granted } = await Contacts.getPermissionsAsync();
  if (!granted) return stopSync();
  if (Date.now() - (book.lastSyncAt ?? 0) < SYNC_EVERY_MS) return book;
  return syncPhonebook(await readPhonebook());
}
