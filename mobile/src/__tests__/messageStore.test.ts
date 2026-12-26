/**
 * Store local de clair (modèle Signal) — correctif des bugs #1 et #2.
 *
 * Les clés du Double Ratchet sont à usage unique : un message ne peut être
 * déchiffré qu'une fois. L'historique lisible ne peut donc venir QUE de ce
 * store. Ce que ces tests vérifient :
 *   • l'historique survit à un redémarrage de l'app
 *   • le fichier sur disque est chiffré (rien en clair)
 *   • les messages éphémères disparaissent aussi localement, même hors-ligne
 *   • la suppression de compte (RGPD) ne laisse rien
 */
import { createDevice, restartDevice, type Device } from './helpers/device';

const CONV  = 'conv-store-1';
const CONV2 = 'conv-store-2';

let device: Device;

beforeEach(() => { device = createDevice('phone'); });

const inHours  = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();
const agoHours = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();

describe('lecture / écriture', () => {
  it('rend le clair qui a été stocké', async () => {
    await device.messageStore.setPlaintext(CONV, 'm1', 'Bonjour 🔒');
    expect(await device.messageStore.getPlaintext(CONV, 'm1')).toBe('Bonjour 🔒');
  });

  it('renvoie null pour un message jamais vu', async () => {
    expect(await device.messageStore.getPlaintext(CONV, 'inconnu')).toBeNull();
  });

  it('isole les conversations entre elles', async () => {
    await device.messageStore.setPlaintext(CONV,  'm1', 'conv A');
    await device.messageStore.setPlaintext(CONV2, 'm1', 'conv B');
    expect(await device.messageStore.getPlaintext(CONV,  'm1')).toBe('conv A');
    expect(await device.messageStore.getPlaintext(CONV2, 'm1')).toBe('conv B');
  });

  it('la dernière écriture gagne sur un même identifiant', async () => {
    await device.messageStore.setPlaintext(CONV, 'm1', 'version 1');
    await device.messageStore.setPlaintext(CONV, 'm1', 'version 2');
    expect(await device.messageStore.getPlaintext(CONV, 'm1')).toBe('version 2');
  });

  it('supporte 200 messages dans une conversation', async () => {
    for (let i = 0; i < 200; i++) await device.messageStore.setPlaintext(CONV, `m${i}`, `msg ${i}`);
    expect(await device.messageStore.getPlaintext(CONV, 'm0')).toBe('msg 0');
    expect(await device.messageStore.getPlaintext(CONV, 'm199')).toBe('msg 199');
  });

  /**
   * Cas critique : sur une installation neuve, la clé du store n'existe pas
   * encore. Chemin réel — à l'ouverture d'une conversation, la boucle
   * loadMissed() et le handler socket écrivent du clair en concurrence. Un
   * clair perdu ici est irrécupérable : la clé Double Ratchet du message a
   * déjà été consommée.
   */
  it('sur une installation neuve, deux conversations écrites en parallèle survivent', async () => {
    await Promise.all([
      device.messageStore.setPlaintext(CONV,  'm1', 'A'),
      device.messageStore.setPlaintext(CONV2, 'm1', 'B'),
    ]);
    const restarted = restartDevice(device);
    expect(await restarted.messageStore.getPlaintext(CONV,  'm1')).toBe('A');
    expect(await restarted.messageStore.getPlaintext(CONV2, 'm1')).toBe('B');
  });

  it('écritures concurrentes : aucune n\'est perdue', async () => {
    await Promise.all(
      Array.from({ length: 20 }, (_, i) => device.messageStore.setPlaintext(CONV, `m${i}`, `msg ${i}`)),
    );
    const restarted = restartDevice(device);
    for (let i = 0; i < 20; i++) {
      expect(await restarted.messageStore.getPlaintext(CONV, `m${i}`)).toBe(`msg ${i}`);
    }
  });
});

