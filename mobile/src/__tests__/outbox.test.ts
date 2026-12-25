/** File d'envoi : rien ne se perd, rien ne part deux fois, l'ordre est gardé. */
import { ApiError } from '../services/api';
import {
  createOutbox, IDENTITY_CHANGED, type Outgoing, type OutboxDeps, type OutboxEvent,
} from '../services/outbox';

const ME = 'user-moi';
const CONV = 'conv-1';
const offline = () => new ApiError('Pas de connexion', true);
const later = <T>() => {
  let resolve!: (v: T) => void, reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
};

/** Serveur et téléphone simulés. `disk` survit à un redémarrage. */
function world() {
  const w = {
    disk: null as string | null,
    online: true,
    loseReply: false,
    session: 'ek-1' as string | null,
    canSend: true,
    peerIk: 'ik-contact' as string | null,
    refuse: null as ApiError | null,
    encrypted: 0,
    received: [] as Array<{ clientId: string; text: string; convId: string }>,
    attempts: 0,
    history: {} as Record<string, string>,
    files: new Set<string>(),            // fichiers sur le serveur
    uploads: 0,
    refuseFile: null as ApiError | null,
    discarded: [] as string[],
    ids: 0,
  };
  const deps: OutboxDeps = {
    load: async () => (w.disk ? JSON.parse(w.disk) : null),
    save: async items => { w.disk = JSON.stringify(items); },
    newId: () => `id-${++w.ids}`,
    openSession: async () => { if (!w.online) throw offline(); },
    canSend: async () => w.canSend,
    sessionId: async () => w.session,
    peerIk: async () => w.peerIk,
    encrypt: async (_c, text) => ({ ciphertext: `${w.session}:${text}`, iv: `iv-${++w.encrypted}`, header: {} }),
    upload: async item => {
      w.uploads++;
      if (!w.online) throw offline();
      if (w.refuseFile) throw w.refuseFile;
      w.files.add(item.mediaId!);
    },
    discard: item => { if (item.mediaId) w.discarded.push(item.mediaId); },
    send: async (item, p) => {
      w.attempts++;
      if (!w.online) throw offline();
      if (w.refuse) throw w.refuse;
      if (item.mediaId && !w.files.has(item.mediaId)) throw new ApiError('Fichier à renvoyer', false, 410);
      let i = w.received.findIndex(m => m.clientId === item.id);
      if (i < 0) {
        w.received.push({ clientId: item.id, text: p.ciphertext.split(':')[1], convId: item.convId });
        i = w.received.length - 1;
      }
      if (w.loseReply) throw offline();
      return { id: `srv-${i}`, sentAt: '2026-12-24T10:00:00.000Z', expiresAt: null };
    },
    store: async (item, r) => { w.history[r.id] = item.text; },
  };
  return { w, deps };
}

const flush = () => jest.advanceTimersByTimeAsync(0);
const write = (box: ReturnType<typeof createOutbox>, text: string, convId = CONV) =>
  box.add({ convId, contactId: 'user-contact', text, expiresIn: null });

