/**
 * Rattrapage après une coupure (test sur iPhone du 23/12/2026 : mode avion, trois
 * messages envoyés, réseau rétabli, messages absents).
 *
 * Le retour au premier plan lançait une requête avant que le réseau ne marche ;
 * la reconnexion du socket, juste après, se greffait sur cette requête déjà
 * condamnée. Son échec n'était pas retenté, et le polling de secours ne tourne
 * que socket coupé : les messages n'arrivaient pas.
 */
import { createCatchUp, fetchMissed } from '../services/catchUp';

const always = () => true;
const never  = () => false;

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

/** Passe dont le test décide l'issue. */
function controlled() {
  const calls: Array<{ ok: () => void; ko: () => void }> = [];
  const pass = () => new Promise<void>((resolve, reject) => {
    calls.push({ ok: resolve, ko: () => reject(new Error('réseau')) });
  });
  return { calls, pass };
}
const settle = () => jest.advanceTimersByTimeAsync(0);

describe('createCatchUp', () => {
  it('socket reconnecté pendant une requête condamnée : une nouvelle passe suit aussitôt', async () => {
    const { calls, pass } = controlled();
    const c = createCatchUp(pass, always);

    c.request();                 // app au premier plan, réseau pas encore là
    const done = c.request();    // socket reconnecté
    expect(calls).toHaveLength(1);

    calls[0].ko();
    await settle();
    expect(calls).toHaveLength(2);

    calls[1].ok();
    await done;
  });

  it('un signal pendant une passe réussie en relance une : elle a pu lire trop tôt', async () => {
    const { calls, pass } = controlled();
    const c = createCatchUp(pass, always);
    c.request(); c.request(); c.request();
    calls[0].ok(); await settle();
    expect(calls).toHaveLength(2);
    calls[1].ok(); await settle();
    expect(calls).toHaveLength(2);
  });

  it('retente seul, de plus en plus espacé, jusqu\'au succès', async () => {
    let calls = 0;
    const c = createCatchUp(async () => { if (++calls < 4) throw new Error('réseau'); }, always, [10, 20, 40]);
    await c.request();              expect(calls).toBe(1);
    await jest.advanceTimersByTimeAsync(10); expect(calls).toBe(2);
    await jest.advanceTimersByTimeAsync(19); expect(calls).toBe(2);
    await jest.advanceTimersByTimeAsync(1);  expect(calls).toBe(3);
    await jest.advanceTimersByTimeAsync(40); expect(calls).toBe(4);
    await jest.advanceTimersByTimeAsync(10000); expect(calls).toBe(4);
  });

  it('ne retente pas un refus du serveur', async () => {
    let calls = 0;
    const c = createCatchUp(async () => { calls++; throw new Error('Forbidden'); }, never);
    await c.request();
    await jest.advanceTimersByTimeAsync(60000);
    expect(calls).toBe(1);
  });

  it('stop() annule la tentative prévue et refuse les suivantes', async () => {
    let calls = 0;
    const c = createCatchUp(async () => { calls++; throw new Error('réseau'); }, always);
    await c.request();
    c.stop();
    await c.request();
    await jest.advanceTimersByTimeAsync(60000);
    expect(calls).toBe(1);
  });

  it('stop() pendant une passe : son échec ne programme rien', async () => {
    const { calls, pass } = controlled();
    const c = createCatchUp(pass, always);
    c.request(); c.request();
    c.stop();
    calls[0].ko();
    await jest.advanceTimersByTimeAsync(60000);
    expect(calls).toHaveLength(1);
  });
});

describe('fetchMissed', () => {
  const msg = (i: number) => ({ id: `m${i}`, sent_at: new Date(1e12 + i * 1000).toISOString() });
  const range = (a: number, b: number) => Array.from({ length: b - a }, (_, k) => msg(a + k));

  /** Serveur : la page de 50 la plus récente avant `before`, en ordre chronologique. */
  function server(total: number) {
    const all = range(0, total);
    const asked: Array<string | undefined> = [];
    const page = async (before?: string) => {
      asked.push(before);
      return all.filter(m => !before || m.sent_at < before).slice(-50);
    };
    return { page, asked };
  }
  const ids = (l: Array<{ id: string }>) => l.map(m => m.id);

  it('absence courte : une seule page', async () => {
    const s = server(100);
    const r = await fetchMissed(s.page, range(0, 97));
    expect(ids(r.messages)).toEqual(ids(range(50, 100)));
    expect(r.reachedStart).toBe(false);
    expect(s.asked).toHaveLength(1);
  });

  it('120 messages manqués : aucun trou, ordre chronologique', async () => {
    const s = server(200);
    const r = await fetchMissed(s.page, range(0, 80));
    expect(ids(r.messages)).toEqual(ids(range(50, 200)));
    expect(s.asked).toHaveLength(3);
  });

  it('message arrivé en direct pendant l\'absence : le trou avant lui est comblé', async () => {
    const s = server(200);
    const r = await fetchMissed(s.page, [...range(0, 80), msg(199)]);
    expect(ids(r.messages)).toEqual(ids(range(50, 200)));
  });

  it('app réinstallée (aucun historique local) : une page, sans remonter ce qui est illisible', async () => {
    const s = server(500);
    await fetchMissed(s.page, []);
    expect(s.asked).toHaveLength(1);
  });

  it('contact tout neuf, 130 messages jamais lus : tous, sans trou', async () => {
    const s = server(130);
    const r = await fetchMissed(s.page, [], undefined, undefined, read => read.length >= 130);
    expect(ids(r.messages)).toEqual(ids(range(0, 130)));
  });

  it('sans historique local, s\'arrête dès que les non lus sont couverts', async () => {
    const s = server(500);
    await fetchMissed(s.page, [], undefined, undefined, read => read.length >= 60);
    expect(s.asked).toHaveLength(2);
  });

  it('historique local qui commence après la page : ne remonte pas avant lui', async () => {
    const s = server(500);
    await fetchMissed(s.page, [msg(480)]);
    expect(s.asked).toHaveLength(1);
  });

  it('s\'arrête au nombre de pages prévu', async () => {
    const s = server(2000);
    await fetchMissed(s.page, range(0, 10), 50, 4);
    expect(s.asked).toHaveLength(4);
  });

  it('signale le début de l\'historique du serveur', async () => {
    const s = server(20);
    expect((await fetchMissed(s.page, [])).reachedStart).toBe(true);
  });
});
