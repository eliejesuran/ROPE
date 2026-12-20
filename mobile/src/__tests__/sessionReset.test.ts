/**
 * Protocole de reset de session (correctif du bug #8).
 *
 * Un ratchet ne se re-synchronise jamais tout seul : si le contact réinstalle
 * l'app, il repart d'une nouvelle identité et d'un nouveau ratchet. Le reset
 * repose sur l'épinglage d'identité (TOFU) : on compare l'IK annoncée par le
 * serveur à celle épinglée au moment du X3DH, et on démolit la session locale
 * en cas d'écart — SANS toucher à l'historique déjà déchiffré.
 */
import { createDevice, FakeKeyServer, establishSession, send, receive, type Device } from './helpers/device';

const CONV  = 'conv-reset';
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
  await establishSession(alice, ALICE, BOB, CONV, server);
  await establishSession(bob,   BOB, ALICE, CONV, server);
});

/** Reproduit le contrôle d'identité de ChatScreen.establishSession(). */
async function identityChanged(device: Device, peerId: string): Promise<boolean> {
  const pinned = await device.crypto.getKnownPeerIk(CONV);
  return pinned !== null && pinned !== server.getIdentity(peerId).ikPub;
}

describe('détection du changement d\'identité', () => {
  it('aucun écart tant que le contact ne réinstalle pas', async () => {
    expect(await identityChanged(alice, BOB)).toBe(false);
  });

  it('la réinstallation du contact est détectée', async () => {
    bob = createDevice('bob-reinstalled');          // trousseau vierge
    await server.uploadBundle(bob, BOB, 5);         // nouvelle IK publiée
    expect(await identityChanged(alice, BOB)).toBe(true);
  });

  it('le serveur invalide les inits en attente quand l\'IK change', async () => {
    expect(server.hasInit(CONV)).toBe(true);
    bob = createDevice('bob-reinstalled');
    await server.uploadBundle(bob, BOB, 5);
    expect(server.hasInit(CONV)).toBe(false);
  });
});

describe('reset d\'une conversation', () => {
  it('efface clé de conversation, état du ratchet et IK épinglée', async () => {
    await alice.crypto.wipeConversationCrypto(CONV);
    expect(await alice.crypto.getConversationKey(CONV)).toBeNull();
    expect(await alice.crypto.hasDRState(CONV)).toBe(false);
    expect(await alice.crypto.getKnownPeerIk(CONV)).toBeNull();
  });

  it('conserve l\'historique déjà déchiffré', async () => {
    await alice.messageStore.setPlaintext(CONV, 'm1', 'ancien message lisible');
    await alice.crypto.wipeConversationCrypto(CONV);
    expect(await alice.messageStore.getPlaintext(CONV, 'm1')).toBe('ancien message lisible');
  });

  it('n\'affecte pas les autres conversations', async () => {
    const CONV2 = 'conv-autre';
    server.registerConversation(CONV2, [ALICE, BOB]);
    await establishSession(alice, ALICE, BOB, CONV2, server);

    await alice.crypto.wipeConversationCrypto(CONV);
    expect(await alice.crypto.getConversationKey(CONV2)).toBeTruthy();
    expect(await alice.crypto.hasDRState(CONV2)).toBe(true);
  });
});

describe('après réinstallation du contact, la conversation repart', () => {
  it('un X3DH neuf rétablit l\'échange dans les deux sens', async () => {
    await receive(bob, CONV, await send(alice, CONV, 'avant réinstallation'));

    // Bob réinstalle : nouvelle identité, nouveau ratchet, init purgé
    bob = createDevice('bob-reinstalled');
    await server.uploadBundle(bob, BOB, 5);

    // Alice détecte, démolit sa session et rejoue le handshake
    expect(await identityChanged(alice, BOB)).toBe(true);
    await alice.crypto.wipeConversationCrypto(CONV);
    const roleA = await establishSession(alice, ALICE, BOB, CONV, server);
    const roleB = await establishSession(bob,   BOB, ALICE, CONV, server);
    expect([roleA, roleB]).toEqual(['initiator', 'responder']);

    const wire = await send(alice, CONV, 'après réinstallation');
    expect(await receive(bob, CONV, wire)).toBe('après réinstallation');
    expect(await receive(alice, CONV, await send(bob, CONV, 'retour'))).toBe('retour');
  });

  it('la nouvelle IK est ré-épinglée', async () => {
    bob = createDevice('bob-reinstalled');
    await server.uploadBundle(bob, BOB, 5);
    await alice.crypto.wipeConversationCrypto(CONV);
    await establishSession(alice, ALICE, BOB, CONV, server);
    expect(await alice.crypto.getKnownPeerIk(CONV)).toBe(server.getIdentity(BOB).ikPub);
  });

  it('l\'appareil réinstallé ne peut plus lire les anciens messages (forward secrecy)', async () => {
    const ancien = await send(alice, CONV, 'message d\'avant');
    const reinstalled = createDevice('bob-reinstalled');
    await server.uploadBundle(reinstalled, BOB, 5);
    await expect(receive(reinstalled, CONV, ancien)).rejects.toThrow();
  });
});

