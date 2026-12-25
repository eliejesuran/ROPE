import { LEVEL_MAX } from './content';

/** Barres de la forme d'onde affichée sous un message vocal. */
export const BARS = 32;

/** Volume du micro (décibels, 0 = saturation) en hauteur de barre. */
export function levelFromDb(db: number | undefined): number {
  if (db === undefined || !Number.isFinite(db)) return 0;
  const FLOOR = -50;                          // en dessous : le bruit de la pièce
  const share = (Math.min(0, Math.max(FLOOR, db)) - FLOOR) / -FLOOR;
  return Math.round(share * LEVEL_MAX);
}

/** Ramène un enregistrement de n'importe quelle durée au même nombre de barres. */
export function resample(levels: number[], bars = BARS): number[] {
  if (levels.length === 0) return Array(bars).fill(0);
  return Array.from({ length: bars }, (_, i) => {
    const from = Math.floor((i * levels.length) / bars);
    const to = Math.max(from + 1, Math.floor(((i + 1) * levels.length) / bars));
    return Math.max(...levels.slice(from, to));
  });
}
