/**
 * Numéros au format international (E.164), le seul que le serveur accepte.
 * Un carnet d'adresses contient surtout des numéros nationaux (« 0471 23 45 67 ») :
 * ils sont complétés avec l'indicatif du numéro de l'utilisateur.
 */

// Indicatifs à 1 et 2 chiffres (plan UIT E.164). Tous les autres en ont 3.
const SHORT_CODES = new Set([
  '1', '7',
  '20', '27', '30', '31', '32', '33', '34', '36', '39', '40', '41', '43', '44', '45', '46', '47',
  '48', '49', '51', '52', '53', '54', '55', '56', '57', '58', '60', '61', '62', '63', '64', '65',
  '66', '81', '82', '84', '86', '90', '91', '92', '93', '94', '95', '98',
]);

const E164 = /^\+[1-9]\d{6,14}$/;

/** « +32471234567 » → « 32 » */
export function callingCode(e164: string): string | null {
  if (!E164.test(e164)) return null;
  const digits = e164.slice(1);
  for (const n of [1, 2]) {
    if (SHORT_CODES.has(digits.slice(0, n))) return digits.slice(0, n);
  }
  return digits.slice(0, 3);
}

/** Numéro E.164, ou null s'il n'est pas exploitable (numéro court, texte…). */
export function toE164(raw: string, ownPhone: string | null): string | null {
  const main = raw.split(/[a-z#*,;]/i)[0];      // « 02 123 45 67 ext. 12 »
  // « +44 (0)20… » : ce zéro ne se compose pas depuis l'étranger
  const international = /^\s*(\+|00)/.test(main);
  let n = (international ? main.replace(/\(0\)/g, '') : main).replace(/[^\d+]/g, '');
  if (n.startsWith('00')) n = `+${n.slice(2)}`;

  if (!n.startsWith('+')) {
    const code = ownPhone ? callingCode(ownPhone) : null;
    if (!code) return null;
    // Numéro national : au moins 8 chiffres, sinon c'est un numéro court (112, 1722…)
    if (n.length < 8) return null;
    // Amérique du Nord : « 1 415 555 0132 » porte déjà l'indicatif
    if (code === '1' && n.length === 11 && n.startsWith('1')) return `+${n}`;
    // Le 0 initial disparaît à l'international, sauf en Italie
    n = `+${code}${code === '39' ? n : n.replace(/^0/, '')}`;
  }
  return E164.test(n) ? n : null;
}
