/**
 * Pure unit tests — no DB, no network.
 * Vérification de la configuration de production (config/env.js).
 */
const {
  allowedOrigins,
  trustProxy,
  databaseSsl,
  parseReviewAccounts,
  reviewCodeFor,
  parseModeratorPhones,
  moderatorPhones,
  parseSmsSenders,
  smsSenderFor,
  checkEnv,
} = require('../config/env');

const SECRET_A = 'a'.repeat(32) + 'b'.repeat(32);
const SECRET_B = 'c'.repeat(32) + 'd'.repeat(32);

/** Une configuration de production complète et valide. */
function prodEnv(overrides = {}) {
  return {
    NODE_ENV: 'production',
    JWT_SECRET: SECRET_A,
    SERVER_PEPPER: SECRET_B,
    DATABASE_URL: 'postgresql://rope_user:pw@postgres:5432/rope_db',
    DATABASE_SSL: 'disable',
    REDIS_URL: 'redis://redis:6379',
    OTP_BYPASS_ENABLED: 'false',
    INFOBIP_BASE_URL: 'https://example.api.infobip.com',
    INFOBIP_API_KEY: 'key',
    ALLOWED_ORIGINS: 'https://ropeapp.eu',
    TRUST_PROXY: '1',
    ...overrides,
  };
}

describe('checkEnv — production', () => {
  it('accepte une configuration complète', () => {
    expect(checkEnv(prodEnv()).errors).toEqual([]);
  });

  it('refuse le bypass OTP', () => {
    const { errors } = checkEnv(prodEnv({ OTP_BYPASS_ENABLED: 'true' }));
    expect(errors.join()).toMatch(/OTP_BYPASS_ENABLED/);
  });

  it('refuse les secrets de développement du docker-compose', () => {
    const { errors } = checkEnv(prodEnv({
      JWT_SECRET: 'dev_jwt_secret_change_in_production_min64chars_xxxxx',
      SERVER_PEPPER: 'dev_pepper_change_in_production_xxxxx',
    }));
    expect(errors.join()).toMatch(/JWT_SECRET/);
    expect(errors.join()).toMatch(/SERVER_PEPPER/);
  });

  it('refuse un secret trop court ou absent', () => {
    expect(checkEnv(prodEnv({ JWT_SECRET: 'f'.repeat(40) })).errors.join()).toMatch(/trop court/);
    expect(checkEnv(prodEnv({ SERVER_PEPPER: '' })).errors.join()).toMatch(/SERVER_PEPPER manquant/);
  });

  it('refuse le même secret pour JWT et pepper', () => {
    const { errors } = checkEnv(prodEnv({ SERVER_PEPPER: SECRET_A }));
    expect(errors.join()).toMatch(/différents/);
  });

  it('exige la configuration SMS', () => {
    const { errors } = checkEnv(prodEnv({ INFOBIP_API_KEY: '', INFOBIP_BASE_URL: 'http://insecure' }));
    expect(errors.join()).toMatch(/INFOBIP_API_KEY/);
    expect(errors.join()).toMatch(/INFOBIP_BASE_URL/);
  });

  it('exige des origines https sans joker', () => {
    expect(checkEnv(prodEnv({ ALLOWED_ORIGINS: '' })).errors.join()).toMatch(/ALLOWED_ORIGINS manquant/);
    expect(checkEnv(prodEnv({ ALLOWED_ORIGINS: '*' })).errors.join()).toMatch(/ALLOWED_ORIGINS/);
    expect(checkEnv(prodEnv({ ALLOWED_ORIGINS: 'http://ropeapp.eu' })).errors.join()).toMatch(/ALLOWED_ORIGINS/);
  });

  it('exige TRUST_PROXY', () => {
    expect(checkEnv(prodEnv({ TRUST_PROXY: '' })).errors.join()).toMatch(/TRUST_PROXY/);
  });

  it('exige base de données et Redis', () => {
    const { errors } = checkEnv(prodEnv({ DATABASE_URL: '', REDIS_URL: '' }));
    expect(errors.join()).toMatch(/DATABASE_URL/);
    expect(errors.join()).toMatch(/REDIS_URL/);
  });

  it('refuse un code de revue trop simple, sans écrire le numéro en entier', () => {
    const { errors } = checkEnv(prodEnv({ REVIEW_ACCOUNTS: '+32470000001:123456' }));
    expect(errors.join()).toMatch(/trop simple/);
    expect(errors.join()).not.toContain('+32470000001');
  });

  it('avertit quand des comptes de revue sont actifs ou que le SSL est désactivé', () => {
    const { errors, warnings } = checkEnv(prodEnv({ REVIEW_ACCOUNTS: '+32470000001:482915' }));
    expect(errors).toEqual([]);
    expect(warnings.join()).toMatch(/revue/);
    expect(warnings.join()).toMatch(/SSL/);
  });
});

