/**
 * Configuration d'exécution : lecture et vérification des variables d'environnement.
 *
 * En production (NODE_ENV=production), checkEnv() liste les réglages dangereux
 * ou manquants et index.js refuse de démarrer s'il y en a. Le but : qu'un
 * oubli (bypass OTP actif, secret de dev, SMS non configuré) bloque le
 * déploiement au lieu de passer en silence.
 */

const E164 = /^\+[1-9]\d{6,14}$/;
const MIN_SECRET_LENGTH = 64; // openssl rand -hex 32 → 64 caractères
const DEV_MARKERS = ['dev_', 'test_', 'change', 'xxxx'];
const WEAK_CODES = new Set([
  '000000', '111111', '222222', '333333', '444444', '555555',
  '666666', '777777', '888888', '999999', '123456', '654321',
]);

// ── Origines CORS ──────────────────────────────────────────────────────────────
// L'app mobile n'envoie pas d'en-tête Origin : la liste ne concerne que les
// navigateurs. Non défini (dev) → toutes les origines.
function allowedOrigins(env = process.env) {
  const raw = (env.ALLOWED_ORIGINS || '').trim();
  if (!raw) return '*';
  return raw.split(',').map((o) => o.trim()).filter(Boolean);
}

// ── Proxy de confiance ─────────────────────────────────────────────────────────
// Derrière Caddy, l'IP du client n'arrive que dans X-Forwarded-For. TRUST_PROXY
// est le nombre de proxys devant l'app (1 pour Caddy). Non défini : aucun
// en-tête n'est cru, sinon n'importe qui choisirait son IP et contournerait
// le rate-limit.
function trustProxy(env = process.env) {
  const raw = (env.TRUST_PROXY || '').trim();
  if (!raw) return undefined;
  return /^\d+$/.test(raw) ? Number(raw) : raw;
}

// ── SSL PostgreSQL ─────────────────────────────────────────────────────────────
// DATABASE_SSL=disable : base sur la même machine, réseau Docker interne.
// DATABASE_SSL=require : SSL avec vérification du certificat (base managée).
// Non défini : SSL vérifié en production, pas de SSL ailleurs.
function databaseSsl(env = process.env) {
  const mode = (env.DATABASE_SSL || '').trim().toLowerCase();
  if (mode === 'disable') return false;
  if (mode === 'require') return { rejectUnauthorized: true };
  return env.NODE_ENV === 'production' ? { rejectUnauthorized: true } : false;
}

// ── Comptes de revue (App Store / Google Play) ────────────────────────────────
// Les relecteurs ne reçoivent pas de SMS. REVIEW_ACCOUNTS donne un code fixe à
// une liste fermée de numéros, et à eux seuls :
//   REVIEW_ACCOUNTS=+32470000001:482915,+32470000002:739104
// Vide ou absent : aucun compte de revue. À vider dès l'approbation.
function parseReviewAccounts(raw) {
  const accounts = new Map();
  const value = (raw || '').trim();
  if (!value) return accounts;

  for (const entry of value.split(',')) {
    const [phone, code, ...rest] = entry.trim().split(':');
    if (rest.length || !phone || !code) {
      throw new Error('REVIEW_ACCOUNTS : entrée invalide (format +numéro:code)');   // jamais l'entrée : ce texte est journalisé
    }
    if (!E164.test(phone)) {
      throw new Error('REVIEW_ACCOUNTS : numéro au format E.164 attendu (ex. +32470000001)');
    }
    if (!/^\d{6}$/.test(code)) {
      throw new Error('REVIEW_ACCOUNTS : le code doit faire exactement 6 chiffres');
    }
    accounts.set(phone, code);
  }
  return accounts;
}

// ── Alertes de modération ─────────────────────────────────────────────────────
// Numéros des personnes prévenues (notification push sur leur app ROPE) à chaque
// signalement, et chaque matin s'il en reste à traiter :
//   MODERATION_ALERT_PHONES=+32470000001,+33600000002
function parseModeratorPhones(raw) {
  const value = (raw || '').trim();
  if (!value) return [];
  return value.split(',').map((p) => p.trim()).map((phone) => {
    if (!E164.test(phone)) {
      throw new Error('MODERATION_ALERT_PHONES : numéros au format E.164 séparés par des virgules (ex. +32470000001)');
    }
    return phone;
  });
}

