/**
 * X3DH — accord de clés initial entre deux appareils.
 *
 * Invariant central : Alice et Bob doivent dériver EXACTEMENT le même secret
 * partagé (SK) sans jamais l'échanger. Toute divergence silencieuse casse la
 * conversation sans message d'erreur clair — c'est le mode de panne le plus
 * coûteux du protocole, d'où l'insistance sur les cas d'échec explicites.
 */
import { createDevice, FakeKeyServer, establishSession, type Device } from './helpers/device';

const CONV = 'conv-0000-1111-2222';
const ALICE = 'user-alice';
const BOB   = 'user-bob';

let alice: Device;
let bob: Device;
let server: FakeKeyServer;

beforeEach(async () => {
  alice  = createDevice('alice');
  bob    = createDevice('bob');
  server = new FakeKeyServer();
  server.registerConversation(CONV, [ALICE, BOB]);
  await server.uploadBundle(alice, ALICE, 5);
  await server.uploadBundle(bob,   BOB,   5);
});

async function sk(device: Device, convId = CONV): Promise<string | null> {
  return device.crypto.getConversationKey(convId);
}

describe('accord de clés', () => {
  it('Alice et Bob dérivent le même secret partagé', async () => {
    expect(await establishSession(alice, ALICE, BOB, CONV, server)).toBe('initiator');
    expect(await establishSession(bob,   BOB, ALICE, CONV, server)).toBe('responder');

    const skA = await sk(alice);
    const skB = await sk(bob);
    expect(skA).toBeTruthy();
    expect(skA).toBe(skB);
  });

  it('le SK fait 32 octets (AES-256)', async () => {
    await establishSession(alice, ALICE, BOB, CONV, server);
    expect(Buffer.from((await sk(alice))!, 'base64').length).toBe(32);
  });

  it('deux conversations distinctes dérivent des SK différents', async () => {
    const CONV2 = 'conv-9999-8888-7777';
    server.registerConversation(CONV2, [ALICE, BOB]);
    await establishSession(alice, ALICE, BOB, CONV,  server);
    await establishSession(alice, ALICE, BOB, CONV2, server);
    expect(await sk(alice, CONV)).not.toBe(await sk(alice, CONV2));
  });

  it('fonctionne aussi quand le stock d\'OPKs du contact est épuisé', async () => {
    for (let i = 0; i < 5; i++) server.getBundle(BOB);   // vide le stock
    expect(server.opkCount(BOB)).toBe(0);

    await establishSession(alice, ALICE, BOB, CONV, server);
    await establishSession(bob,   BOB, ALICE, CONV, server);
    expect(await sk(alice)).toBe(await sk(bob));
  });

  it('consomme exactement une OPK côté serveur et côté appareil', async () => {
    expect(server.opkCount(BOB)).toBe(5);
    await establishSession(alice, ALICE, BOB, CONV, server);
    expect(server.opkCount(BOB)).toBe(4);

    const before = bob.store.__keys().filter(k => k.startsWith('opk_priv_'));
    await establishSession(bob, BOB, ALICE, CONV, server);
    const after = bob.store.__keys().filter(k => k.startsWith('opk_priv_'));
    expect(before.length - after.length).toBe(1);
  });
});

describe('épinglage d\'identité (protocole de reset)', () => {
  it('les deux côtés épinglent l\'IK du contact', async () => {
    await establishSession(alice, ALICE, BOB, CONV, server);
    await establishSession(bob,   BOB, ALICE, CONV, server);

    expect(await alice.crypto.getKnownPeerIk(CONV)).toBe(server.getIdentity(BOB).ikPub);
    expect(await bob.crypto.getKnownPeerIk(CONV)).toBe(server.getIdentity(ALICE).ikPub);
  });

  it('l\'IK épinglée est bien la clé publique du contact, pas la sienne', async () => {
    await establishSession(alice, ALICE, BOB, CONV, server);
    const mine = (await alice.crypto.getOrCreateDeviceKeypair()).publicKey;
    expect(await alice.crypto.getKnownPeerIk(CONV)).not.toBe(mine);
  });
});

describe('défenses contre le MITM', () => {
  it('rejette un SPK dont la signature ne correspond pas', async () => {
    const bundle = server.getBundle(BOB);
    const tampered = { ...bundle, spkPub: Buffer.from(require('crypto').randomBytes(32)).toString('base64') };
    await expect(alice.crypto.x3dhInitiator(CONV, tampered))
      .rejects.toThrow(/Invalid SPK signature/);
  });

  it('rejette une signature altérée', async () => {
    const bundle = server.getBundle(BOB);
    const sig = Buffer.from(bundle.spkSig, 'base64');
    sig[0] ^= 0xff;
    await expect(alice.crypto.x3dhInitiator(CONV, { ...bundle, spkSig: sig.toString('base64') }))
      .rejects.toThrow(/Invalid SPK signature/);
  });

  it('rejette un SPK signé par une autre identité (substitution de clé)', async () => {
    const bobBundle   = server.getBundle(BOB);
    const aliceBundle = server.getBundle(ALICE);
    await expect(alice.crypto.x3dhInitiator(CONV, { ...bobBundle, ikSigningPub: aliceBundle.ikSigningPub }))
      .rejects.toThrow(/Invalid SPK signature/);
  });

  it('aucune session n\'est enregistrée quand la vérification échoue', async () => {
    const bundle = server.getBundle(BOB);
    const sig = Buffer.from(bundle.spkSig, 'base64');
    sig[0] ^= 0xff;
    await expect(alice.crypto.x3dhInitiator(CONV, { ...bundle, spkSig: sig.toString('base64') })).rejects.toThrow();
    expect(await sk(alice)).toBeNull();
    expect(await alice.crypto.hasDRState(CONV)).toBe(false);
  });
});

