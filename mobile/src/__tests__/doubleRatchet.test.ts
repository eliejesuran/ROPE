/**
 * Double Ratchet — une clé par message, jetée après usage.
 *
 * Ce que ces tests protègent :
 *   • forward secrecy    — un message ne se déchiffre qu'UNE fois
 *   • post-compromise    — la racine change à chaque aller-retour
 *   • hors-ordre         — un message en retard reste lisible (cache borné)
 *   • concurrence        — deux déchiffrements simultanés ne corrompent pas
 *                          l'état (régression bug #4)
 *   • persistance        — l'état dépasse la limite de 2048 o de SecureStore
 *                          et vit donc dans un fichier chiffré (bug #10)
 */
import { createDevice, FakeKeyServer, establishSession, send, receive, type Device } from './helpers/device';

const CONV  = 'conv-dr-test';
const ALICE = 'user-alice';
const BOB   = 'user-bob';

let alice: Device;
let bob: Device;
let server: FakeKeyServer;

/** Session établie : Alice initiatrice (peut envoyer), Bob répondeur (doit d'abord recevoir). */
async function openSession() {
  alice  = createDevice('alice');
  bob    = createDevice('bob');
  server = new FakeKeyServer();
  server.registerConversation(CONV, [ALICE, BOB]);
  await server.uploadBundle(alice, ALICE, 5);
  await server.uploadBundle(bob,   BOB,   5);
  await establishSession(alice, ALICE, BOB, CONV, server);
  await establishSession(bob,   BOB, ALICE, CONV, server);
}

beforeEach(openSession);

describe('échange nominal', () => {
  it('Alice envoie, Bob déchiffre', async () => {
    const wire = await send(alice, CONV, 'Salut Bob 🔒');
    expect(await receive(bob, CONV, wire)).toBe('Salut Bob 🔒');
  });

  it('le serveur ne voit que du chiffré', async () => {
    const wire = await send(alice, CONV, 'numéro de compte BE68 5390');
    expect(wire.ciphertext).not.toContain('BE68');
    expect(Buffer.from(wire.ciphertext, 'base64').toString('utf8')).not.toContain('BE68');
    expect(wire.ratchetHeader).not.toContain('BE68');
  });

  it('l\'en-tête ne transporte que dh / n / pn', async () => {
    const wire = await send(alice, CONV, 'x');
    expect(Object.keys(JSON.parse(wire.ratchetHeader)).sort()).toEqual(['dh', 'n', 'pn']);
  });

  it('le répondeur ne peut pas envoyer avant d\'avoir reçu (spec Signal)', async () => {
    expect(await bob.crypto.drCanSend(CONV)).toBe(false);
    await expect(bob.crypto.drEncrypt(CONV, 'trop tôt')).rejects.toThrow(/no sending chain/);
  });

  it('après réception, le répondeur peut répondre', async () => {
    await receive(bob, CONV, await send(alice, CONV, 'premier'));
    expect(await bob.crypto.drCanSend(CONV)).toBe(true);

    const reply = await send(bob, CONV, 'bien reçu');
    expect(await receive(alice, CONV, reply)).toBe('bien reçu');
  });

  it('plusieurs messages d\'affilée avancent la chaîne', async () => {
    const wires = [];
    for (let i = 0; i < 5; i++) wires.push(await send(alice, CONV, `msg ${i}`));
    expect(wires.map(w => JSON.parse(w.ratchetHeader).n)).toEqual([0, 1, 2, 3, 4]);
    for (let i = 0; i < 5; i++) expect(await receive(bob, CONV, wires[i])).toBe(`msg ${i}`);
  });

  it('conversation croisée de 20 messages', async () => {
    await receive(bob, CONV, await send(alice, CONV, 'go'));
    for (let i = 0; i < 20; i++) {
      const [from, to] = i % 2 === 0 ? [bob, alice] : [alice, bob];
      expect(await receive(to, CONV, await send(from, CONV, `tour ${i}`))).toBe(`tour ${i}`);
    }
  });

  it('deux messages identiques donnent deux chiffrés différents', async () => {
    const a = await send(alice, CONV, 'même texte');
    const b = await send(alice, CONV, 'même texte');
    expect(a.ciphertext).not.toBe(b.ciphertext);
  });

  it('gère le texte vide et les très longs messages', async () => {
    expect(await receive(bob, CONV, await send(alice, CONV, ''))).toBe('');
    const long = 'é'.repeat(5000);
    expect(await receive(bob, CONV, await send(alice, CONV, long))).toBe(long);
  });
});

