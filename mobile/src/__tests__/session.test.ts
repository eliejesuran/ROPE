/**
 * Établissement de session réconcilié avec le serveur (services/session.ts).
 *
 * Contexte : en production, deux comptes échangeaient un premier message et le
 * destinataire voyait « [Clé incorrecte ou manquante] ». Cause : un appareil
 * persistait un état d'initiateur AVANT que le serveur n'accepte son init (ou
 * alors que le pair avait déjà initié). Cet état fantôme était ensuite considéré
 * comme une session valide, et chaque message chiffré avec lui était illisible.
 *
 * Ces tests vérifient que la session locale n'est jamais utilisée sans que le
 * serveur ne la confirme, et qu'une divergence se résout d'elle-même.
 */
import { createDevice, FakeKeyServer, keysApiFor, restartDevice, send, receive, type Device } from './helpers/device';

const CONV  = 'conv-session-0001';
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

type Keys = ReturnType<typeof keysApiFor>;

/** Équivalent de ChatScreen → ensureSession(), avec un faux serveur éventuellement défaillant. */
async function ensure(d: Device, selfId: string, peerId: string, keys?: Keys): Promise<string> {
  const myIkPub = (await d.crypto.getOrCreateDeviceKeypair()).publicKey;
  return d.session.ensureSession(CONV, selfId, peerId, myIkPub, keys ?? keysApiFor(server, selfId));
}

describe('établissement nominal', () => {
  it('Alice initie, Bob répond, et les messages sont lisibles dans les deux sens', async () => {
    expect(await ensure(alice, ALICE, BOB)).toBe('initiator');
    expect(await ensure(bob, BOB, ALICE)).toBe('responder');

    expect(await receive(bob, CONV, await send(alice, CONV, 'Coucou'))).toBe('Coucou');
    expect(await receive(alice, CONV, await send(bob, CONV, 'Salut'))).toBe('Salut');
  });
});

describe('une session n\'est jamais persistée sans l\'accord du serveur', () => {
  it('préparer une init ne persiste rien tant que commit() n\'est pas appelé', async () => {
    const prepared = await alice.crypto.prepareX3DHInitiator(CONV, server.getBundle(BOB));

    expect(await alice.crypto.getConversationKey(CONV)).toBeNull();
    expect(await alice.crypto.hasDRState(CONV)).toBe(false);
    expect(await alice.crypto.getSessionRole(CONV)).toBeNull();

    await prepared.commit();
    expect(await alice.crypto.getSessionRole(CONV)).toEqual({ role: 'initiator', ekPub: prepared.ekPub });
  });

  it('un POST en échec transitoire ne laisse aucune session locale, et la reprise fonctionne', async () => {
    const real = keysApiFor(server, ALICE);
    const failing: Keys = {
      ...real,
      postX3DHInit: async () => { throw new Error('Failed to store X3DH init'); },
    };

    await expect(ensure(alice, ALICE, BOB, failing)).rejects.toThrow('Failed to store X3DH init');
    expect(await alice.crypto.getConversationKey(CONV)).toBeNull();
    expect(await alice.crypto.hasDRState(CONV)).toBe(false);
    expect(await alice.crypto.getSessionRole(CONV)).toBeNull();
    expect(server.hasInit(CONV)).toBe(false);

    // Au prochain accès, tout se passe normalement
    expect(await ensure(alice, ALICE, BOB)).toBe('initiator');
    expect(await ensure(bob, BOB, ALICE)).toBe('responder');
    expect(await receive(bob, CONV, await send(alice, CONV, 'ok'))).toBe('ok');
  });
});