describe('échecs explicites plutôt que SK divergent (régression bug #9)', () => {
  it('une OPK privée manquante fait échouer bruyamment le répondeur', async () => {
    await establishSession(alice, ALICE, BOB, CONV, server);
    const init = server.getInit(CONV, BOB);
    expect(init.opkId).not.toBeNull();

    // L'appareil a perdu la clé privée (réinstallation partielle, purge…)
    await bob.store.deleteItemAsync(`opk_priv_${init.opkId}`);

    await expect(bob.crypto.x3dhResponder(CONV, init))
      .rejects.toThrow(/OPK .* private key missing/);
    expect(await sk(bob)).toBeNull();
  });
});

describe('rotation du SPK (régression bug #6)', () => {
  it('un init posté contre l\'ancien SPK reste résoluble après rotation', async () => {
    await establishSession(alice, ALICE, BOB, CONV, server);   // init contre spkId 1
    const init = server.getInit(CONV, BOB);
    expect(init.spkId).toBe(1);

    await server.uploadRotatedSpk(bob, BOB);                   // Bob passe à spkId 2
    expect(server.getBundle(BOB).spkId).toBe(2);

    await bob.crypto.x3dhResponder(CONV, init);
    expect(await sk(bob)).toBe(await sk(alice));
  });

  it('survit à deux rotations (fenêtre de conservation ~3 semaines)', async () => {
    await establishSession(alice, ALICE, BOB, CONV, server);
    const init = server.getInit(CONV, BOB);

    await server.uploadRotatedSpk(bob, BOB);   // spkId 2
    await server.uploadRotatedSpk(bob, BOB);   // spkId 3

    await bob.crypto.x3dhResponder(CONV, init);
    expect(await sk(bob)).toBe(await sk(alice));
  });

  it('au-delà de la fenêtre, échoue explicitement au lieu de dériver un mauvais SK', async () => {
    await establishSession(alice, ALICE, BOB, CONV, server);
    const init = server.getInit(CONV, BOB);

    await server.uploadRotatedSpk(bob, BOB);   // 2
    await server.uploadRotatedSpk(bob, BOB);   // 3
    await server.uploadRotatedSpk(bob, BOB);   // 4 → purge de spk_priv_1

    await expect(bob.crypto.x3dhResponder(CONV, init))
      .rejects.toThrow(/SPK 1 no longer available/);
  });

  it('un init sans spkId (legacy) retombe sur le SPK courant', async () => {
    await establishSession(alice, ALICE, BOB, CONV, server);
    const init = server.getInit(CONV, BOB);
    await bob.crypto.x3dhResponder(CONV, { ...init, spkId: null });
    expect(await sk(bob)).toBe(await sk(alice));
  });

  it('rotateSignedPreKey incrémente spkId et conserve la version sortante', async () => {
    const before = await bob.crypto.getOrCreateSignedPreKey();
    const after  = await bob.crypto.rotateSignedPreKey();
    expect(after.spkId).toBe(before.spkId + 1);
    expect(after.spkPub).not.toBe(before.spkPub);
    expect(await bob.store.getItemAsync(`spk_priv_${before.spkId}`)).toBeTruthy();
    expect(await bob.store.getItemAsync(`spk_pub_${before.spkId}`)).toBe(before.spkPub);
  });

  it('le SPK tourné reste signé par la même identité', async () => {
    const { ed25519 } = require('@noble/curves/ed25519');
    const rotated = await bob.crypto.rotateSignedPreKey();
    expect(ed25519.verify(
      Buffer.from(rotated.spkSig, 'base64'),
      Buffer.from(rotated.spkPub, 'base64'),
      Buffer.from(rotated.ikSigningPub, 'base64'),
    )).toBe(true);
  });
});

describe('génération des clés d\'appareil', () => {
  it('getOrCreateDeviceKeypair est idempotent', async () => {
    const a = await alice.crypto.getOrCreateDeviceKeypair();
    const b = await alice.crypto.getOrCreateDeviceKeypair();
    expect(a.publicKey).toBe(b.publicKey);
  });

  it('deux appareils ont des identités différentes', async () => {
    const a = await alice.crypto.getOrCreateDeviceKeypair();
    const b = await bob.crypto.getOrCreateDeviceKeypair();
    expect(a.publicKey).not.toBe(b.publicKey);
  });

  it('la clé privée X25519 est clampée selon la RFC 7748', async () => {
    const priv = Buffer.from((await alice.store.getItemAsync('ik_priv'))!, 'base64');
    expect(priv.length).toBe(32);
    expect(priv[0] & 0b0000_0111).toBe(0);      // 3 bits de poids faible à zéro
    expect(priv[31] & 0b1000_0000).toBe(0);     // bit de poids fort à zéro
    expect(priv[31] & 0b0100_0000).toBe(0b0100_0000); // bit 254 à un
  });

  it('generateOneTimePreKeys produit des identifiants uniques et croissants', async () => {
    const first  = await alice.crypto.generateOneTimePreKeys(3);
    const second = await alice.crypto.generateOneTimePreKeys(3);
    const ids = [...first, ...second].map(k => k.id);
    expect(new Set(ids).size).toBe(6);
    expect(ids).toEqual([...ids].sort((x, y) => x - y));
  });

  it('les OPKs publiques sont toutes distinctes', async () => {
    const keys = await alice.crypto.generateOneTimePreKeys(10);
    expect(new Set(keys.map(k => k.pub)).size).toBe(10);
  });
});
