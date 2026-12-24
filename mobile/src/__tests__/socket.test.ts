/**
 * Connexion temps réel (correctif HAUT-4).
 *
 * `connect_error` est réémis à CHAQUE tentative de reconnexion, pas seulement
 * à la première. Détruire le socket sur une erreur réseau annulait
 * `reconnectionAttempts: Infinity` : la première coupure de réseau tuait le
 * temps réel jusqu'au redémarrage de l'app. Seule une erreur
 * d'authentification justifie de démolir le socket.
 */
import type * as SocketModule from '../services/socket';
import type * as IoMock       from './__mocks__/socket.io-client';
import type * as StoreMock    from './__mocks__/expo-secure-store';
import type * as RnMock       from './__mocks__/react-native';

interface Loaded {
  socket: typeof SocketModule;
  io:     typeof IoMock;
  store:  typeof StoreMock;
  rn:     typeof RnMock;
}

/** Registre de modules neuf : socket.ts garde son socket dans un singleton. */
function load(): Loaded {
  let mods: Loaded;
  jest.isolateModules(() => {
    mods = {
      socket: require('../services/socket'),
      io:     require('./__mocks__/socket.io-client'),
      store:  require('./__mocks__/expo-secure-store'),
      rn:     require('./__mocks__/react-native'),
    };
  });
  return mods!;
}

const flush = () => new Promise(resolve => setImmediate(resolve));

/**
 * Lance connectSocket() et rend la main dès que le socket existe :
 * connectSocket() lit le jeton du trousseau avant de créer le socket, donc
 * celui-ci n'existe pas encore au retour de l'appel.
 */
async function start(m: Loaded): Promise<{ pending: Promise<any>; s: IoMock.FakeSocket }> {
  const pending = m.socket.connectSocket();
  pending.catch(() => {});                       // le test décide quoi en faire
  for (let i = 0; i < 20 && m.io.__createdCount() === 0; i++) await flush();
  return { pending, s: m.io.__lastSocket() };
}

/** Jeton présenté au serveur à une (re)connexion. */
const sentToken = (opts: any) =>
  new Promise(resolve => opts.auth((data: { token: string }) => resolve(data.token)));

/** Session authentifiée, socket connecté. */
async function connected(): Promise<Loaded> {
  const m = load();
  await m.store.setItemAsync('auth_token', 'jeton-de-test');
  const { pending, s } = await start(m);
  s.__connect();
  await pending;
  return m;
}

describe('établissement de la connexion', () => {
  it('résout quand le socket se connecte', async () => {
    const m = load();
    await m.store.setItemAsync('auth_token', 'jeton-de-test');

    const { pending, s } = await start(m);
    s.__connect();

    expect(await pending).toBe(s);
    expect(m.socket.getSocket()).not.toBeNull();
  });

  it('refuse de se connecter sans jeton', async () => {
    const m = load();
    await expect(m.socket.connectSocket()).rejects.toThrow(/No auth token/);
  });

  it('transmet le jeton et demande une reconnexion illimitée', async () => {
    const m = await connected();
    const opts = m.io.__lastSocket().opts;
    expect(await sentToken(opts)).toBe('jeton-de-test');
    // Renouvelé en cours de route : la prochaine connexion envoie le nouveau
    await m.store.setItemAsync('auth_token', 'jeton-neuf');
    expect(await sentToken(opts)).toBe('jeton-neuf');
    expect(opts.reconnection).toBe(true);
    expect(opts.reconnectionAttempts).toBe(Infinity);
  });

  it('réutilise le socket existant s\'il est déjà connecté', async () => {
    const m = await connected();
    const avant = m.io.__createdCount();
    await m.socket.connectSocket();
    expect(m.io.__createdCount()).toBe(avant);
  });
});

