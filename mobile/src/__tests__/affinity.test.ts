import { affinityScore, starsFor, type AffinityMessage } from '../services/affinity';

const NOW = new Date('2026-12-24T12:00:00Z').getTime();
const DAY = 24 * 60 * 60 * 1000;
const ME = 'moi';

/** `out` messages envoyés et `inn` reçus chaque jour, de `from` à `to` jours en arrière. */
function talk(from: number, to: number, out: number, inn: number): AffinityMessage[] {
  const list: AffinityMessage[] = [];
  for (let d = from; d <= to; d++) {
    const sent_at = new Date(NOW - d * DAY).toISOString();
    for (let i = 0; i < out; i++) list.push({ sender_id: ME, sent_at });
    for (let i = 0; i < inn; i++) list.push({ sender_id: 'autre', sent_at });
  }
  return list;
}
const score = (m: AffinityMessage[]) => affinityScore(m, ME, NOW);

describe('score d\'un contact', () => {
  it('nul sans message', () => expect(score([])).toBe(0));

  it('monte avec le nombre d\'échanges', () => {
    expect(score(talk(0, 10, 5, 5))).toBeGreaterThan(score(talk(0, 10, 1, 1)));
  });

  it('perd la moitié de sa valeur en 30 jours', () => {
    expect(score(talk(30, 30, 4, 4))).toBeCloseTo(score(talk(0, 0, 4, 4)) / 2);
  });

  it('une amitié récente passe devant une vieille conversation plus longue', () => {
    expect(score(talk(0, 14, 3, 3))).toBeGreaterThan(score(talk(150, 180, 6, 6)));
  });

  it('un contact envahissant sans réponse reste derrière un vrai échange', () => {
    expect(score(talk(0, 5, 0, 20))).toBeLessThan(score(talk(0, 5, 3, 3)));
  });

  it('une journée de bavardage est plafonnée', () => {
    expect(score(talk(0, 0, 500, 500))).toBe(score(talk(0, 0, 20, 20)));
  });

  it('ignore une date illisible, accepte une horloge en avance', () => {
    expect(score([{ sender_id: ME, sent_at: 'jamais' }])).toBe(0);
    expect(score(talk(-1, -1, 1, 1))).toBe(2);
  });
});

describe('étoiles', () => {
  it('aucune sans échange, au moins une dès le premier message', () => {
    expect(starsFor({ a: 0, b: 0.25 })).toEqual({ a: 0, b: 1 });
  });

  it('jamais 5 étoiles pour quelques messages', () => {
    const stars = starsFor({ a: score(talk(0, 0, 2, 1)) });
    expect(stars.a).toBeLessThanOrEqual(2);
  });

  it('5 pour le plus proche, et l\'ordre des scores est respecté', () => {
    const scores = {
      quotidien: score(talk(0, 60, 10, 10)),
      hebdo: score(talk(0, 0, 4, 4).concat(talk(7, 7, 4, 4), talk(14, 14, 4, 4))),
      rare: score(talk(20, 20, 1, 1)),
      jamais: 0,
    };
    const stars = starsFor(scores);
    expect(stars.quotidien).toBe(5);
    expect(stars.hebdo).toBeLessThan(5);
    expect(stars.hebdo).toBeGreaterThan(stars.rare);
    expect(stars.rare).toBeGreaterThanOrEqual(1);
    expect(stars.jamais).toBe(0);
  });

  it('liste vide', () => expect(starsFor({})).toEqual({}));
});