describe('persistance (raison d\'être du store — bug #1)', () => {
  it('l\'historique survit à un redémarrage de l\'app', async () => {
    await device.messageStore.setPlaintext(CONV, 'm1', 'toujours là');
    const restarted = restartDevice(device);
    expect(await restarted.messageStore.getPlaintext(CONV, 'm1')).toBe('toujours là');
  });

  it('le fichier sur disque est chiffré — aucun clair lisible', async () => {
    await device.messageStore.setPlaintext(CONV, 'm1', 'IBAN BE68 5390 0754 7034');
    const path = device.fs.__files().find(f => f.includes('msgstore'))!;
    const raw  = device.fs.__raw(path)!;
    expect(raw).not.toContain('IBAN');
    expect(raw).not.toContain('BE68');
    expect(Object.keys(JSON.parse(raw)).sort()).toEqual(['data', 'iv']);
  });

  it('la clé de chiffrement du store reste dans le trousseau', async () => {
    await device.messageStore.setPlaintext(CONV, 'm1', 'x');
    expect(await device.store.getItemAsync('msgstore_key')).toBeTruthy();
  });

  it('un fichier corrompu ne bloque pas la conversation (repart à vide)', async () => {
    await device.messageStore.setPlaintext(CONV, 'm1', 'perdu');
    const path = device.fs.__files().find(f => f.includes('msgstore'))!;
    device.fs.__corrupt(path, '{"iv":"AAAA","data":"n%importe quoi"}');

    const restarted = restartDevice(device);
    expect(await restarted.messageStore.getPlaintext(CONV, 'm1')).toBeNull();
    await restarted.messageStore.setPlaintext(CONV, 'm2', 'ça repart');
    expect(await restarted.messageStore.getPlaintext(CONV, 'm2')).toBe('ça repart');
  });

  it('sans la clé du trousseau, le fichier est indéchiffrable', async () => {
    await device.messageStore.setPlaintext(CONV, 'm1', 'confidentiel');
    const disk = device.fs.__export();

    const thief = createDevice('thief');   // a le disque, pas le trousseau
    thief.fs.__import(disk);
    expect(await thief.messageStore.getPlaintext(CONV, 'm1')).toBeNull();
  });
});

describe('messages éphémères', () => {
  it('un message non expiré reste lisible', async () => {
    await device.messageStore.setPlaintext(CONV, 'm1', 'encore valide', inHours(1));
    expect(await device.messageStore.getPlaintext(CONV, 'm1')).toBe('encore valide');
  });

  it('un message expiré n\'est plus rendu', async () => {
    await device.messageStore.setPlaintext(CONV, 'm1', 'périmé', agoHours(1));
    expect(await device.messageStore.getPlaintext(CONV, 'm1')).toBeNull();
  });

  it('un message expiré est purgé du disque au chargement (même hors-ligne)', async () => {
    await device.messageStore.setPlaintext(CONV, 'm1', 'périmé', agoHours(1));
    await device.messageStore.setPlaintext(CONV, 'm2', 'gardé');

    const restarted = restartDevice(device);
    expect(await restarted.messageStore.getPlaintext(CONV, 'm1')).toBeNull();
    expect(await restarted.messageStore.getPlaintext(CONV, 'm2')).toBe('gardé');

    // …et il a bien disparu du fichier, pas seulement de la lecture
    const rebooted = restartDevice(restarted);
    expect(await rebooted.messageStore.getPlaintext(CONV, 'm1')).toBeNull();
  });

  it('un message sans expiration n\'est jamais purgé', async () => {
    await device.messageStore.setPlaintext(CONV, 'm1', 'permanent', null);
    expect(await restartDevice(device).messageStore.getPlaintext(CONV, 'm1')).toBe('permanent');
  });
});

/**
 * L'historique doit rester lisible sans le serveur : hors ligne, et après que le
 * contact a supprimé son compte (le serveur efface alors tout son côté).
 */