// ── Expéditeur des SMS, par pays ──────────────────────────────────────────────
// Chaque pays impose ses règles : « ROPE » passe en France ou en Allemagne, mais
// la Belgique refuse les expéditeurs alphanumériques et exige un numéro.
//   SMS_SENDERS=+32:32460000001,+33:ROPE
// La liste vaut aussi liste des pays ouverts : aucun SMS ne part ailleurs, ce qui
// limite la fraude aux SMS surtaxés. Règles par pays :
// https://www.infobip.com/docs/sms/sms-coverage-and-connectivity
// Non défini : expéditeur « ROPE » vers tous les pays.
const DEFAULT_SMS_SENDER = 'ROPE';

/** Fournisseur des SMS : SMSBOX dès que sa clé est là, sinon Infobip. */
function smsProvider(env = process.env) {
  return (env.SMSBOX_API_KEY || '').trim() ? 'smsbox' : 'infobip';
}

function parseSmsSenders(raw) {
  const senders = new Map();
  const value = (raw || '').trim();
  if (!value) return senders;

  for (const entry of value.split(',')) {
    const [prefix, sender, ...rest] = entry.trim().split(':');
    if (rest.length || !/^\+[1-9]\d{0,6}$/.test(prefix || '')) {
      throw new Error(`SMS_SENDERS : entrée invalide « ${entry.trim()} » (format +indicatif:expéditeur)`);
    }
    // Un nom (3 à 11 lettres et chiffres) ou un numéro (chiffres seuls, sans +)
    const isNumber = /^\d{4,15}$/.test(sender || '');
    const isName = /^(?=.*[A-Za-z])[A-Za-z0-9]{3,11}$/.test(sender || '');
    if (!isNumber && !isName) {
      throw new Error(`SMS_SENDERS : expéditeur invalide pour ${prefix} (nom de 3 à 11 lettres et chiffres, ou numéro sans +)`);
    }
    senders.set(prefix, sender);
  }
  return senders;
}

/** Expéditeur à utiliser pour ce numéro, ou null si le pays n'est pas ouvert. */
function smsSenderFor(phone, env = process.env) {
  let senders;
  try {
    senders = parseSmsSenders(env.SMS_SENDERS);
  } catch {
    return null; // configuration invalide : déjà signalée au démarrage
  }
  if (senders.size === 0) return DEFAULT_SMS_SENDER;

  // Le préfixe le plus long l'emporte (+3246 avant +32)
  const prefix = [...senders.keys()]
    .filter((p) => phone.startsWith(p))
    .sort((a, b) => b.length - a.length)[0];
  return prefix ? senders.get(prefix) : null;
}

/** Numéros des modérateurs ; configuration invalide (déjà signalée au démarrage) : aucun. */
function moderatorPhones(env = process.env) {
  try {
    return parseModeratorPhones(env.MODERATION_ALERT_PHONES);
  } catch {
    return [];
  }
}

/** Code fixe du numéro s'il s'agit d'un compte de revue, sinon null. */
function reviewCodeFor(phone, env = process.env) {
  try {
    return parseReviewAccounts(env.REVIEW_ACCOUNTS).get(phone) ?? null;
  } catch {
    return null; // configuration invalide : déjà signalée au démarrage
  }
}

// ── Vérification au démarrage ─────────────────────────────────────────────────
function checkSecret(name, value, errors) {
  if (!value) {
    errors.push(`${name} manquant`);
    return;
  }
  if (value.length < MIN_SECRET_LENGTH) {
    errors.push(`${name} trop court (${value.length} caractères, ${MIN_SECRET_LENGTH} minimum : openssl rand -hex 32)`);
  }
  const lower = value.toLowerCase();
  if (DEV_MARKERS.some((m) => lower.includes(m))) {
    errors.push(`${name} ressemble à une valeur de développement`);
  }
}

/**
 * Renvoie { errors, warnings }. Les erreurs empêchent le démarrage.
 * Hors production, seul le format des listes (REVIEW_ACCOUNTS, SMS_SENDERS...) est vérifié.
 */
