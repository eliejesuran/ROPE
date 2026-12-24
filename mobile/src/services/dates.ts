const DAY_MS = 24 * 60 * 60 * 1000;

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** Date courte d'une liste : 14:05, hier, lun., 03/12 ou 03/12/2025. */
export function shortDate(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const days = Math.round((startOfDay(now) - startOfDay(d)) / DAY_MS);
  if (days <= 0) return d.toLocaleTimeString('fr-BE', { hour: '2-digit', minute: '2-digit' });
  if (days === 1) return 'hier';
  if (days < 7) return d.toLocaleDateString('fr-BE', { weekday: 'short' });
  return d.toLocaleDateString('fr-BE', {
    day: '2-digit', month: '2-digit',
    ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
}

/** Jour d'un message, comparable ; une horloge en avance reste « aujourd'hui ». */
function dayOf(iso: string, now: Date): number {
  return Math.min(startOfDay(new Date(iso)), startOfDay(now));
}

/** Vrai si un message ouvre un nouveau jour dans la conversation. */
export function startsNewDay(iso: string, previousIso: string | undefined, now = new Date()): boolean {
  return previousIso === undefined || dayOf(iso, now) !== dayOf(previousIso, now);
}

/** Séparateur de jour : Aujourd'hui, Hier, Lundi, Jeudi 3 décembre, Mercredi 3 décembre 2025. */
export function dayLabel(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const days = Math.round((startOfDay(now) - startOfDay(d)) / DAY_MS);
  if (days <= 0) return 'Aujourd\'hui';
  if (days === 1) return 'Hier';
  const label = d.toLocaleDateString('fr-BE', {
    weekday: 'long',
    ...(days < 7 ? {} : { day: 'numeric', month: 'long' }),
    ...(d.getFullYear() === now.getFullYear() || days < 7 ? {} : { year: 'numeric' }),
  }).replace(/ 1 /, ' 1er ');
  return label.charAt(0).toUpperCase() + label.slice(1);
}