describe('erreur réseau : la reconnexion automatique doit survivre', () => {
  it('un échec après une connexion réussie ne détruit pas le socket', async () => {
    const m = await connected();
    const s = m.io.__lastSocket();

    s.__failWith('xhr poll error');          // coupure réseau, tentative ratée

    expect(m.socket.getSocket()).toBe(s);
    expect(s.disconnectCalls).toBe(0);
  });

  it('survit à une rafale d\'échecs puis se reconnecte', async () => {
    const m = await connected();
    const s = m.io.__lastSocket();

    for (let i = 0; i < 5; i++) s.__failWith('timeout');
    expect(m.socket.getSocket()).toBe(s);

    s.__connect();
    expect(m.socket.getSocket()!.connected).toBe(true);
  });

  it('les écouteurs des écrans survivent à un échec réseau', async () => {
    const m = await connected();
    const s = m.io.__lastSocket();
    const recu: any[] = [];
    m.socket.onNewMessage(msg => recu.push(msg));

    s.__failWith('xhr poll error');
    s.__connect();
    s.__fire('message:new', { id: 'm1' });

    expect(recu).toEqual([{ id: 'm1' }]);
  });

  it('le rappel de rattrapage se déclenche à chaque reconnexion', async () => {
    const m = await connected();
    const s = m.io.__lastSocket();
    let rattrapages = 0;
    m.socket.onReconnect(() => { rattrapages++; });

    s.__failWith('timeout');
    s.__connect();
    s.__failWith('timeout');
    s.__connect();

    expect(rattrapages).toBe(2);
  });

  it('l\'échec initial rejette la promesse mais laisse le socket retenter', async () => {
    const m = load();
    await m.store.setItemAsync('auth_token', 'jeton-de-test');

    const { pending, s } = await start(m);
    s.__failWith('xhr poll error');

    await expect(pending).rejects.toThrow('xhr poll error');
    expect(s.disconnectCalls).toBe(0);
    expect(m.socket.getSocket()).toBe(s);
  });
});

describe('erreur d\'authentification : le socket est démoli', () => {
  it.each(['Invalid token', 'Authentication required'])('%s coupe la connexion', async (message) => {
    const m = await connected();
    const s = m.io.__lastSocket();

    s.__failWith(message);

    expect(s.disconnectCalls).toBe(1);
    expect(m.socket.getSocket()).toBeNull();
  });

  it('un jeton refusé dès la première tentative rejette avec le bon message', async () => {
    const m = load();
    await m.store.setItemAsync('auth_token', 'jeton-perime');

    const { pending, s } = await start(m);
    s.__failWith('Invalid token');

    // authContext se sert de ce message pour effacer la session
    await expect(pending).rejects.toThrow('Invalid token');
    expect(m.socket.getSocket()).toBeNull();
  });
});

describe('hygiène des écouteurs', () => {
  it('une fois connecté, seul le handler permanent reste armé sur connect_error', async () => {
    const m = await connected();
    // Le handler `once` de la promesse initiale doit s'être retiré, sinon il
    // reste armé pour toujours — c'est lui qui détruisait le socket.
    expect(m.io.__lastSocket().__listenerCount('connect_error')).toBe(1);
  });

  it('onNewMessage ne laisse qu\'un seul écouteur, même appelé plusieurs fois', async () => {
    const m = await connected();
    const s = m.io.__lastSocket();
    const recu: any[] = [];

    m.socket.onNewMessage(() => recu.push('premier'));
    m.socket.onNewMessage(() => recu.push('second'));
    s.__fire('message:new', {});

    expect(recu).toEqual(['second']);
    expect(s.__listenerCount('message:new')).toBe(1);
  });

  it('offReconnect retire le rappel de rattrapage', async () => {
    const m = await connected();
    const s = m.io.__lastSocket();
    let rattrapages = 0;
    m.socket.onReconnect(() => { rattrapages++; });
    m.socket.offReconnect();

    s.__connect();
    expect(rattrapages).toBe(0);
  });

  it('disconnectSocket coupe tout et oublie le socket', async () => {
    const m = await connected();
    const s = m.io.__lastSocket();

    m.socket.disconnectSocket();

    expect(s.disconnectCalls).toBe(1);
    expect(m.socket.getSocket()).toBeNull();
  });
});

