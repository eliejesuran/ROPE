/** Client HTTP : distinguer une panne passagère (à retenter) d'un refus du serveur. */
import { api, isTransient } from '../services/api';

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

  it('un envoi n\'est jamais abandonné : le serveur l\'a peut-être reçu', async () => {
    api.messages.send('c1', 'ct', 'iv').catch(() => {});
    await jest.advanceTimersByTimeAsync(60000);
    expect(signals).toEqual([undefined]);
  });
});
