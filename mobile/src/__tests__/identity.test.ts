/**
 * Identité d'un contact : elle est épinglée au premier échange. Quoi que
 * réponde le serveur ensuite, une autre identité est toujours annoncée.
 */
import { createDevice, FakeKeyServer, keysApiFor, receive, restartDevice, send, type Device } from './helpers/device';

const CONV  = 'conv-identite-0001';
const ALICE = 'user-alice';
const BOB   = 'user-bob';

let alice: Device;
let bob: Device;
let other: Device;       // troisième appareil, que personne n'attend
let server: FakeKeyServer;
let otherServer: FakeKeyServer;

beforeEach(async () => {
  alice = createDevice('alice');
  bob   = createDevice('bob');
  other = createDevice('autre');
  server = new FakeKeyServer();
  server.registerConversation(CONV, [ALICE, BOB]);
  await server.uploadBundle(alice, ALICE, 5);
  await server.uploadBundle(bob, BOB, 5);
  otherServer = new FakeKeyServer();
  otherServer.registerConversation(CONV, [ALICE, BOB]);
  await otherServer.uploadBundle(alice, ALICE, 5);
  await otherServer.uploadBundle(other, BOB, 5);
});

/** L'identité annoncée reste celle de `server` ; bundles et inits viennent de `keys`. */
const api = (keys: FakeKeyServer, selfId: string) => ({
  ...keysApiFor(keys, selfId),
  getIdentity: async (id: string) => server.getIdentity(id),
});
const open = (keys: FakeKeyServer) => alice.session.openSession(CONV, ALICE, BOB, api(keys, ALICE));

describe('identité épinglée', () => {
  it('même identité : aucune alerte, même quand la session est refaite', async () => {
    await open(server);
    await server.deleteInit(CONV);
    await open(server);
    expect(await alice.session.hasIdentityAlert(CONV)).toBe(false);
  });

  it('des clés d\'une autre identité sont annoncées', async () => {
    await open(server);
    await open(otherServer);
    expect(await alice.crypto.getKnownPeerIk(CONV)).toBe(otherServer.getIdentity(BOB).ikPub);
    expect(await alice.session.hasIdentityAlert(CONV)).toBe(true);
  });

  it('une session ouverte par une autre identité est annoncée', async () => {
    await open(server);
    await other.session.ensureSession(CONV, BOB, ALICE,
      (await other.crypto.getOrCreateDeviceKeypair()).publicKey, keysApiFor(otherServer, BOB));
    await open(otherServer);
    expect(await alice.session.hasIdentityAlert(CONV)).toBe(true);
  });

  it('dès le premier échange, si les clés ne sont pas celles de l\'identité annoncée', async () => {
    await open(otherServer);
    expect(await alice.session.hasIdentityAlert(CONV)).toBe(true);
  });

  it('l\'identité connue survit à une reconstruction interrompue', async () => {
    await open(server);
    const known = await alice.crypto.getKnownPeerIk(CONV);
    await server.deleteInit(CONV);
    const cut = { ...api(server, ALICE), getBundle: async () => { throw new Error('coupure'); } };
    await expect(alice.session.openSession(CONV, ALICE, BOB, cut)).rejects.toThrow('coupure');
    expect(await alice.crypto.getKnownPeerIk(CONV)).toBe(known);

    await open(otherServer);
    expect(await alice.session.hasIdentityAlert(CONV)).toBe(true);
  });
});

describe('secret partagé', () => {
  const key = `conv_key_${CONV}`;
  const openBob = () => bob.session.openSession(CONV, BOB, ALICE, api(server, BOB));

  it('n\'est pas gardé une fois la session établie', async () => {
    await open(server);
    await openBob();
    expect(await alice.store.getItemAsync(key)).toBeNull();
    expect(await bob.store.getItemAsync(key)).toBeNull();
    expect(await receive(bob, CONV, await send(alice, CONV, 'bonjour'))).toBe('bonjour');
  });

  it('session d\'une version précédente : elle continue, et le secret disparaît', async () => {
    await open(server);
    await openBob();
    await receive(bob, CONV, await send(alice, CONV, 'avant'));
    // Ce qu'écrivait la version précédente : le secret, et pas de trace
    await alice.store.deleteItemAsync(`session_mark_${CONV}`);
    await alice.store.setItemAsync(key, Buffer.alloc(32, 7).toString('base64'));
    const role = await alice.crypto.getSessionRole(CONV);

    alice = restartDevice(alice);
    await open(server);
    expect(await alice.store.getItemAsync(key)).toBeNull();
    expect(await alice.crypto.getSessionRole(CONV)).toEqual(role);
    expect(await receive(bob, CONV, await send(alice, CONV, 'après'))).toBe('après');
    expect(await receive(alice, CONV, await send(bob, CONV, 'retour'))).toBe('retour');
  });
});
