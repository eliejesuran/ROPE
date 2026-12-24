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