beforeEach(() => { jest.useFakeTimers(); jest.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

it('en ligne : envoyé, rangé dans l\'historique, retiré de la file en un seul signal', async () => {
  const { w, deps } = world();
  const box = createOutbox(deps);
  const events: OutboxEvent[] = [];
  box.start(ME);
  box.subscribe(CONV, e => events.push(e));
  await write(box, 'Salut');
  await flush();
  expect(w.received.map(m => m.text)).toEqual(['Salut']);
  expect(w.history).toEqual({ 'srv-0': 'Salut' });
  expect(events[0].pending).toHaveLength(1);
  expect(events[events.length - 1]).toMatchObject({ pending: [], sent: { text: 'Salut', result: { id: 'srv-0' } } });
  expect(JSON.parse(w.disk!)).toEqual([]);
});

it('hors ligne : gardé, puis envoyé tout seul au retour du réseau, dans l\'ordre', async () => {
  const { w, deps } = world();
  w.online = false;
  const box = createOutbox(deps);
  box.start(ME);
  await Promise.all([write(box, 'un'), write(box, 'deux'), write(box, 'trois')]);
  await jest.advanceTimersByTimeAsync(60000);
  expect((await box.pending(CONV)).map(p => p.text)).toEqual(['un', 'deux', 'trois']);
  w.online = true;
  await jest.advanceTimersByTimeAsync(15000);
  expect(w.received.map(m => m.text)).toEqual(['un', 'deux', 'trois']);
  expect(await box.pending(CONV)).toEqual([]);
});

it('le retour du réseau relance sans attendre le prochain essai', async () => {
  const { w, deps } = world();
  w.online = false;
  const box = createOutbox(deps);
  box.start(ME);
  await write(box, 'un');
  await jest.advanceTimersByTimeAsync(60000);
  w.online = true;
  box.kick();
  await flush();
  expect(w.received).toHaveLength(1);
});

it('réponse perdue : renvoyé à l\'identique, un seul message chez le contact', async () => {
  const { w, deps } = world();
  w.loseReply = true;
  const box = createOutbox(deps);
  box.start(ME);
  await write(box, 'Salut');
  await jest.advanceTimersByTimeAsync(3500);
  expect(w.attempts).toBeGreaterThan(1);
  w.loseReply = false;
  await jest.advanceTimersByTimeAsync(5000);
  expect(w.received).toHaveLength(1);
  expect(w.encrypted).toBe(1);          // clé à usage unique : chiffré une fois
  expect(await box.pending(CONV)).toEqual([]);
});

it('réponse perdue, puis message relu sur le serveur : confirmé, pas renvoyé', async () => {
  const { w, deps } = world();
  w.loseReply = true;
  const box = createOutbox(deps);
  box.start(ME);
  await write(box, 'Salut');
  await flush();
  const [item] = await box.pending(CONV);
  const attempts = w.attempts;
  const msg = { id: 'srv-0', client_id: item.id, iv: 'iv-1', sent_at: '2026-12-24T10:00:00.000Z' };
  expect(await box.recognise(msg)).toBe('Salut');
  expect(w.history).toEqual({ 'srv-0': 'Salut' });
  await jest.advanceTimersByTimeAsync(60000);
  expect(w.attempts).toBe(attempts);
  expect(await box.recognise(msg)).toBeNull();   // déjà rangé : l'historique répond
});

it('app fermée puis rouverte : le message part, sans être rechiffré', async () => {
  const { w, deps } = world();
  w.loseReply = true;
  const before = createOutbox(deps);
  before.start(ME);
  await write(before, 'Salut');
  await flush();
  before.stop();
  w.loseReply = false;
  const after = createOutbox(deps);
  after.start(ME);
  await flush();
  expect(w.received).toHaveLength(1);
  expect(w.encrypted).toBe(1);
  expect(w.history).toEqual({ 'srv-0': 'Salut' });
});

it('session reconstruite entre-temps : rechiffré pour la nouvelle', async () => {
  const { w, deps } = world();
  const box = createOutbox({ ...deps, send: async (i, p) => { if (!w.online) throw offline(); return deps.send(i, p); } });
  w.online = false;
  const opened = createOutbox({ ...deps, openSession: async () => {} });
  opened.start(ME);
  await write(opened, 'Salut');
  await flush();
  expect(JSON.parse(w.disk!)[0].payload.session).toBe('ek-1');
  opened.stop();
  w.session = 'ek-2';
  w.online = true;
  box.start(ME);
  await flush();
  expect(w.encrypted).toBe(2);
  expect(w.received).toHaveLength(1);
});

it('session remplacée pendant le chiffrement : rien ne part sous l\'ancienne', async () => {
  const { w, deps } = world();
  let first = true;
  const box = createOutbox({
    ...deps,
    encrypt: async (...args) => {
      const out = await deps.encrypt(...args);
      if (first) { first = false; w.session = 'ek-2'; }
      return out;
    },
  });
  box.start(ME);
  await write(box, 'Salut');
  await flush();
  expect(w.received).toHaveLength(0);
  await jest.advanceTimersByTimeAsync(1000);
  expect(w.received).toHaveLength(1);
  expect(w.encrypted).toBe(2);
});

it('identité du contact changée : rien ne part sans l\'accord de l\'utilisateur', async () => {
  const { w, deps } = world();
  w.online = false;
  const box = createOutbox(deps);
  box.start(ME);
  await write(box, 'secret');
  await flush();
  w.online = true;
  w.peerIk = 'ik-autre';
  box.kick();
  await flush();
  const [item] = await box.pending(CONV);
  expect(item.refused).toBe(IDENTITY_CHANGED);
  expect(w.received).toHaveLength(0);
  await box.retry(item.id);
  await flush();
  expect(w.received.map(m => m.text)).toEqual(['secret']);
});

it('refus du serveur : signalé, plus retenté, les suivants partent ; renvoyé sur demande', async () => {
  const { w, deps } = world();
  const box = createOutbox(deps);
  box.start(ME);
  w.refuse = new ApiError('Message impossible à envoyer', false, 403);
  await write(box, 'un');
  await flush();
  const [item] = await box.pending(CONV);
  expect(item.refused).toMatch(/ne peut pas recevoir/);
  w.refuse = null;
  await write(box, 'deux');
  await jest.advanceTimersByTimeAsync(60000);
  expect(w.received.map(m => m.text)).toEqual(['deux']);
  await box.retry(item.id);
  await flush();
  expect(w.received.map(m => m.text)).toEqual(['deux', 'un']);
});

it('supprimer un message refusé le retire du téléphone', async () => {
  const { w, deps } = world();
  w.refuse = new ApiError('non', false, 413);
  const box = createOutbox(deps);
  box.start(ME);
  await write(box, 'un');
  await flush();
  const [item] = await box.pending(CONV);
  expect(item.refused).toMatch(/trop long/);
  await box.remove(item.id);
  expect(await box.pending(CONV)).toEqual([]);
  expect(JSON.parse(w.disk!)).toEqual([]);
});

it('contact qui n\'a pas encore écrit : attend, sans bloquer les autres conversations', async () => {
  const { w, deps } = world();
  const box = createOutbox({ ...deps, canSend: async c => c !== CONV || w.canSend });
  w.canSend = false;
  box.start(ME);
  await write(box, 'un');
  await write(box, 'ailleurs', 'conv-2');
  await flush();
  expect(w.received.map(m => m.text)).toEqual(['ailleurs']);
  w.canSend = true;
  box.kick();
  await flush();
  expect(w.received.map(m => m.text)).toEqual(['ailleurs', 'un']);
});

it('erreur locale : 3 nouveaux essais, pas plus (chacun coûte une clé au contact)', async () => {
  const { deps } = world();
  let opened = 0;
  const box = createOutbox({ ...deps, openSession: async () => { opened++; throw new Error('signature invalide'); } });
  box.start(ME);
  await flush();
  await write(box, 'un');
  await jest.advanceTimersByTimeAsync(10 * 60000);
  expect(opened).toBe(4);
  expect(await box.pending(CONV)).toHaveLength(1);
});

it('jeton refusé (401) : gardé, sans insister', async () => {
  const { w, deps } = world();
  w.refuse = new ApiError('Invalid or expired token', false, 401);
  const box = createOutbox(deps);
  box.start(ME);
  await write(box, 'un');
  await jest.advanceTimersByTimeAsync(60000);
  expect(w.attempts).toBe(1);
  expect((await box.pending(CONV))[0].refused).toBeUndefined();
});

it('déconnecté : rien ne part ; un autre compte ne voit ni n\'envoie rien', async () => {
  const { w, deps } = world();
  w.online = false;
  const box = createOutbox(deps);
  box.start(ME);
  await write(box, 'un');
  await flush();
  box.stop();
  w.online = true;
  await jest.advanceTimersByTimeAsync(60000);
  expect(w.received).toHaveLength(0);
  box.start('user-autre');
  await flush();
  expect(w.received).toHaveLength(0);
  expect(await box.pending(CONV)).toEqual([]);
});

it('données effacées pendant un envoi : rien n\'est réécrit sur le disque', async () => {
  const { w, deps } = world();
  const reply = later<any>();
  const box = createOutbox({ ...deps, send: () => reply.promise });
  box.start(ME);
  await write(box, 'secret');
  await flush();
  w.disk = null;
  box.reset();
  reply.reject(offline());
  await jest.advanceTimersByTimeAsync(60000);
  expect(w.disk).toBeNull();
  expect(await box.pending(CONV)).toEqual([]);
});

it('conversation supprimée : ses messages en attente aussi, pas les autres', async () => {
  const { w, deps } = world();
  w.online = false;
  const box = createOutbox(deps);
  box.start(ME);
  await write(box, 'un');
  await write(box, 'deux', 'conv-2');
  await box.removeConversation(CONV);
  expect((JSON.parse(w.disk!) as Outgoing[]).map(i => i.text)).toEqual(['deux']);
});

describe('photos et messages vocaux', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const sendFile = (box: ReturnType<typeof createOutbox>, text = 'photo') =>
    box.add({ convId: CONV, contactId: 'user-contact', text, expiresIn: null, mediaId: `m-${text}` });

  it('le fichier part avant le message, une seule fois', async () => {
    const { w, deps } = world();
    const box = createOutbox(deps);
    box.start(ME);
    await sendFile(box);
    await flush();
    expect(w.uploads).toBe(1);
    expect(w.received.map(m => m.text)).toEqual(['photo']);
    expect(await box.pending(CONV)).toEqual([]);
  });

  it('coupure entre les deux : le fichier n\'est pas renvoyé au retour du réseau', async () => {
    const { w, deps } = world();
    const box = createOutbox(deps);
    box.start(ME);
    w.loseReply = true;
    await sendFile(box);
    await flush();
    w.loseReply = false;
    await jest.advanceTimersByTimeAsync(5000);
    expect(w.uploads).toBe(1);
    expect(w.received).toHaveLength(1);
    expect(w.encrypted).toBe(1);
  });

  it('app fermée pendant l\'attente : le fichier et le message partent ensuite, dans l\'ordre', async () => {
    const { w, deps } = world();
    w.online = false;
    const box = createOutbox(deps);
    box.start(ME);
    await sendFile(box, 'photo');
    await write(box, 'après');
    await flush();
    w.online = true;
    const reopened = createOutbox(deps);
    reopened.start(ME);
    await flush();
    expect(w.received.map(m => m.text)).toEqual(['photo', 'après']);
  });

  it('fichier purgé du serveur entre-temps : renvoyé, sans rechiffrer le message', async () => {
    const { w, deps } = world();
    const box = createOutbox(deps);
    box.start(ME);
    const { upload } = deps;
    deps.upload = async item => { await upload(item); if (w.uploads === 1) w.files.clear(); };
    await sendFile(box);
    await flush();
    expect(w.uploads).toBe(2);
    expect(w.encrypted).toBe(1);
    expect(w.received).toHaveLength(1);
  });

  it('fichier toujours introuvable : refusé, sans tourner en boucle', async () => {
    const { w, deps } = world();
    deps.upload = async () => { w.uploads++; };
    const box = createOutbox(deps);
    box.start(ME);
    await sendFile(box);
    await flush();
    expect(w.uploads).toBe(2);
    expect((await box.pending(CONV))[0].refused).toBeDefined();
  });

  it('refus du serveur : son explication est gardée, et les messages suivants partent', async () => {
    const { w, deps } = world();
    w.refuseFile = new ApiError('Réessayez demain.', false, 403);
    const box = createOutbox(deps);
    box.start(ME);
    await sendFile(box);
    await write(box, 'texte');
    await flush();
    expect((await box.pending(CONV))[0].refused).toBe('Réessayez demain.');
    expect(w.received.map(m => m.text)).toEqual(['texte']);
  });

  it('message abandonné : son fichier quitte le téléphone', async () => {
    const { w, deps } = world();
    w.online = false;
    const box = createOutbox(deps);
    box.start(ME);
    await sendFile(box);
    await box.remove((await box.pending(CONV))[0].id);
    expect(w.discarded).toEqual(['m-photo']);
  });
});
