/**
 * Champ de saisie : un message envoyé part une fois, avec son dernier mot corrigé.
 *
 * iOS valide une correction automatique en attente APRÈS que le champ a été
 * vidé : il renvoie alors le texte entier (mot corrigé compris) par
 * onChangeText. Pris pour une frappe, ce retour remet le message déjà parti
 * dans le champ, et l'utilisateur l'envoie une seconde fois. Il est donc
 * reconnu ici, ignoré par le champ (contrôlé, il se remet à vide), et c'est la
 * version corrigée qui part : elle arrive en quelques millisecondes, on
 * l'attend un court instant avant de chiffrer.
 */

/** Temps laissé à iOS pour rendre le texte corrigé avant l'envoi. */
export const SETTLE_MS = 150;
/** Un retour peut arriver bien plus tard si le téléphone est occupé. */
const ECHO_WINDOW_MS = 1500;

/** Tout sauf le dernier mot, le seul que la correction touche. */
function withoutLastWord(text: string): string {
  return /^([\s\S]*?)\S*$/.exec(text)![1];
}

function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(
        row[j] + 1,
        next[j - 1] + 1,
        row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    row = next;
  }
  return row[b.length];
}

/** « demzin » → « demain », « parceque » → « parce que », « nonjour » → « bonjour » */
function isSimilar(word: string, sent: string): boolean {
  if (Math.abs(word.length - sent.length) > 3) return false;
  return editDistance(word.toLowerCase(), sent.toLowerCase()) <= Math.max(1, Math.floor(sent.length / 3));
}

/**
 * Champ déjà vidé, iOS ne sait plus que le mot ouvrait la phrase : « Ok » lui
 * revient en « ik », pas « Ik ». La majuscule tapée est rendue, sauf aux mots
 * qui ont la leur ailleurs (« iPhone »).
 */
function keepCapital(word: string, sent: string): string {
  const lost = /^\p{Lu}/u.test(sent) && word === word.toLowerCase();
  return lost ? word.charAt(0).toUpperCase() + word.slice(1) : word;
}

export interface EchoGuard {
  /**
   * À appeler quand le champ est vidé parce que `text` part. Rend le texte à
   * envoyer : corrigé si iOS l'a corrigé à temps, sinon `text`.
   */
  sent(text: string): Promise<string>;
  /** Vrai si ce changement est le message envoyé qui revient, pas une frappe. */
  isEcho(text: string): boolean;
}

export function createEchoGuard(now: () => number = Date.now): EchoGuard {
  let last: { text: string; at: number; resolve: (text: string) => void } | null = null;
  return {
    sent(text) {
      last?.resolve(last.text);
      last = null;
      // Une seule lettre : impossible à distinguer d'une nouvelle frappe
      if (text.length < 2) return Promise.resolve(text);
      return new Promise(resolve => {
        const timer = setTimeout(() => resolve(text), SETTLE_MS);
        last = { text, at: now(), resolve: t => { clearTimeout(timer); resolve(t); } };
      });
    },
    isEcho(text) {
      if (!last) return false;
      const elapsed = now() - last.at;
      if (elapsed > ECHO_WINDOW_MS) return false;
      const t = text.trim();
      if (t === '') return false;
      if (t === last.text) return true;
      const head = withoutLastWord(last.text);
      const echo = t.length > 1 && t.startsWith(head) && (
        // Aussitôt après l'envoi, personne n'a pu écrire tout un mot : même un
        // raccourci très différent (« jsp » → « je ne sais pas ») vient d'iOS
        elapsed <= SETTLE_MS || isSimilar(t.slice(head.length), last.text.slice(head.length))
      );
      if (echo) {
        last.resolve(head + keepCapital(t.slice(head.length), last.text.slice(head.length)));
        return true;
      }
      last.resolve(last.text);
      last = null;   // l'utilisateur écrit déjà autre chose
      return false;
    },
  };
}