describe('forward secrecy', () => {
  it('un message ne se déchiffre qu\'une seule fois', async () => {
    const wire = await send(alice, CONV, 'éphémère par construction');
    expect(await receive(bob, CONV, wire)).toBe('éphémère par construction');
    await expect(receive(bob, CONV, wire)).rejects.toThrow();
  });

  it('l\'expéditeur ne peut pas déchiffrer son propre message', async () => {
    const wire = await send(alice, CONV, 'mon message');
    await expect(receive(alice, CONV, wire)).rejects.toThrow();
  });

  it('la clé de chaîne d\'envoi change à chaque message', async () => {
    const readCKs = async (d: Device) => (await d.secureFiles.getJSON<any>(`dr_${CONV}`)).CKs;
    const before = await readCKs(alice);
    await send(alice, CONV, 'x');
    expect(await readCKs(alice)).not.toBe(before);
  });
});

describe('post-compromise security (ratchet DH)', () => {
  it('la clé racine change quand le contact répond', async () => {
    const rootOf = async (d: Device) => (await d.secureFiles.getJSON<any>(`dr_${CONV}`)).RK;
    await receive(bob, CONV, await send(alice, CONV, 'premier'));

    const rkBefore = await rootOf(alice);
    await receive(alice, CONV, await send(bob, CONV, 'réponse'));
    expect(await rootOf(alice)).not.toBe(rkBefore);
  });

  it('chaque camp change de clé de ratchet à son tour de parole', async () => {
    const dhOf = (w: { ratchetHeader: string }) => JSON.parse(w.ratchetHeader).dh;

    const a1 = await send(alice, CONV, 'a1');
    await receive(bob, CONV, a1);
    const b1 = await send(bob, CONV, 'b1');
    await receive(alice, CONV, b1);
    const a2 = await send(alice, CONV, 'a2');

    expect(dhOf(b1)).not.toBe(dhOf(a1));   // Bob a généré sa propre clé
    expect(dhOf(a2)).not.toBe(dhOf(a1));   // Alice en a généré une nouvelle
  });

  it('pn indique la longueur de la chaîne précédente', async () => {
    for (const t of ['a', 'b', 'c']) await receive(bob, CONV, await send(alice, CONV, t));
    const reply = await send(bob, CONV, 'réponse');
    await receive(alice, CONV, reply);
    const next = await send(alice, CONV, 'suite');
    expect(JSON.parse(next.ratchetHeader).pn).toBe(3);
    expect(JSON.parse(next.ratchetHeader).n).toBe(0);
  });
});