function checkEnv(env = process.env) {
  const errors = [];
  const warnings = [];

  let reviewAccounts = new Map();
  try {
    reviewAccounts = parseReviewAccounts(env.REVIEW_ACCOUNTS);
  } catch (err) {
    errors.push(err.message);
  }

  let moderators = [];
  try {
    moderators = parseModeratorPhones(env.MODERATION_ALERT_PHONES);
  } catch (err) {
    errors.push(err.message);
  }

  let smsSenders = new Map();
  try {
    smsSenders = parseSmsSenders(env.SMS_SENDERS);
  } catch (err) {
    errors.push(err.message);
  }

  if (env.NODE_ENV !== 'production') return { errors, warnings };

  if (env.OTP_BYPASS_ENABLED === 'true') {
    errors.push('OTP_BYPASS_ENABLED=true : interdit en production (n\'importe qui pourrait se connecter à n\'importe quel numéro)');
  }

  checkSecret('JWT_SECRET', env.JWT_SECRET, errors);
  checkSecret('SERVER_PEPPER', env.SERVER_PEPPER, errors);
  if (env.JWT_SECRET && env.JWT_SECRET === env.SERVER_PEPPER) {
    errors.push('JWT_SECRET et SERVER_PEPPER doivent être différents');
  }

  if (!env.DATABASE_URL) errors.push('DATABASE_URL manquant');
  if (!env.REDIS_URL) errors.push('REDIS_URL manquant');

  const provider = smsProvider(env);
  if (provider === 'infobip') {
    if (!env.INFOBIP_API_KEY) errors.push('INFOBIP_API_KEY manquant (et pas de SMSBOX_API_KEY) : aucun SMS ne partirait');
    if (!/^https:\/\//.test(env.INFOBIP_BASE_URL || '')) {
      errors.push('INFOBIP_BASE_URL manquant ou pas en https://');
    }
  }

  if (smsSenders.size === 0 && provider === 'smsbox') {
    // Crédits prépayés : sans liste, un robot les viderait vers des numéros surtaxés
    errors.push('SMS_SENDERS manquant : avec SMSBOX, la liste des pays ouverts est obligatoire (ex. +32:ROPE)');
  } else if (smsSenders.size === 0) {
    warnings.push('SMS_SENDERS vide : SMS envoyés vers tous les pays, avec l\'expéditeur « ROPE » (refusé en Belgique)');
  }
  for (const [prefix, sender] of smsSenders) {
    // SMSBOX impose son numéro court : l'expéditeur belge n'y sert à rien
    if (provider === 'infobip' && prefix.startsWith('+32') && !/^\d+$/.test(sender)) {
      warnings.push('SMS_SENDERS : la Belgique (+32) n\'accepte pas les expéditeurs alphanumériques, un numéro est nécessaire');
    }
  }

  if (env.SMS_MAX_PER_DAY && !/^[1-9]\d*$/.test(env.SMS_MAX_PER_DAY)) {
    errors.push('SMS_MAX_PER_DAY : nombre entier attendu (ex. 500)');
  }

  const origins = allowedOrigins(env);
  if (origins === '*') {
    errors.push('ALLOWED_ORIGINS manquant (ex. https://ropeapp.eu)');
  } else if (origins.some((o) => !/^https:\/\/[^*\s]+$/.test(o))) {
    errors.push('ALLOWED_ORIGINS : uniquement des origines https://, sans joker');
  }

  if (trustProxy(env) === undefined) {
    errors.push('TRUST_PROXY manquant (1 derrière Caddy) : sans lui, tous les clients partagent la même IP et le même rate-limit');
  }

  for (const [phone, code] of reviewAccounts) {
    if (WEAK_CODES.has(code)) {
      errors.push(`REVIEW_ACCOUNTS : code trop simple pour le numéro se terminant par ${phone.slice(-4)}`);
    }
  }
  if (reviewAccounts.size > 0) {
    warnings.push(`${reviewAccounts.size} compte(s) de revue actif(s) : vider REVIEW_ACCOUNTS après l'approbation des stores`);
  }

  if (moderators.length === 0) {
    warnings.push('MODERATION_ALERT_PHONES vide : aucun signalement ne déclenche d\'alerte (lire deploy/reports.sh chaque jour)');
  }

  if (databaseSsl(env) === false) {
    warnings.push('SSL PostgreSQL désactivé : acceptable seulement si la base tourne sur la même machine (réseau Docker interne)');
  }

  return { errors, warnings };
}

module.exports = {
  allowedOrigins,
  trustProxy,
  databaseSsl,
  parseReviewAccounts,
  reviewCodeFor,
  smsProvider,
  parseSmsSenders,
  smsSenderFor,
  parseModeratorPhones,
  moderatorPhones,
  checkEnv,
};