describe('checkEnv — hors production', () => {
  it('ne bloque pas le développement (bypass, secrets de dev)', () => {
    const { errors } = checkEnv({
      NODE_ENV: 'development',
      OTP_BYPASS_ENABLED: 'true',
      JWT_SECRET: 'dev_jwt_secret',
    });
    expect(errors).toEqual([]);
  });

  it('signale quand même un REVIEW_ACCOUNTS mal formé', () => {
    const { errors } = checkEnv({ NODE_ENV: 'development', REVIEW_ACCOUNTS: '0470000001:482915' });
    expect(errors.join()).toMatch(/E\.164/);
  });
});

describe('parseReviewAccounts / reviewCodeFor', () => {
  it('lit plusieurs comptes', () => {
    const accounts = parseReviewAccounts(' +32470000001:482915 , +33612345678:739104 ');
    expect(accounts.get('+32470000001')).toBe('482915');
    expect(accounts.get('+33612345678')).toBe('739104');
  });

  it('vide ou absent : aucun compte', () => {
    expect(parseReviewAccounts('').size).toBe(0);
    expect(parseReviewAccounts(undefined).size).toBe(0);
  });

  it('rejette les entrées mal formées', () => {
    expect(() => parseReviewAccounts('+32470000001')).toThrow(/format/);
    expect(() => parseReviewAccounts('+32470000001:12345')).toThrow(/6 chiffres/);
    expect(() => parseReviewAccounts('+32470000001:48291a')).toThrow(/6 chiffres/);
    expect(() => parseReviewAccounts('+32470000001:482915:x')).toThrow(/format/);
  });

  it('ne donne le code qu\'aux numéros de la liste', () => {
    const env = { REVIEW_ACCOUNTS: '+32470000001:482915' };
    expect(reviewCodeFor('+32470000001', env)).toBe('482915');
    expect(reviewCodeFor('+32470000002', env)).toBeNull();
    expect(reviewCodeFor('+32470000001', {})).toBeNull();
  });

  it('configuration invalide : aucun compte de revue plutôt qu\'une erreur', () => {
    expect(reviewCodeFor('+32470000001', { REVIEW_ACCOUNTS: 'n\'importe quoi' })).toBeNull();
  });
});

describe('allowedOrigins / trustProxy / databaseSsl', () => {
  it('origines : * par défaut, sinon liste nettoyée', () => {
    expect(allowedOrigins({})).toBe('*');
    expect(allowedOrigins({ ALLOWED_ORIGINS: 'https://ropeapp.eu, https://www.ropeapp.eu' }))
      .toEqual(['https://ropeapp.eu', 'https://www.ropeapp.eu']);
  });

  it('proxy : nombre de sauts, valeur Express, ou rien', () => {
    expect(trustProxy({ TRUST_PROXY: '1' })).toBe(1);
    expect(trustProxy({ TRUST_PROXY: 'loopback' })).toBe('loopback');
    expect(trustProxy({})).toBeUndefined();
  });

  it('SSL : vérifié par défaut en production, désactivable, absent en dev', () => {
    expect(databaseSsl({ NODE_ENV: 'production' })).toEqual({ rejectUnauthorized: true });
    expect(databaseSsl({ NODE_ENV: 'production', DATABASE_SSL: 'disable' })).toBe(false);
    expect(databaseSsl({ NODE_ENV: 'development', DATABASE_SSL: 'require' })).toEqual({ rejectUnauthorized: true });
    expect(databaseSsl({ NODE_ENV: 'development' })).toBe(false);
  });
});

