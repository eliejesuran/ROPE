/**
 * Fusion de la liste de messages affichée.
 *
 * Les clés du Double Ratchet sont à usage unique : si un même message est
 * déchiffré deux fois en parallèle (socket + rechargement), le second essai
 * échoue forcément. Ces fonctions garantissent qu'un texte déjà déchiffré n'est
 * jamais remplacé par un message d'erreur, et qu'une erreur est remplacée dès
 * qu'une version lisible arrive.
 */

export interface ListMessage {
  id: string;
  sent_at: string;
  plaintext?: string;
  error?: boolean;
}

function byDate<T extends ListMessage>(x: T, y: T): number {
  return new Date(x.sent_at).getTime() - new Date(y.sent_at).getTime();
}

/** Ne remplace jamais une version lisible par une version en erreur. */
function pick<T extends ListMessage>(current: T | undefined, incoming: T): T {
  if (current && !current.error && incoming.error) return current;
  return incoming;
}

/**
 * Fusionne une page rechargée dans la liste : les messages hors de la page
 * (arrivées en direct, pages plus anciennes) sont conservés, l'ordre
 * chronologique est rétabli.
 */
export function mergePage<T extends ListMessage>(prev: T[], page: T[]): T[] {
  const prevById = new Map(prev.map(m => [m.id, m]));
  const pageIds  = new Set(page.map(m => m.id));
  return [
    ...page.map(m => pick(prevById.get(m.id), m)),
    ...prev.filter(m => !pageIds.has(m.id)),
  ].sort(byDate);
}

/** Ajoute un message reçu ou confirmé en direct, ou remplace sa version en erreur. */
export function upsertMessage<T extends ListMessage>(prev: T[], incoming: T): T[] {
  const i = prev.findIndex(m => m.id === incoming.id);
  // À sa date : un envoi confirmé après une coupure peut arriver après sa réponse
  if (i === -1) return [...prev, incoming].sort(byDate);
  const chosen = pick(prev[i], incoming);
  if (chosen === prev[i]) return prev;
  const next = prev.slice();
  next[i] = chosen;
  return next;
}

/** Vrai si les deux listes affichent exactement la même chose (évite un re-rendu). */
export function sameList<T extends ListMessage>(a: T[], b: T[]): boolean {
  return a.length === b.length
    && a.every((m, i) => m.id === b[i].id && m.plaintext === b[i].plaintext && m.error === b[i].error);
}