describe('effacement total (suppression de compte — RGPD)', () => {
  it('wipeAllCryptoState ne laisse aucun matériel cryptographique', async () => {
    await alice.messageStore.setPlaintext(CONV, 'm1', 'historique');   // crée msgstore_key
    await alice.crypto.wipeAllCryptoState();

    // Seule la clé du store local subsiste : elle relève de wipeMessageStore(),
    // que les appelants (suppression de compte, bascule de compte) invoquent
    // systématiquement juste après.
    expect(alice.store.__keys()).toEqual(['msgstore_key']);
    await alice.messageStore.wipeMessageStore();
    expect(alice.store.__keys()).toEqual([]);
  });

  it('efface identité, SPK, OPKs, clés de conversation et états de ratchet', async () => {
    expect(await alice.crypto.getConversationKey(CONV)).toBeTruthy();
    await alice.crypto.wipeAllCryptoState();

    expect(await alice.store.getItemAsync('ik_priv')).toBeNull();
    expect(await alice.store.getItemAsync('ik_signing_priv')).toBeNull();
    expect(await alice.store.getItemAsync('spk_priv')).toBeNull();
    expect(await alice.store.getItemAsync('opk_priv_1')).toBeNull();
    expect(await alice.crypto.getConversationKey(CONV)).toBeNull();
    expect(await alice.crypto.hasDRState(CONV)).toBe(false);
    expect(await alice.crypto.getRegisteredConversations()).toEqual([]);
  });

  it('efface aussi le marqueur de propriétaire (bascule de compte, bug #12)', async () => {
    await alice.store.setItemAsync('state_owner_phone', '+32471234567');
    await alice.crypto.wipeAllCryptoState();
    expect(await alice.store.getItemAsync('state_owner_phone')).toBeNull();
  });

  it('efface les fichiers chiffrés du disque', async () => {
    await alice.crypto.wipeAllCryptoState();
    expect(alice.fs.__files().filter(f => f.includes('securefiles'))).toEqual([]);
  });

  it('après effacement, une réinscription repart d\'une identité neuve', async () => {
    const avant = (await alice.crypto.getOrCreateDeviceKeypair()).publicKey;
    await alice.crypto.wipeAllCryptoState();
    const apres = (await alice.crypto.getOrCreateDeviceKeypair()).publicKey;
    expect(apres).not.toBe(avant);
  });

  it('efface les SPK versionnés conservés pour les rotations', async () => {
    await alice.crypto.rotateSignedPreKey();
    await alice.crypto.rotateSignedPreKey();
    await alice.crypto.wipeAllCryptoState();
    expect(alice.store.__keys().filter(k => k.startsWith('spk_'))).toEqual([]);
  });
});

describe('registre des conversations', () => {
  /**
   * Le registre recense les conversations ayant un état crypto local : c'est
   * la seule façon de tout effacer à la suppression de compte, SecureStore ne
   * sachant pas énumérer ses clés. Il vit donc dans un fichier chiffré, pas
   * dans une valeur SecureStore — un identifiant pèse ~39 octets sérialisé, et
   * la limite de 2048 octets tomberait vers la 52e conversation.
   */
  const convIds = (n: number) =>
    Array.from({ length: n }, (_, i) => `conv-${String(i).padStart(4, '0')}-aaaa-bbbb-cccc-dddddddddddd`);

  it('60 conversations sans jamais dépasser la limite de SecureStore', async () => {
    const device = createDevice('phone');
    for (const id of convIds(60)) await device.crypto.storeConversationKey(id, 'AAAA');

    expect(device.store.__oversizeWrites()).toEqual([]);
    expect(await device.crypto.getRegisteredConversations()).toHaveLength(60);
  });

  it('s\'établissent même quand SecureStore refuse les écritures > 2048 o (Android)', async () => {
    const device = createDevice('phone');
    device.store.__setThrowOnOversize(true);
    for (const id of convIds(60)) await device.crypto.storeConversationKey(id, 'AAAA');

    expect(await device.crypto.getRegisteredConversations()).toHaveLength(60);
  });

  it('enregistrements concurrents : aucune conversation perdue', async () => {
    const device = createDevice('phone');
    await Promise.all(convIds(20).map(id => device.crypto.storeConversationKey(id, 'AAAA')));
    expect(await device.crypto.getRegisteredConversations()).toHaveLength(20);
  });

  it('migre un registre legacy depuis SecureStore', async () => {
    const device = createDevice('phone');
    const anciens = convIds(3);
    await device.store.setItemAsync('conv_registry', JSON.stringify(anciens));

    expect(await device.crypto.getRegisteredConversations()).toEqual(anciens);
    expect(await device.store.getItemAsync('conv_registry')).toBeNull();   // déplacé
    expect(await device.secureFiles.getJSON('conv_registry')).toEqual(anciens);
  });

  it('après migration, une nouvelle conversation s\'ajoute aux anciennes', async () => {
    const device = createDevice('phone');
    await device.store.setItemAsync('conv_registry', JSON.stringify(['ancienne-conv']));
    await device.crypto.storeConversationKey('nouvelle-conv', 'AAAA');

    expect(await device.crypto.getRegisteredConversations()).toEqual(['ancienne-conv', 'nouvelle-conv']);
  });

  it('le registre est effacé avec le reste à la suppression de compte', async () => {
    const device = createDevice('phone');
    for (const id of convIds(5)) await device.crypto.storeConversationKey(id, 'AAAA');
    await device.crypto.wipeAllCryptoState();

    expect(await device.crypto.getRegisteredConversations()).toEqual([]);
    expect(await device.store.getItemAsync('conv_registry')).toBeNull();
  });
});