describe('régressions de la session fantôme (message « Clé incorrecte »)', () => {
  it('un état d\'initiateur resté local n\'écrase pas l\'init que le serveur a retenue', async () => {
    // Alice a publié son init. Bob, lui, a un état d'initiateur local qui ne
    // correspond à aucune init du serveur (ancien comportement).
    expect(await ensure(alice, ALICE, BOB)).toBe('initiator');
    await bob.crypto.x3dhInitiator(CONV, server.getBundle(ALICE));

    expect(await ensure(bob, BOB, ALICE)).toBe('responder');
    expect(await receive(bob, CONV, await send(alice, CONV, 'Coucou'))).toBe('Coucou');
  });

  it('le pair a réinitié sa session (même initiateur, nouvelle EK) : le répondeur se réaligne', async () => {
    expect(await ensure(alice, ALICE, BOB)).toBe('initiator');
    expect(await ensure(bob, BOB, ALICE)).toBe('responder');
    const oldEk = server.peekInit(CONV)!.ekPub;

    // Alice perd son état local puis réinitie : bob garde un état calé sur l'ancienne EK
    await alice.crypto.wipeConversationCrypto(CONV);
    expect(await ensure(alice, ALICE, BOB)).toBe('initiator');
    expect(server.peekInit(CONV)!.ekPub).not.toBe(oldEk);

    expect(await ensure(bob, BOB, ALICE)).toBe('responder');
    expect(await receive(bob, CONV, await send(alice, CONV, 'nouvelle session'))).toBe('nouvelle session');
  });

  it('une OPK privée perdue : l\'init est retirée, puis la session se reconstruit des deux côtés', async () => {
    expect(await ensure(alice, ALICE, BOB)).toBe('initiator');
    const opkId = server.peekInit(CONV)!.opkId!;
    await bob.store.deleteItemAsync(`opk_priv_${opkId}`);

    // Bob ne peut plus répondre : il retire l'init et initie lui-même
    expect(await ensure(bob, BOB, ALICE)).toBe('initiator');
    // Alice voit que l'init du serveur n'est plus la sienne et se réaligne
    expect(await ensure(alice, ALICE, BOB)).toBe('responder');

    expect(await receive(alice, CONV, await send(bob, CONV, 'après reset'))).toBe('après reset');
    expect(await receive(bob, CONV, await send(alice, CONV, 'retour'))).toBe('retour');
  });
});

describe('clés locales manquantes et concurrence', () => {
  it('une SPK privée perdue côté répondeur : l\'init est retirée et la session se reconstruit', async () => {
    expect(await ensure(alice, ALICE, BOB)).toBe('initiator');
    const spkId = server.peekInit(CONV)!.spkId!;
    await bob.store.deleteItemAsync(`spk_priv_${spkId}`);
    await bob.store.deleteItemAsync('spk_priv');

    expect(await ensure(bob, BOB, ALICE)).toBe('initiator');
    expect(await ensure(alice, ALICE, BOB)).toBe('responder');
    expect(await receive(alice, CONV, await send(bob, CONV, 'ok'))).toBe('ok');
  });

  it('deux établissements simultanés sur le même appareil donnent une seule session cohérente', async () => {
    const [r1, r2] = await Promise.all([ensure(alice, ALICE, BOB), ensure(alice, ALICE, BOB)]);
    expect(r1).toBe('initiator');
    expect(r2).toBe('initiator');
    expect((await alice.crypto.getSessionRole(CONV))!.ekPub).toBe(server.peekInit(CONV)!.ekPub);

    expect(await ensure(bob, BOB, ALICE)).toBe('responder');
    expect(await receive(bob, CONV, await send(alice, CONV, 'Coucou'))).toBe('Coucou');
  });

  it('un déchiffrement lancé pendant l\'établissement attend la session au lieu d\'échouer', async () => {
    expect(await ensure(alice, ALICE, BOB)).toBe('initiator');
    const wire = await send(alice, CONV, 'en vol');

    // Bob reçoit le message alors que l'établissement de sa session est lancé
    const myIkB = (await bob.crypto.getOrCreateDeviceKeypair()).publicKey;
    const establishing = bob.session.ensureSession(CONV, BOB, ALICE, myIkB, keysApiFor(server, BOB));
    const reading = receive(bob, CONV, wire);
    expect(await establishing).toBe('responder');
    expect(await reading).toBe('en vol');
  });
});