describe('livraison hors-ordre', () => {
  it('un message en retard reste déchiffrable', async () => {
    const m1 = await send(alice, CONV, 'un');
    const m2 = await send(alice, CONV, 'deux');
    const m3 = await send(alice, CONV, 'trois');

    expect(await receive(bob, CONV, m3)).toBe('trois');   // arrive en premier
    expect(await receive(bob, CONV, m1)).toBe('un');      // rattrapage via le cache
    expect(await receive(bob, CONV, m2)).toBe('deux');
  });

  it('un message d\'une chaîne précédente survit à un ratchet DH', async () => {
    const m1 = await send(alice, CONV, 'ancien');
    const m2 = await send(alice, CONV, 'récent');

    await receive(bob, CONV, m2);                          // saute m1
    await receive(alice, CONV, await send(bob, CONV, 'réponse'));
    await receive(bob, CONV, await send(alice, CONV, 'nouvelle chaîne'));

    expect(await receive(bob, CONV, m1)).toBe('ancien');   // toujours lisible
  });

  it('accepte jusqu\'à 50 messages sautés', async () => {
    const wires = [];
    for (let i = 0; i < 51; i++) wires.push(await send(alice, CONV, `m${i}`));
    expect(await receive(bob, CONV, wires[50])).toBe('m50');
    expect(await receive(bob, CONV, wires[0])).toBe('m0');
  });

  it('refuse au-delà de 50 (borne anti-DoS mémoire)', async () => {
    const wires = [];
    for (let i = 0; i < 60; i++) wires.push(await send(alice, CONV, `m${i}`));
    await expect(receive(bob, CONV, wires[59])).rejects.toThrow(/too many skipped/);
  });

  it('une clé sautée est retirée du cache après usage', async () => {
    const m1 = await send(alice, CONV, 'un');
    const m2 = await send(alice, CONV, 'deux');
    await receive(bob, CONV, m2);

    const skipped = async () => Object.keys((await bob.secureFiles.getJSON<any>(`dr_${CONV}`)).MK_skipped);
    expect(await skipped()).toHaveLength(1);
    await receive(bob, CONV, m1);
    expect(await skipped()).toHaveLength(0);
  });
});

describe('intégrité et messages hostiles', () => {
  it('un chiffré altéré est rejeté', async () => {
    const wire = await send(alice, CONV, 'intact');
    const bytes = Buffer.from(wire.ciphertext, 'base64');
    bytes[0] ^= 0xff;
    await expect(receive(bob, CONV, { ...wire, ciphertext: bytes.toString('base64') })).rejects.toThrow();
  });

  it('un échec de déchiffrement ne corrompt pas l\'état du ratchet', async () => {
    const m1 = await send(alice, CONV, 'premier');
    const m2 = await send(alice, CONV, 'second');

    const bytes = Buffer.from(m1.ciphertext, 'base64');
    bytes[0] ^= 0xff;
    await expect(receive(bob, CONV, { ...m1, ciphertext: bytes.toString('base64') })).rejects.toThrow();

    // L'état persisté n'a pas bougé : les vrais messages passent toujours
    expect(await receive(bob, CONV, m1)).toBe('premier');
    expect(await receive(bob, CONV, m2)).toBe('second');
  });

  it('un en-tête avec une fausse clé de ratchet est rejeté', async () => {
    const wire = await send(alice, CONV, 'texte');
    const { x25519 } = require('@noble/curves/ed25519');
    const fakePriv = new Uint8Array(require('crypto').randomBytes(32));
    const fakeDh = Buffer.from(x25519.getPublicKey(fakePriv)).toString('base64');
    const header = { ...JSON.parse(wire.ratchetHeader), dh: fakeDh };
    await expect(receive(bob, CONV, { ...wire, ratchetHeader: JSON.stringify(header) })).rejects.toThrow();
  });

  it('sans état de ratchet, le déchiffrement échoue explicitement', async () => {
    const wire = await send(alice, CONV, 'texte');
    const stranger = createDevice('stranger');
    await expect(receive(stranger, CONV, wire)).rejects.toThrow(/no ratchet state/);
  });
});

