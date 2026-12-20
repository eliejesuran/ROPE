/**
 * Store JSON chiffré — la couche qui remplace SecureStore pour les valeurs
 * dépassant sa limite de 2048 octets (correctif du bug #10).
 */
import { createDevice, restartDevice, type Device } from './helpers/device';

let device: Device;
beforeEach(() => { device = createDevice('phone'); });

describe('aller-retour', () => {
  it('rend l\'objet stocké', async () => {
    await device.secureFiles.setJSON('etat', { a: 1, b: 'deux', c: [3] });
    expect(await device.secureFiles.getJSON('etat')).toEqual({ a: 1, b: 'deux', c: [3] });
  });

  it('renvoie null pour une clé absente', async () => {
    expect(await device.secureFiles.getJSON('jamais-ecrit')).toBeNull();
  });

  it('survit à un redémarrage de l\'app', async () => {
    await device.secureFiles.setJSON('etat', { n: 42 });
    expect(await restartDevice(device).secureFiles.getJSON('etat')).toEqual({ n: 42 });
  });

  it('accepte une valeur bien au-delà des 2048 octets de SecureStore', async () => {
    const gros = { skipped: Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`k${i}`, 'x'.repeat(60)])) };
    expect(Buffer.byteLength(JSON.stringify(gros))).toBeGreaterThan(2048);

    await device.secureFiles.setJSON('gros', gros);
    expect(await device.secureFiles.getJSON('gros')).toEqual(gros);
    expect(device.store.__oversizeWrites()).toEqual([]);   // rien n'est passé par le trousseau
  });
});

describe('confidentialité au repos', () => {
  it('le fichier ne contient que { iv, data } chiffrés', async () => {
    await device.secureFiles.setJSON('etat', { secret: 'CLE-RACINE-123' });
    const path = device.fs.__files()[0];
    const raw  = device.fs.__raw(path)!;
    expect(raw).not.toContain('CLE-RACINE-123');
    expect(raw).not.toContain('secret');
    expect(Object.keys(JSON.parse(raw)).sort()).toEqual(['data', 'iv']);
  });

  it('la clé de chiffrement vit dans le trousseau, pas sur le disque', async () => {
    await device.secureFiles.setJSON('etat', { x: 1 });
    expect(await device.store.getItemAsync('securefiles_key')).toBeTruthy();
  });

  it('sans le trousseau, le disque volé ne donne rien', async () => {
    await device.secureFiles.setJSON('etat', { secret: 'x' });
    const thief = createDevice('thief');
    thief.fs.__import(device.fs.__export());
    expect(await thief.secureFiles.getJSON('etat')).toBeNull();
  });

  it('un fichier corrompu renvoie null au lieu de lever', async () => {
    await device.secureFiles.setJSON('etat', { x: 1 });
    device.fs.__corrupt(device.fs.__files()[0], 'pas du JSON');
    expect(await restartDevice(device).secureFiles.getJSON('etat')).toBeNull();
  });
});

describe('écriture concurrente', () => {
  it('sérialise les écritures sur une même clé (dernière écriture gagnante)', async () => {
    await Promise.all(Array.from({ length: 10 }, (_, i) => device.secureFiles.setJSON('etat', { n: i })));
    expect(await restartDevice(device).secureFiles.getJSON<{ n: number }>('etat')).toEqual({ n: 9 });
  });

  it('les clés différentes n\'interfèrent pas', async () => {
    await device.secureFiles.setJSON('amorce', { v: 0 });   // la clé de fichier existe déjà
    await Promise.all([
      device.secureFiles.setJSON('a', { v: 'A' }),
      device.secureFiles.setJSON('b', { v: 'B' }),
    ]);
    expect(await device.secureFiles.getJSON('a')).toEqual({ v: 'A' });
    expect(await device.secureFiles.getJSON('b')).toEqual({ v: 'B' });
  });

  /**
   * Cas critique : sur une installation neuve, la clé de chiffrement n'existe
   * pas encore. Deux écritures concurrentes doivent partager LA MÊME clé,
   * générée une seule fois — sinon la dernière écrite écrase l'autre dans le
   * trousseau, et le fichier chiffré avec la clé perdante (l'état du Double
   * Ratchet) devient définitivement illisible.
   */
  it('sur une installation neuve, deux écritures concurrentes partagent une seule clé', async () => {
    await Promise.all([
      device.secureFiles.setJSON('a', { v: 'A' }),
      device.secureFiles.setJSON('b', { v: 'B' }),
    ]);
    expect(await device.secureFiles.getJSON('a')).toEqual({ v: 'A' });
    expect(await device.secureFiles.getJSON('b')).toEqual({ v: 'B' });
  });

  it('dix écritures concurrentes sur dix clés, toutes relisibles', async () => {
    await Promise.all(
      Array.from({ length: 10 }, (_, i) => device.secureFiles.setJSON(`k${i}`, { i })),
    );
    for (let i = 0; i < 10; i++) {
      expect(await device.secureFiles.getJSON(`k${i}`)).toEqual({ i });
    }
  });
});

describe('effacement', () => {
  it('deleteJSON supprime une seule entrée', async () => {
    await device.secureFiles.setJSON('a', { v: 1 });
    await device.secureFiles.setJSON('b', { v: 2 });
    await device.secureFiles.deleteJSON('a');
    expect(await device.secureFiles.getJSON('a')).toBeNull();
    expect(await device.secureFiles.getJSON('b')).toEqual({ v: 2 });
  });

  it('deleteJSON sur une clé absente ne lève pas', async () => {
    await expect(device.secureFiles.deleteJSON('fantome')).resolves.toBeUndefined();
  });

  it('wipeSecureFiles efface les fichiers et la clé', async () => {
    await device.secureFiles.setJSON('a', { v: 1 });
    await device.secureFiles.wipeSecureFiles();
    expect(device.fs.__files()).toEqual([]);
    expect(await device.store.getItemAsync('securefiles_key')).toBeNull();
  });

  it('après effacement, une nouvelle clé est générée et le store reste lisible', async () => {
    await device.secureFiles.setJSON('a', { v: 1 });
    const avant = await device.store.getItemAsync('securefiles_key');
    await device.secureFiles.wipeSecureFiles();

    // La clé effacée ne doit pas rester mémoïsée : on chiffrerait sous une clé
    // absente du trousseau, illisible au prochain démarrage.
    await device.secureFiles.setJSON('b', { v: 2 });
    expect(await device.store.getItemAsync('securefiles_key')).not.toBe(avant);
    expect(await restartDevice(device).secureFiles.getJSON('b')).toEqual({ v: 2 });
  });
});