describe('historique autonome (sans le serveur)', () => {
  const at = (min: number) => new Date(Date.UTC(2026, 11, 23, 20, min)).toISOString();

  it('rend expéditeur, date et texte, du plus ancien au plus récent, après redémarrage', async () => {
    await device.messageStore.setPlaintext(CONV, 'm2', 'réponse', null, { senderId: 'bob',   sentAt: at(2) });
    await device.messageStore.setPlaintext(CONV, 'm1', 'bonjour', null, { senderId: 'alice', sentAt: at(1) });

    expect(await restartDevice(device).messageStore.getHistory(CONV)).toEqual([
      { id: 'm1', sender_id: 'alice', sent_at: at(1), plaintext: 'bonjour', expires_at: null },
      { id: 'm2', sender_id: 'bob',   sent_at: at(2), plaintext: 'réponse', expires_at: null },
    ]);
  });

  it('complète les messages d\'une ancienne version, sans toucher au texte', async () => {
    await device.messageStore.setPlaintext(CONV, 'm1', 'ancien');
    expect(await device.messageStore.getHistory(CONV)).toEqual([]);

    await device.messageStore.rememberMeta(CONV, [
      { id: 'm1',      sender_id: 'bob', sent_at: at(1) },
      { id: 'inconnu', sender_id: 'bob', sent_at: at(2) },   // jamais déchiffré ici
    ]);

    const history = await restartDevice(device).messageStore.getHistory(CONV);
    expect(history.map(m => [m.id, m.sender_id, m.plaintext])).toEqual([['m1', 'bob', 'ancien']]);
  });

  it('ne rend pas un éphémère expiré', async () => {
    const meta = { senderId: 'bob', sentAt: at(1) };
    await device.messageStore.setPlaintext(CONV, 'm1', 'périmé', agoHours(1), meta);
    await device.messageStore.setPlaintext(CONV, 'm2', 'valide', inHours(1),  meta);
    expect((await device.messageStore.getHistory(CONV)).map(m => m.id)).toEqual(['m2']);
  });

  it('ne rend pas un message accessoire d\'une version plus récente, mais le garde', async () => {
    const reaction = '\u0001rope1:{"kind":"reaction","quiet":true,"to":"m1","emoji":"👍"}';
    await device.messageStore.setPlaintext(CONV, 'm1', 'bonjour', null, { senderId: 'bob', sentAt: at(1) });
    await device.messageStore.setPlaintext(CONV, 'm2', reaction,  null, { senderId: 'bob', sentAt: at(2) });
    const reopened = restartDevice(device);
    expect((await reopened.messageStore.getHistory(CONV)).map(m => m.id)).toEqual(['m1']);
    expect(await reopened.messageStore.getPlaintext(CONV, 'm2')).toBe(reaction);
  });

  it('est vide après suppression de la conversation', async () => {
    await device.messageStore.setPlaintext(CONV, 'm1', 'x', null, { senderId: 'bob', sentAt: at(1) });
    await device.messageStore.deleteConversationStore(CONV);
    expect(await device.messageStore.getHistory(CONV)).toEqual([]);
    expect(await restartDevice(device).messageStore.getHistory(CONV)).toEqual([]);
  });
});

describe('effacement (RGPD)', () => {
  it('deleteConversationStore n\'efface qu\'une conversation', async () => {
    await device.messageStore.setPlaintext(CONV,  'm1', 'A');
    await device.messageStore.setPlaintext(CONV2, 'm1', 'B');
    await device.messageStore.deleteConversationStore(CONV);

    expect(await device.messageStore.getPlaintext(CONV,  'm1')).toBeNull();
    expect(await device.messageStore.getPlaintext(CONV2, 'm1')).toBe('B');
  });

  it('wipeMessageStore efface tout, fichiers et clé comprises', async () => {
    await device.messageStore.setPlaintext(CONV,  'm1', 'A');
    await device.messageStore.setPlaintext(CONV2, 'm1', 'B');
    await device.messageStore.wipeMessageStore();

    expect(device.fs.__files().filter(f => f.includes('msgstore'))).toEqual([]);
    expect(await device.store.getItemAsync('msgstore_key')).toBeNull();
    expect(await restartDevice(device).messageStore.getPlaintext(CONV, 'm1')).toBeNull();
  });

  it('après effacement, le store repart sur une nouvelle clé et reste lisible', async () => {
    await device.messageStore.setPlaintext(CONV, 'm1', 'A');
    const avant = await device.store.getItemAsync('msgstore_key');
    await device.messageStore.wipeMessageStore();

    await device.messageStore.setPlaintext(CONV, 'm2', 'après effacement');
    expect(await device.store.getItemAsync('msgstore_key')).not.toBe(avant);
    expect(await restartDevice(device).messageStore.getPlaintext(CONV, 'm2')).toBe('après effacement');
  });
});
