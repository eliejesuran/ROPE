import * as SecureStore from 'expo-secure-store';
import * as Contacts from 'expo-contacts';
import { contactLabel, originalName } from '../services/contact';
import { getContactBook, setNickname, stopSync, syncPhonebook, SYNC_EVERY_MS } from '../services/contactBook';
import { enableSync, refreshSync, ContactsDenied } from '../services/phonebook';
import { wipeSecureFiles } from '../services/secureFiles';

const contacts = Contacts as any;
let asked: string[][] = [];
let registered: Record<string, { id: string; displayName: string | null }> = {};

jest.mock('../services/api', () => ({
  api: {
    contacts: {
      match: async (phones: string[]) => {
        asked.push(phones);
        return {
          matches: phones.filter(p => registered[p])
            .map(p => ({ phone: p, phoneLast4: p.slice(-4), ...registered[p] })),
        };
      },
    },
  },
}));

const bob = { contact_id: 'id-bob', display_name: 'Bobby', phone_last4: '2222' };

beforeEach(async () => {
  asked = [];
  registered = { '+32472222222': { id: 'id-bob', displayName: 'Bobby' } };
  contacts.__set({ granted: true, contacts: [{ name: 'Bob Martin', phoneNumbers: [{ number: '0472 22 22 22' }] }] });
  await wipeSecureFiles();
  await SecureStore.setItemAsync('state_owner_phone', '+32471111111');
});

describe('nom d\'un contact', () => {
  it('celui que je donne, sinon mon carnet, sinon le sien, sinon son numéro', async () => {
    expect(contactLabel({ ...bob, display_name: null }, await getContactBook())).toBe('+·······2222');
    expect(contactLabel(bob, await getContactBook())).toBe('Bobby');
    expect(contactLabel(bob, await enableSync())).toBe('Bob Martin');
    const book = await setNickname('id-bob', '  Bob du foot ');
    expect(contactLabel(bob, book)).toBe('Bob du foot');
    expect(originalName(bob, book)).toBe('Bob Martin');
  });

  it('effacer le surnom rend le nom d\'origine', async () => {
    await setNickname('id-bob', 'Bob du foot');
    expect(contactLabel(bob, await setNickname('id-bob', '  '))).toBe('Bobby');
  });

  it('un compte supprimé garde le nom que je lui ai donné, et rien d\'autre', async () => {
    const gone = { contact_id: 'id-bob', display_name: null, phone_last4: '****', contact_deleted: true };
    expect(contactLabel(gone, await getContactBook())).toBe('Compte supprimé');
    expect(contactLabel(gone, await setNickname('id-bob', 'Bob'))).toBe('Bob (compte supprimé)');
  });

  it('deux modifications simultanées ne se perdent pas', async () => {
    await Promise.all([setNickname('a', 'Alice'), setNickname('b', 'Bruno'), enableSync()]);
    const book = await getContactBook();
    expect(book.nicknames).toEqual({ a: 'Alice', b: 'Bruno' });
    expect(book.matches).toHaveLength(1);
  });
});

describe('synchronisation du carnet d\'adresses', () => {
  it('désactivée par défaut : rien n\'est lu ni envoyé', async () => {
    const before = contacts.__reads;
    expect((await refreshSync()).sync).toBe(false);
    expect(contacts.__reads).toBe(before);
    expect(asked).toEqual([]);
  });

  it('n\'envoie que des numéros : ni noms, ni le sien, ni doublons', async () => {
    await syncPhonebook([
      { name: 'Moi', numbers: ['0471 11 11 11'] },
      { name: 'Bob Martin', numbers: ['0472 22 22 22', '+32472222222'] },
      { name: 'Pompiers', numbers: ['112'] },
    ]);
    expect(asked).toEqual([['+32472222222']]);
  });

  it('envoie un grand carnet par lots de 250', async () => {
    const entries = Array.from({ length: 600 }, (_, i) => ({
      name: `C${i}`, numbers: [`+3248${String(i).padStart(7, '0')}`],
    }));
    await syncPhonebook(entries);
    expect(asked.map(b => b.length)).toEqual([250, 250, 100]);
  });

  it('autorisation refusée : rien n\'est activé', async () => {
    contacts.__set({ granted: false });
    await expect(enableSync()).rejects.toBeInstanceOf(ContactsDenied);
    expect((await getContactBook()).sync).toBe(false);
  });

  it('au plus une fois par jour', async () => {
    await enableSync();
    await refreshSync();
    expect(asked).toHaveLength(1);

    const later = Date.now() + SYNC_EVERY_MS + 1000;
    const clock = jest.spyOn(Date, 'now').mockReturnValue(later);
    await refreshSync();
    clock.mockRestore();
    expect(asked).toHaveLength(2);
  });

  it('autorisation retirée dans les réglages : le carnet est oublié, pas les surnoms', async () => {
    await setNickname('id-bob', 'Bob du foot');
    await enableSync();
    contacts.__set({ granted: false });
    const book = await refreshSync();
    expect(book).toMatchObject({ sync: false, matches: [], nicknames: { 'id-bob': 'Bob du foot' } });
  });

  it('arrêtée par l\'utilisateur : idem', async () => {
    await enableSync();
    expect(await stopSync()).toMatchObject({ sync: false, matches: [], lastSyncAt: null });
  });
});
