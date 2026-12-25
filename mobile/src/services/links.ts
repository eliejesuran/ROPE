/**
 * Adresses web dans un message : reconnues à l'affichage seulement. Le message
 * envoyé reste du texte simple, et rien n'est demandé au site avant le toucher.
 *
 * Le texte vient du téléphone d'un autre : seul `http(s)` devient un lien, et
 * le lien est toujours l'adresse que l'on voit.
 */
import { Alert, Linking } from 'react-native';

export interface TextPart {
  text: string;
  url?: string;     // adresse à ouvrir, si ce morceau en est une
}

// Un caractère invisible (\p{Cf}) termine l'adresse : il pourrait la faire lire à l'envers
const ADDRESS_RE = /(?<![\p{L}\p{N}@])(?:https?:\/\/|www\.)[^\s<>"«»“”\p{Cf}\p{Cc}]+/giu;
const DOMAIN_RE = /^[^.]+(?:\.[^.]+)+$/;
const PUNCTUATION = '.,;:!?\'’…]}';

/** « (voir https://a.be/x). » : la ponctuation de la phrase n'est pas dans l'adresse. */
function withoutPunctuation(address: string): string {
  let extra = address.split(')').length - address.split('(').length;   // « ) » jamais ouvertes
  let end = address.length;
  for (; end > 0; end--) {
    const last = address[end - 1];
    if (last === ')' && extra > 0) extra--;
    else if (!PUNCTUATION.includes(last)) break;
  }
  return address.slice(0, end);
}

function urlOf(address: string): string | undefined {
  const [, scheme, host] = /^(https?:\/\/|www\.)([^/?#]*)/i.exec(address)!;
  // « https://banque.be@pirate.com » ouvre pirate.com : laissé en texte
  if (host.includes('@') || !DOMAIN_RE.test(host)) return undefined;
  // Le clavier met une majuscule en début de phrase, Android ne connaît que « https »
  return scheme.toLowerCase() === 'www.'
    ? `https://${address}`
    : scheme.toLowerCase() + address.slice(scheme.length);
}

export function splitLinks(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let done = 0;
  for (const match of text.matchAll(ADDRESS_RE)) {
    const address = withoutPunctuation(match[0]);
    const url = urlOf(address);
    if (!url) continue;
    if (match.index > done) parts.push({ text: text.slice(done, match.index) });
    parts.push({ text: address, url });
    done = match.index + address.length;
  }
  if (done < text.length) parts.push({ text: text.slice(done) });
  return parts;
}

export function hasLink(text: string): boolean {
  return splitLinks(text).some(part => part.url);
}

/** Ouvre une page dans le navigateur ; en cas d'échec, donne l'adresse. */
export async function openLink(url: string): Promise<void> {
  try {
    await Linking.openURL(url);
  } catch {
    Alert.alert('Page indisponible', `Ouvrez cette adresse dans votre navigateur :\n${url}`);
  }
}
