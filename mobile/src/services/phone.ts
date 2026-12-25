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

// Indicatif selon la région du téléphone (Europe, Amérique du Nord, et les autres
// pays ouverts). Absents, car leur préfixe national n'est pas un simple 0 : Hongrie
// (06), Lituanie (8). Absents aussi : les pays à numéros de 7 chiffres ou moins.
const REGIONS: Record<string, string> = {
  BE: '32', FR: '33', LU: '352', NL: '31', DE: '49', AT: '43', CH: '41', LI: '423', MC: '377',
  ES: '34', PT: '351', IT: '39', GR: '30', CY: '357', MT: '356', GB: '44', IE: '353',
  DK: '45', SE: '46', NO: '47', FI: '358', IS: '354', EE: '372', LV: '371',
  PL: '48', CZ: '420', SK: '421', SI: '386', HR: '385', RO: '40', BG: '359',
  US: '1', CA: '1',
  IL: '972', IN: '91', BH: '973', MO: '853',
};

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

/** « fr_BE », « fr-BE », « zh-Hans_CN@calendar=… » → région, ou null */
export function regionOf(locale: string): string | null {
  return /[_-]([A-Z]{2})(?![A-Za-z])/.exec(locale)?.[1] ?? null;
}

/** Numéro E.164, ou null s'il n'est pas exploitable (numéro court, texte…). */
export function toE164(raw: string, ownPhone: string | null): string | null {
  return complete(raw, ownPhone ? callingCode(ownPhone) : null);
}

/** À la connexion : le numéro de l'utilisateur n'est pas encore connu, sa région si. */
export function toE164In(raw: string, region: string | null): string | null {
  return complete(raw, (region && REGIONS[region]) || null);
}

function complete(raw: string, code: string | null): string | null {
  const main = raw.split(/[a-z#*,;]/i)[0];      // « 02 123 45 67 ext. 12 »
  // « +44 (0)20… » : ce zéro ne se compose pas depuis l'étranger
  const international = /^\s*(\+|00)/.test(main);
  let n = (international ? main.replace(/\(0\)/g, '') : main).replace(/[^\d+]/g, '');
  if (n.startsWith('00')) n = `+${n.slice(2)}`;

  if (!n.startsWith('+')) {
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