describe('concurrence (régression bug #4)', () => {
  it('deux déchiffrements simultanés sont sérialisés par le mutex', async () => {
    const m1 = await send(alice, CONV, 'un');
    const m2 = await send(alice, CONV, 'deux');
    const [r1, r2] = await Promise.all([receive(bob, CONV, m1), receive(bob, CONV, m2)]);
    expect([r1, r2]).toEqual(['un', 'deux']);
  });

  it('dix chiffrements simultanés produisent dix numéros distincts', async () => {
    const wires = await Promise.all(
      Array.from({ length: 10 }, (_, i) => send(alice, CONV, `parallèle ${i}`)),
    );
    const ns = wires.map(w => JSON.parse(w.ratchetHeader).n).sort((a, b) => a - b);
    expect(ns).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);

    for (const w of wires) {
      const i = wires.indexOf(w);
      expect(await receive(bob, CONV, w)).toBe(`parallèle ${i}`);
    }
  });

  it('envoi et réception concurrents sur la même conversation', async () => {
    await receive(bob, CONV, await send(alice, CONV, 'amorce'));
    const incoming = await send(bob, CONV, 'entrant');
    const [sent, got] = await Promise.all([
      send(alice, CONV, 'sortant'),
      receive(alice, CONV, incoming),
    ]);
    expect(got).toBe('entrant');
    expect(await receive(bob, CONV, sent)).toBe('sortant');
  });
});

describe('persistance de l\'état (régression bug #10)', () => {
  it('l\'état vit dans un fichier chiffré, pas dans SecureStore', async () => {
    await send(alice, CONV, 'x');
    expect(alice.store.__keys()).not.toContain(`dr_${CONV}`);
    expect(alice.fs.__files().some(f => f.includes(`securefiles/dr_${CONV}`))).toBe(true);
  });

  it('le fichier ne contient aucun matériel de clé en clair', async () => {
    await send(alice, CONV, 'x');
    const path = alice.fs.__files().find(f => f.includes(`dr_${CONV}`))!;
    const raw  = alice.fs.__raw(path)!;
    expect(raw).not.toContain('CKs');
    expect(raw).not.toContain('DHs_priv');
    expect(Object.keys(JSON.parse(raw)).sort()).toEqual(['data', 'iv']);
  });

  it('l\'état avec 50 clés en cache dépasse la limite de 2048 octets de SecureStore', async () => {
    const wires = [];
    for (let i = 0; i < 51; i++) wires.push(await send(alice, CONV, `m${i}`));
    await receive(bob, CONV, wires[50]);

    const state = await bob.secureFiles.getJSON<any>(`dr_${CONV}`);
    expect(Object.keys(state.MK_skipped)).toHaveLength(50);
    expect(Buffer.byteLength(JSON.stringify(state), 'utf8')).toBeGreaterThan(2048);
    // …et aucune écriture SecureStore n'a dépassé la limite
    expect(bob.store.__oversizeWrites()).toEqual([]);
  });

  it('migre un état legacy stocké dans SecureStore', async () => {
    const legacy = createDevice('legacy');
    const state = {
      RK: 'AA'.repeat(16), CKs: 'BB'.repeat(16), CKr: null,
      DHs_priv: 'CC'.repeat(16), DHs_pub: 'DD'.repeat(16), DHr: null,
      Ns: 3, Nr: 0, PN: 0, MK_skipped: {},
    };
    await legacy.store.setItemAsync(`dr_${CONV}`, JSON.stringify(state));

    expect(await legacy.crypto.hasDRState(CONV)).toBe(true);
    expect(await legacy.store.getItemAsync(`dr_${CONV}`)).toBeNull();   // déplacé
    expect((await legacy.secureFiles.getJSON<any>(`dr_${CONV}`)).Ns).toBe(3);
  });
});

describe('taille de l\'état', () => {
  it('les clés sautées restent bornées, et la conversation continue', async () => {
    // Le contact saute 49 messages à chaque changement de clé
    for (let round = 0; round < 14; round++) {
      let last;
      for (let i = 0; i < 50; i++) last = await send(alice, CONV, `${round}-${i}`);
      expect(await receive(bob, CONV, last!)).toBe(`${round}-49`);
      await receive(alice, CONV, await send(bob, CONV, 'ok'));
    }
    const state = await bob.secureFiles.getJSON<any>(`dr_${CONV}`);
    expect(Object.keys(state.MK_skipped)).toHaveLength(500);

    const recent = await send(alice, CONV, 'sauté');
    await receive(bob, CONV, await send(alice, CONV, 'suivant'));
    expect(await receive(bob, CONV, recent)).toBe('sauté');
  });
});