describe('MODERATION_ALERT_PHONES', () => {
  it('lit une liste de numéros E.164', () => {
    expect(parseModeratorPhones(' +32470000001, +33600000002 ')).toEqual(['+32470000001', '+33600000002']);
    expect(parseModeratorPhones('')).toEqual([]);
    expect(parseModeratorPhones(undefined)).toEqual([]);
  });

  it('refuse un numéro mal formé, au démarrage comme à l\'usage', () => {
    expect(() => parseModeratorPhones('+32470000001,0470000002')).toThrow(/E\.164/);
    expect(checkEnv({ MODERATION_ALERT_PHONES: '0470' }).errors.join()).toMatch(/MODERATION_ALERT_PHONES/);
    expect(moderatorPhones({ MODERATION_ALERT_PHONES: '0470' })).toEqual([]);
  });

  it('prévient en production quand personne n\'est alerté', () => {
    expect(checkEnv(prodEnv()).warnings.join()).toMatch(/MODERATION_ALERT_PHONES/);
    const { errors, warnings } = checkEnv(prodEnv({ MODERATION_ALERT_PHONES: '+32470000001' }));
    expect(errors).toEqual([]);
    expect(warnings.join()).not.toMatch(/MODERATION_ALERT_PHONES/);
  });
});

describe('SMS_SENDERS', () => {
  it('lit les expéditeurs, noms et numéros', () => {
    expect([...parseSmsSenders(' +32:32460000001, +33:ROPE ')]).toEqual([['+32', '32460000001'], ['+33', 'ROPE']]);
    expect(parseSmsSenders('').size).toBe(0);
  });

  it('refuse un format invalide', () => {
    for (const raw of ['32:ROPE', '+32', '+32:', '+32:RO', '+32:NOM TROP LONG', '+32:+32460000001', '+32:a:b']) {
      expect(() => parseSmsSenders(raw)).toThrow(/SMS_SENDERS/);
    }
    expect(checkEnv(prodEnv({ SMS_SENDERS: 'ROPE' })).errors.join()).toMatch(/SMS_SENDERS/);
  });

  it('choisit le préfixe le plus long, rien pour un pays fermé', () => {
    const env = { SMS_SENDERS: '+32:32460000001,+3246:8810,+33:ROPE' };
    expect(smsSenderFor('+32470000001', env)).toBe('32460000001');
    expect(smsSenderFor('+32460000009', env)).toBe('8810');
    expect(smsSenderFor('+491700000000', env)).toBeNull();
    expect(smsSenderFor('+491700000000', {})).toBe('ROPE');
    expect(smsSenderFor('+32470000001', { SMS_SENDERS: 'invalide' })).toBeNull();
  });

  it('avertit si la liste est vide ou si la Belgique a un nom', () => {
    expect(checkEnv(prodEnv()).warnings.join()).toMatch(/SMS_SENDERS vide/);
    expect(checkEnv(prodEnv({ SMS_SENDERS: '+32:ROPE' })).warnings.join()).toMatch(/Belgique/);
    const ok = checkEnv(prodEnv({ SMS_SENDERS: '+32:32460000001,+33:ROPE' }));
    expect(ok.errors).toEqual([]);
    expect(ok.warnings.join()).not.toMatch(/SMS_SENDERS/);
  });
});

describe('SMSBOX', () => {
  const smsbox = (overrides = {}) => prodEnv({
    SMSBOX_API_KEY: 'cle', INFOBIP_API_KEY: '', INFOBIP_BASE_URL: '', SMS_SENDERS: '+32:ROPE', ...overrides,
  });

  it('suffit à lui seul : Infobip n\'est plus exigé, « ROPE » est admis pour la Belgique', () => {
    const { errors, warnings } = checkEnv(smsbox());
    expect(errors).toEqual([]);
    expect(warnings.join()).not.toMatch(/SMS_SENDERS/);
  });

  it('exige la liste des pays ouverts', () => {
    expect(checkEnv(smsbox({ SMS_SENDERS: '' })).errors.join()).toMatch(/SMS_SENDERS manquant/);
  });

  it('ni SMSBOX ni Infobip : démarrage refusé (clé faite d\'espaces comprise)', () => {
    expect(checkEnv(smsbox({ SMSBOX_API_KEY: '  ' })).errors.join()).toMatch(/SMSBOX_API_KEY/);
  });
});
