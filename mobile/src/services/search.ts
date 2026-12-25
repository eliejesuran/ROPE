/**
 * Recherche dans les messages déjà déchiffrés sur ce téléphone. Tout se passe
 * ici : le serveur ne connaît ni les textes ni ce qui est cherché.
 */

/** Sans majuscules ni accents : « ete » trouve « Été », « coeur » trouve « cœur ». */
export function fold(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/œ/g, 'oe')
    .replace(/æ/g, 'ae')
    .replace(/[\u2018\u2019]/g, '\'')      // apostrophes posées par le clavier d'iOS
    .replace(/[\u00a0\u202f]/g, ' ');      // espaces insécables
}

interface Searchable {
  plaintext?: string;
  error?: boolean;
}

// Un texte n'est mis à plat qu'une fois, pas à chaque lettre tapée
const folded = new WeakMap<object, string>();
function foldedText(message: Searchable): string {
  let text = folded.get(message);
  if (text === undefined) {
    text = fold(message.plaintext ?? '');
    folded.set(message, text);
  }
  return text;
}

/** Messages lisibles contenant la recherche, du plus récent au plus ancien. */
export function searchMessages<T extends Searchable>(messages: T[], query: string): T[] {
  const wanted = fold(query.trim());
  if (!wanted) return [];
  return messages
    .filter(m => !m.error && m.plaintext !== undefined && foldedText(m).includes(wanted))
    .reverse();
}

const LEAD = 30;   // caractères gardés avant le mot trouvé

/** Extrait qui montre le mot trouvé, même au milieu d'un long message. */
export function excerpt(text: string, query: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const at = fold(flat).indexOf(fold(query.trim()));
  if (at <= LEAD) return flat;
  // Couper sur une espace : ni un mot, ni un emoji en deux
  const start = flat.lastIndexOf(' ', at - LEAD) + 1;
  return start === 0 ? flat : `…${flat.slice(start)}`;
}
