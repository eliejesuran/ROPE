/**
 * Contenu d'un message : texte, photo, message vocal, avec ou sans citation.
 *
 * Tout voyage dans le texte chiffré de bout en bout, et se range tel quel dans
 * messageStore. Un message de texte simple reste du texte simple, lisible par
 * toutes les versions de l'app. Le reste est du JSON derrière une marque
 * qu'aucun clavier ne produit.
 *
 * Ce qui arrive vient du téléphone d'un autre : chaque champ est vérifié, et un
 * contenu mal formé ou plus récent que cette version devient « unknown ».
 */

const MARK = '\u0001rope1:';

/** Fichier chiffré (mediaFiles.ts) : de quoi le retrouver et l'ouvrir. */
export interface MediaRef {
  id:   string;
  key:  string;    // AES-256, base64 : connue des deux téléphones seulement
  size: number;    // octets, une fois chiffré
}

/** Message auquel on répond. L'extrait sert si l'original n'est plus sur ce téléphone. */
export interface Quote {
  id:   string;
  from: string;    // identifiant de l'auteur du message cité
  text: string;
}

/** Message caché (`hidden`) : à toucher pour le lire, et son contenu n'apparaît nulle part ailleurs. */
export type Content =
  | { kind: 'text'; text: string; quote?: Quote; hidden?: true }
  | { kind: 'photo'; text: string; media: MediaRef; width: number; height: number; quote?: Quote; hidden?: true }
  | { kind: 'voice'; text: ''; media: MediaRef; seconds: number; levels: number[]; quote?: Quote; hidden?: true }
  | { kind: 'unknown'; text: ''; hidden?: undefined };

export const QUOTE_MAX = 140;
/** Hauteur des barres de la forme d'onde : 0 à 9. */
export const LEVEL_MAX = 9;
const LEVELS_MAX = 64;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY_RE  = /^[A-Za-z0-9+/]{43}=$/;          // 32 octets
const UNKNOWN: Content = { kind: 'unknown', text: '' };

// Un message caché voyage comme un genre à part, et non comme une option : une
// app d'avant ignorerait l'option et montrerait tout, elle demande ici une mise à jour.
export function encodeContent(content: Content): string {
  if (content.hidden) {
    const { hidden, ...shown } = content;
    return MARK + JSON.stringify({ kind: 'hidden', content: shown });
  }
  if (content.kind === 'text' && !content.quote && !content.text.startsWith(MARK)) return content.text;
  return MARK + JSON.stringify(content);
}

const isNumber = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;

function readMedia(v: any): MediaRef | null {
  if (!v || !UUID_RE.test(v.id) || !KEY_RE.test(v.key) || !isNumber(v.size, 1, 1e8)) return null;
  return { id: v.id, key: v.key, size: v.size };
}

function readQuote(v: any): Quote | undefined {
  if (!v || typeof v.id !== 'string' || typeof v.from !== 'string' || typeof v.text !== 'string') return undefined;
  return { id: v.id, from: v.from, text: v.text.slice(0, QUOTE_MAX) };
}

export function decodeContent(plaintext: string): Content {
  if (!plaintext.startsWith(MARK)) return { kind: 'text', text: plaintext };
  let v: any;
  try {
    v = JSON.parse(plaintext.slice(MARK.length));
  } catch {
    return UNKNOWN;
  }
  if (v?.kind !== 'hidden') return readContent(v);
  const content = readContent(v.content);
  return content.kind === 'unknown' ? content : { ...content, hidden: true };
}

function readContent(v: any): Content {
  const quote = readQuote(v?.quote);
  const text  = typeof v?.text === 'string' ? v.text : '';
  if (v?.kind === 'text') return { kind: 'text', text, ...(quote && { quote }) };

  const media = readMedia(v?.media);
  if (!media) return UNKNOWN;
  if (v.kind === 'photo' && isNumber(v.width, 1, 20000) && isNumber(v.height, 1, 20000)) {
    return { kind: 'photo', text, media, width: v.width, height: v.height, ...(quote && { quote }) };
  }
  if (v.kind === 'voice' && isNumber(v.seconds, 0, 3600)) {
    const levels = Array.isArray(v.levels)
      ? v.levels.slice(0, LEVELS_MAX).map((l: unknown) => (isNumber(l, 0, LEVEL_MAX) ? Math.round(l) : 0))
      : [];
    return { kind: 'voice', text: '', media, seconds: v.seconds, levels, ...(quote && { quote }) };
  }
  return UNKNOWN;
}

/** Fichier rattaché à un message, d'après son texte rangé. */
export function mediaOf(plaintext: string): MediaRef | null {
  const content = decodeContent(plaintext);
  return 'media' in content ? content.media : null;
}

/** Une ligne pour la liste, une citation ou une recherche. */
export function summary(content: Content): string {
  if (content.hidden) return '🙈 Message caché';
  switch (content.kind) {
    case 'photo':   return content.text ? `📷 ${content.text}` : '📷 Photo';
    case 'voice':   return `🎤 Message vocal (${clock(content.seconds)})`;
    case 'unknown': return 'Message à lire avec une version plus récente de ROPE';
    default:        return content.text;
  }
}

/** 0:07, 1:32 */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * Citation d'un message. Un message éphémère n'est pas recopié : son texte
 * survivrait à son expiration dans la réponse. Un message caché non plus.
 */
export function quoteOf(message: { id: string; sender_id: string; expires_at?: string | null }, content: Content): Quote {
  const line = summary(content).replace(/\s+/g, ' ').trim();
  const text = message.expires_at ? '🔥 Message éphémère'
    : line.length > QUOTE_MAX ? `${[...line].slice(0, QUOTE_MAX / 2).join('')}…` : line;
  return { id: message.id, from: message.sender_id, text };
}