describe('redémarrage et hors ligne', () => {
  it('une session confirmée est reprise après redémarrage, sans nouvelle init', async () => {
    expect(await ensure(alice, ALICE, BOB)).toBe('initiator');
    const before = server.peekInit(CONV);

    const alice2 = restartDevice(alice);
    expect(await ensure(alice2, ALICE, BOB)).toBe('initiator');
    expect(server.peekInit(CONV)).toEqual(before);
  });

  it('hors ligne, une session locale complète reste utilisable', async () => {
    expect(await ensure(alice, ALICE, BOB)).toBe('initiator');
    const offline: Keys = {
      ...keysApiFor(server, ALICE),
      getX3DHInit: async () => { throw new Error('Network request failed'); },
    };
    expect(await ensure(alice, ALICE, BOB, offline)).toBe('initiator');
  });

  it('hors ligne sans session locale, l\'échec est signalé (pas de session inventée)', async () => {
    const offline: Keys = {
      ...keysApiFor(server, ALICE),
      getX3DHInit: async () => { throw new Error('Network request failed'); },
    };
    await expect(ensure(alice, ALICE, BOB, offline)).rejects.toThrow('Network request failed');
    expect(await alice.crypto.getConversationKey(CONV)).toBeNull();
  });
});

describe('ouverture partagée par l\'écran et la file d\'envoi (openSession)', () => {
  const offline = () => Object.assign(new Error('Pas de connexion'), { transient: true });
  const apiFor = (calls: string[] = []) => ({
    ...keysApiFor(server, ALICE),
    getIdentity: async (id: string) => { calls.push('identity'); return server.getIdentity(id); },
  });
  const down = { ...keysApiFor(server!, ALICE), getIdentity: async () => { throw offline(); },
    getX3DHInit: async () => { throw offline(); } } as any;

  beforeEach(async () => { await alice.crypto.getOrCreateDeviceKeypair(); });

  it('deux ouvertures simultanées n\'en font qu\'une', async () => {
    const calls: string[] = [];
    const keys = apiFor(calls);
    await Promise.all([1, 2, 3].map(() => alice.session.openSession(CONV, ALICE, BOB, keys)));
    expect(calls).toHaveLength(1);
    expect(await alice.crypto.drCanSend(CONV)).toBe(true);
  });

  it('vérifiée il y a peu : pas de requête, sauf demande expresse ou session effacée', async () => {
    const calls: string[] = [];
    const keys = apiFor(calls);
    await alice.session.openSession(CONV, ALICE, BOB, keys);
    await alice.session.openSession(CONV, ALICE, BOB, keys, 60000);
    expect(calls).toHaveLength(1);
    await alice.session.openSession(CONV, ALICE, BOB, keys);
    expect(calls).toHaveLength(2);
    await alice.crypto.wipeConversationCrypto(CONV);
    await alice.session.openSession(CONV, ALICE, BOB, keys, 60000);
    expect(calls).toHaveLength(3);
    expect(await alice.crypto.drCanSend(CONV)).toBe(true);
  });

  it('hors ligne : session en place gardée ; sans session, erreur à retenter', async () => {
    await expect(alice.session.openSession(CONV, ALICE, BOB, down)).rejects.toMatchObject({ transient: true });
    await alice.session.openSession(CONV, ALICE, BOB, apiFor());
    const before = await alice.crypto.getSessionRole(CONV);
    await alice.session.openSession(CONV, ALICE, BOB, down);
    expect(await alice.crypto.getSessionRole(CONV)).toEqual(before);
  });

  it('identité changée : session refaite, alerte gardée jusqu\'à ce qu\'elle soit vue', async () => {
    await alice.session.openSession(CONV, ALICE, BOB, apiFor());
    expect(await alice.session.hasIdentityAlert(CONV)).toBe(false);
    const before = await alice.crypto.getKnownPeerIk(CONV);
    const newBob = createDevice('bob-reinstalle');
    await server.uploadBundle(newBob, BOB, 5);
    await alice.session.openSession(CONV, ALICE, BOB, apiFor());
    expect(await alice.crypto.getKnownPeerIk(CONV)).not.toBe(before);
    const restarted = restartDevice(alice);
    expect(await restarted.session.hasIdentityAlert(CONV)).toBe(true);
    await restarted.session.setIdentityAlert(CONV, false);
    expect(await restarted.session.hasIdentityAlert(CONV)).toBe(false);
  });
});
