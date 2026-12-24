/**
 * Champ de saisie : empêche un message envoyé d'y réapparaître.
 *
 * iOS valide une correction automatique en attente APRÈS que le champ a été
 * vidé : il renvoie alors le texte entier (mot corrigé compris) par
 * onChangeText, et le message déjà parti revient dans le champ. Ce retour est
 * reconnu ici et ignoré ; le TextInput, contrôlé, se remet alors à vide.
 */

const ECHO_WINDOW_MS = 700;

/** « Bonjour à tousse » → { head: 'Bonjour à', last: 'tousse' } */
function splitLastWord(text: string): { head: string; last: string } {
  const m = /^([\s\S]*?)\s*(\S*)$/.exec(text)!;
  return { head: m[1], last: m[2] };
}

function firstLetter(word: string): string {
  return word.normalize('NFD').charAt(0).toLowerCase();
}

/** La correction automatique ne touche que le dernier mot, et garde son initiale. */
function isAutocorrected(text: string, sent: string): boolean {
  const a = splitLastWord(text);
  const b = splitLastWord(sent);
  return a.head === b.head && a.last.length > 1 && firstLetter(a.last) === firstLetter(b.last);
}

export interface EchoGuard {
  /** À appeler quand le champ est vidé parce que `text` part. */
  sent(text: string): void;
  /** Vrai si ce changement est le message envoyé qui revient, pas une frappe. */
  isEcho(text: string): boolean;
}

export function createEchoGuard(now: () => number = Date.now): EchoGuard {
  let last: { text: string; at: number } | null = null;
  return {
    sent(text) {
      // Une seule lettre : impossible à distinguer d'une nouvelle frappe
      last = text.length > 1 ? { text, at: now() } : null;
    },
    isEcho(text) {
      if (!last || now() - last.at > ECHO_WINDOW_MS) return false;
      const t = text.trim();
      if (t === '') return false;
      if (t === last.text || isAutocorrected(t, last.text)) return true;
      last = null;   // l'utilisateur écrit déjà autre chose
      return false;
    },
  };
}
