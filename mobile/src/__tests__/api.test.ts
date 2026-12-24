/** Client HTTP : distinguer une panne passagère (à retenter) d'un refus du serveur. */
import { api, isTransient } from '../services/api';
import { isOffline, onConnectionChange, setOffline } from '../services/connection';

const realFetch = global.fetch;
afterEach(() => { global.fetch = realFetch; jest.useRealTimers(); });

const respond = (status: number, body: string) => {
  global.fetch = (async () => new Response(body, { status })) as any;
};
const failure = (p: Promise<unknown>): Promise<any> =>
  p.then(() => { throw new Error('aurait dû échouer'); }, err => err);

it('rend les données d\'une réponse réussie', async () => {
  respond(200, '{"messages":[]}');
  expect(await api.messages.get('c1')).toEqual({ messages: [] });
});

it('sans réseau : message en français, à retenter', async () => {
  global.fetch = (async () => { throw new TypeError('Network request failed'); }) as any;
  const err = await failure(api.messages.get('c1'));
  expect(err.message).toMatch(/^Pas de connexion/);
  expect(isTransient(err)).toBe(true);
});

it('proxy sans backend (502, corps vide) : à retenter', async () => {
  respond(502, '');
  const err = await failure(api.messages.get('c1'));
  expect(err.message).toMatch(/serveur ne répond pas/);
  expect(isTransient(err)).toBe(true);
});

it.each([[500, true], [429, true], [403, false], [404, false], [401, false]])(
  'statut %i : garde le message du serveur, à retenter = %s', async (status, transient) => {
    respond(status, '{"error":"motif"}');
    const err = await failure(api.messages.get('c1'));
    expect(err.message).toBe('motif');
    expect(isTransient(err)).toBe(transient);
  });

describe('requête pendue (réseau à moitié revenu)', () => {
  let signals: Array<AbortSignal | undefined>;
  beforeEach(() => {
    signals = [];
    jest.useFakeTimers();
    global.fetch = ((_url: string, opts: any) => new Promise((_, reject) => {
      signals.push(opts.signal);
      opts.signal?.addEventListener('abort', () => reject(new Error('Aborted')));
    })) as any;
  });

  it('une lecture est abandonnée après 15 s', async () => {
    const result = failure(api.messages.get('c1'));
    await jest.advanceTimersByTimeAsync(15000);
    expect(isTransient(await result)).toBe(true);
  });

  it('un envoi est abandonné après 20 s, et à refaire avec le même identifiant', async () => {
    const result = failure(api.messages.send('c1', 'ct', 'iv', undefined, null, 'id-1'));
    await jest.advanceTimersByTimeAsync(19000);
    expect(signals[0]!.aborted).toBe(false);
    await jest.advanceTimersByTimeAsync(1000);
    expect(isTransient(await result)).toBe(true);
  });
});

describe('état de la connexion', () => {
  const get = () => api.messages.get('c1').catch(() => {});

  it('coupé sans réponse, rétabli par n\'importe quelle réponse du serveur, même un refus', async () => {
    setOffline(false);
    const changes: boolean[] = [];
    const off = onConnectionChange(o => changes.push(o));
    global.fetch = (async () => { throw new TypeError('Network request failed'); }) as any;
    await get();
    await get();
    expect(isOffline()).toBe(true);
    respond(403, '{"error":"motif"}');
    await get();
    expect(isOffline()).toBe(false);
    respond(502, '');
    await get();
    expect(changes).toEqual([true, false, true]);   // un signal par changement
    off();
    respond(200, '{}');
    await get();
    expect(changes).toHaveLength(3);
  });
});

it('le statut HTTP accompagne l\'erreur, et l\'identifiant d\'envoi le message', async () => {
  let sent: any;
  global.fetch = (async (_: string, opts: any) => {
    sent = JSON.parse(opts.body);
    return new Response('{"error":"motif"}', { status: 413 });
  }) as any;
  const err = await failure(api.messages.send('c1', 'ct', 'iv', '{}', null, 'id-1'));
  expect(err.status).toBe(413);
  expect(sent.clientId).toBe('id-1');
});
