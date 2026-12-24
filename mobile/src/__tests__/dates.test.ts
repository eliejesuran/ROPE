import { shortDate } from '../services/dates';

const NOW = new Date(2026, 11, 24, 9, 30);
const at = (...a: [number, number, number, number, number]) => shortDate(new Date(...a).toISOString(), NOW);

it('dates de la liste des conversations', () => {
  expect(at(2026, 11, 24, 8, 5)).toBe('08:05');
  expect(at(2026, 11, 23, 23, 59)).toBe('hier');
  expect(at(2026, 11, 21, 12, 0)).toMatch(/^lun/);
  expect(at(2026, 11, 3, 12, 0)).toBe('03/12');
  expect(at(2025, 11, 3, 12, 0)).toBe('03/12/2025');
});