describe('abonnement avant que le socket n\'existe', () => {
  // Cas réel : la liste s'affiche juste après la connexion, ou l'app démarre
  // hors ligne. L'abonnement était perdu en silence.
  it('messages et rattrapage sont branchés dès la création du socket', async () => {
    const m = load();
    await m.store.setItemAsync('auth_token', 'jeton-de-test');
    const recu: any[] = [];
    let rattrapages = 0;
    m.socket.onNewMessage(msg => recu.push(msg));
    m.socket.onReconnect(() => { rattrapages++; });

    const { pending, s } = await start(m);
    s.__connect();
    await pending;
    s.__fire('message:new', { id: 'm1' });

    expect(recu).toEqual([{ id: 'm1' }]);
    expect(rattrapages).toBe(1);
  });

  it('un abonnement retiré n\'est pas rebranché', async () => {
    const m = load();
    await m.store.setItemAsync('auth_token', 'jeton-de-test');
    m.socket.onNewMessage(() => {});
    m.socket.offNewMessage();

    const { s } = await start(m);
    expect(s.__listenerCount('message:new')).toBe(0);
  });
});

describe('retour au premier plan', () => {
  it('relance la connexion quand l\'app redevient active et que le socket est coupé', async () => {
    const m = await connected();
    const s = m.io.__lastSocket();
    s.__failWith('transport close');   // iOS coupe le socket en arrière-plan

    m.rn.__setAppState('active');

    expect(s.connectCalls).toBe(1);
  });

  it('ne relance rien si le socket est déjà connecté', async () => {
    const m = await connected();
    m.rn.__setAppState('active');
    expect(m.io.__lastSocket().connectCalls).toBe(0);
  });
});

describe('jeton refusé et coupures', () => {
  const realFetch = global.fetch;
  afterEach(() => { global.fetch = realFetch; });

  it('jeton refusé à une reconnexion : l\'app en est prévenue ; erreur réseau : non', async () => {
    const m = await connected();
    let rejected = 0;
    m.socket.onAuthRejected(() => { rejected++; });
    const s = m.io.__lastSocket();
    s.__failWith('websocket error');
    s.__failWith('Server error');
    expect(rejected).toBe(0);
    s.__failWith('Invalid token');
    expect(rejected).toBe(1);
  });

  it('socket coupé : une requête vérifie si le serveur répond encore', async () => {
    const m = await connected();
    const urls: string[] = [];
    global.fetch = (async (url: string) => { urls.push(url); return new Response('{"status":"ok"}'); }) as any;
    m.io.__lastSocket().__fire('disconnect', 'transport close');
    await flush();
    expect(urls).toHaveLength(1);
    expect(urls[0]).toMatch(/\/health$/);
  });
});

describe('app en arrière-plan', () => {
  // Sinon le serveur nous croit en ligne jusqu'à 45 s, et n'envoie ni
  // notification ni pastille pour ce qui arrive juste après
  it('le socket est coupé en quittant l\'app, et rétabli au retour', async () => {
    const m = await connected();
    const s = m.io.__lastSocket();

    m.rn.__setAppState('inactive');              // centre de notifications, sélecteur d'apps
    expect(s.disconnectCalls).toBe(0);
    m.rn.__setAppState('background');
    expect(s.disconnectCalls).toBe(1);
    expect(m.socket.getSocket()).toBe(s);        // écouteurs gardés

    m.rn.__setAppState('active');
    expect(s.connectCalls).toBe(1);
  });

  it('le couper soi-même ne fait pas croire à une panne de réseau', async () => {
    const realFetch = global.fetch;
    let pings = 0;
    global.fetch = (async () => { pings++; throw new Error('gelé'); }) as any;
    const m = await connected();
    const s = m.io.__lastSocket();

    s.__fire('disconnect', 'io client disconnect');
    await flush();
    expect(pings).toBe(0);
    s.__fire('disconnect', 'transport close');
    await flush();
    expect(pings).toBe(1);
    global.fetch = realFetch;
  });
});
