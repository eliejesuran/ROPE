import { callingCode, toE164 } from '../services/phone';

const BE = '+32471234567';

describe('indicatif d\'un numéro', () => {
  it.each([
    [BE, '32'], ['+14155550132', '1'], ['+352621123456', '352'], ['+33612345678', '33'], ['+79161234567', '7'],
  ])('%s → %s', (phone, code) => expect(callingCode(phone)).toBe(code));
  it('null pour un numéro invalide', () => expect(callingCode('0471')).toBeNull());
});

describe('numéros d\'un carnet d\'adresses', () => {
  it.each([
    ['0471 23 45 67', BE],
    ['0471/23.45.67', BE],
    ['+32 471 23 45 67', BE],
    ['0032 471 23 45 67', BE],
    ['+32 (0)471 23 45 67', BE],
    ['+33 6 12 34 56 78', '+33612345678'],
    ['02 123 45 67 ext. 12', '+3221234567'],
    ['\u202A+32 471 23 45 67\u202C', BE],          // marques invisibles d'iOS
  ])('%s → %s (numéro belge)', (raw, expected) => expect(toE164(raw, BE)).toBe(expected));

  it('applique les règles du pays de l\'utilisateur', () => {
    expect(toE164('621 123 456', '+352621000000')).toBe('+352621123456');     // pas de 0 au Luxembourg
    expect(toE164('06 1234 5678', '+390612340000')).toBe('+390612345678');    // 0 gardé en Italie
    expect(toE164('(415) 555-0132', '+14155550100')).toBe('+14155550132');
    expect(toE164('1 415 555 0132', '+14155550100')).toBe('+14155550132');
  });

  it.each(['112', '1722', '', 'Maman', '*100#', '+32 47'])('écarte « %s »', (raw) => {
    expect(toE164(raw, BE)).toBeNull();
  });

  it('sans son propre numéro, seuls les numéros internationaux passent', () => {
    expect(toE164('0471 23 45 67', null)).toBeNull();
    expect(toE164('+32 471 23 45 67', null)).toBe(BE);
  });
});
