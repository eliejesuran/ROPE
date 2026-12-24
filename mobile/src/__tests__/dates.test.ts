import { dayLabel, shortDate, startsNewDay } from '../services/dates';

const NOW = new Date(2026, 11, 24, 9, 30);
const at = (...a: [number, number, number, number, number]) => shortDate(new Date(...a).toISOString(), NOW);

it('dates de la liste des conversations', () => {
  expect(at(2026, 11, 24, 8, 5)).toBe('08:05');
  expect(at(2026, 11, 23, 23, 59)).toBe('hier');
  expect(at(2026, 11, 21, 12, 0)).toMatch(/^lun/);
  expect(at(2026, 11, 3, 12, 0)).toBe('03/12');
  expect(at(2025, 11, 3, 12, 0)).toBe('03/12/2025');
});

it('séparateurs de jour dans une conversation', () => {
  const label = (y: number, m: number, d: number) => dayLabel(new Date(y, m, d, 12).toISOString(), NOW);
  expect(label(2026, 11, 24)).toBe('Aujourd\'hui');
  expect(label(2026, 11, 23)).toBe('Hier');
  expect(label(2026, 11, 21)).toBe('Lundi');
  expect(label(2026, 11, 18)).toBe('Vendredi');
  expect(label(2026, 11, 17)).toBe('Jeudi 17 décembre');
  expect(label(2026, 11, 1)).toBe('Mardi 1er décembre');
  expect(label(2025, 11, 3)).toBe('Mercredi 3 décembre 2025');
});

describe('startsNewDay', () => {
  const iso = (d: number, h: number, min = 0) => new Date(2026, 11, d, h, min).toISOString();

  it('au premier message, puis à chaque changement de jour', () => {
    expect(startsNewDay(iso(23, 10), undefined, NOW)).toBe(true);
    expect(startsNewDay(iso(23, 23, 59), iso(23, 0), NOW)).toBe(false);
    expect(startsNewDay(iso(24, 0), iso(23, 23, 59), NOW)).toBe(true);
  });

  it('une horloge en avance ne crée pas deux fois « Aujourd\'hui »', () => {
    expect(startsNewDay(iso(25, 0, 1), iso(24, 9), NOW)).toBe(false);
  });
});
