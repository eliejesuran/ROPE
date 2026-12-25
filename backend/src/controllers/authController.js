const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { pool } = require('../models/db');
const { getRedis } = require('../services/redis');
const smsService = require('../services/sms');
const logger = require('../services/logger');
const { reviewCodeFor } = require('../config/env');
const { UserError, isText } = require('../services/validate');
const {
  isPhoneSuspended, SUSPENDED_LOGIN_MESSAGE, SUSPENDED_TOKEN_MESSAGE,
} = require('../services/suspension');
const {
  signToken, readToken, sessionState, closeSessions, OPEN, SUSPENDED,
} = require('../services/session');
const { dropClosedSessions } = require('../services/websocket');

const MAX_ATTEMPTS = 5;              // par code
const CODES_PER_10_MIN = 5;          // par numéro
const CODES_PER_DAY = 10;            // par numéro : borne aussi le nombre d'essais
const REVIEW_CODES_PER_DAY = 20;     // un même compte sert à plusieurs relecteurs
/** SMS par jour, tous numéros confondus : borne la facture si quelqu'un en abuse. */
const smsPerDay = () => Number(process.env.SMS_MAX_PER_DAY) || 500;

// Normalise phone to E.164 format (basic validation)
function normalisePhone(phone) {
  const cleaned = typeof phone === 'string' ? phone.replace(/[\s-]/g, '') : '';
  if (!/^\+[1-9]\d{6,14}$/.test(cleaned)) {
    throw new UserError('Numéro invalide. Commencez par l\'indicatif du pays, par exemple +32 471 23 45 67.');
  }
  return cleaned;
}

// Deterministic hash for phone lookup (SHA-256 + pepper)
// Used for finding existing users — bcrypt is random so can't be used for lookup
function deterministicPhoneHash(phone, pepper) {
  return crypto.createHmac('sha256', pepper).update(phone).digest('hex');
}

// Générateur cryptographique : Math.random n'est pas fait pour des secrets.
function generateOtp() {
  return String(crypto.randomInt(100000, 1000000));
}

/** Connexions temps réel des sessions qui viennent d'être fermées. */
function dropSockets() {
  Promise.resolve().then(dropClosedSessions)
    .catch((err) => logger.error('WebSocket: closing sessions failed', { error: err.message }));
}

/** Refus prévu : son message. Autre erreur : journalisée, texte générique. */
function sendError(res, err, where, fallback) {
  if (err instanceof UserError) return res.status(err.status).json({ error: err.message });
  logger.error(`${where} error`, { error: err.message });
  return res.status(500).json({ error: fallback });
}

/** Compte un usage dans la fenêtre donnée et rend le total. */
async function countIn(key, seconds) {
  const redis = getRedis();
  const count = await redis.incr(key);
  if (count === 1) await redis.expire(key, seconds);
  return count;
}
const DAY = 24 * 60 * 60;

// ── Request OTP ──────────────────────────────────────────────────────────────
exports.requestOtp = async (req, res) => {
  try {
    const { phone } = req.body;
    if (!phone) return res.status(400).json({ error: 'Entrez votre numéro de téléphone.' });

    const normalisedPhone = normalisePhone(phone);
    const phoneHash = deterministicPhoneHash(normalisedPhone, process.env.SERVER_PEPPER);

    // Compte suspendu : aucun code, aucun SMS
    if (await isPhoneSuspended(phoneHash)) {
      return res.status(403).json({ error: SUSPENDED_LOGIN_MESSAGE });
    }

    // Comptes de revue des stores : code fixe, pour ces numéros seulement
    // (REVIEW_ACCOUNTS, voir config/env.js). Sinon : bypass en dev, ou code aléatoire.
    const reviewCode = reviewCodeFor(normalisedPhone);
    const bypass = process.env.OTP_BYPASS_ENABLED === 'true';
    const otp = reviewCode ?? (bypass ? process.env.OTP_BYPASS_CODE : generateOtp());

    // Redis en panne : refus en production, plutôt que des codes sans limite
    try {
      if (await countIn(`otp:ratelimit:${phoneHash}`, 600) > CODES_PER_10_MIN) {
        return res.status(429).json({ error: 'Trop de codes demandés. Réessayez dans 10 minutes.' });
      }
      if (!bypass && await countIn(`otp:day:${phoneHash}`, DAY) > (reviewCode ? REVIEW_CODES_PER_DAY : CODES_PER_DAY)) {
        return res.status(429).json({ error: 'Trop de codes demandés aujourd\'hui. Réessayez demain.' });
      }
      if (!bypass && !reviewCode && await countIn('otp:sms', DAY) > smsPerDay()) {
        logger.error('SMS : plafond du jour atteint (SMS_MAX_PER_DAY)');
        return res.status(503).json({ error: 'Connexion momentanément indisponible. Réessayez plus tard.' });
      }
    } catch (err) {
      logger.warn('Redis rate-limit unavailable', { error: err.message });
      if (!bypass) {
        return res.status(503).json({ error: 'Connexion momentanément indisponible. Réessayez dans un instant.' });
      }
    }

    const codeHash = await bcrypt.hash(otp, 10);
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000); // 5 minutes

    await pool.query(
      `INSERT INTO otp_codes (phone_hash, code_hash, expires_at)
       VALUES ($1, $2, $3)`,
      [phoneHash, codeHash, expiresAt]
    );

    // Send SMS (noop in dev bypass mode). Pas de SMS pour un compte de revue :
    // le relecteur connaît déjà le code.
    if (!reviewCode) await smsService.sendOtp(normalisedPhone, otp);

    logger.info('OTP requested', reviewCode ? { reviewAccount: true } : {});

    res.json({
      success: true,
      expiresIn: 300,
      // In dev mode, return the code directly so you don't need SMS
      // (jamais pour un compte de revue : son code ne doit pas fuiter)
      ...(bypass && !reviewCode && { devCode: otp }),
    });
  } catch (err) {
    sendError(res, err, 'requestOtp', 'Le code n\'a pas pu être envoyé. Réessayez dans un instant.');
  }
};

// ── Verify OTP ───────────────────────────────────────────────────────────────
exports.verifyOtp = async (req, res) => {
  try {
    const { phone, code, publicKey } = req.body;

    if (!phone || !code || !publicKey) {
      return res.status(400).json({ error: 'phone, code and publicKey are required' });
    }
    if (!isText(code) || !isText(publicKey)) {
      return res.status(400).json({ error: 'Demande mal formée' });
    }

    const normalisedPhone = normalisePhone(phone);
    // Deterministic hash: the same phone always maps to the same record
    const phoneHash = deterministicPhoneHash(normalisedPhone, process.env.SERVER_PEPPER);

    // Un code obtenu avant la suspension ne doit pas ouvrir de session
    if (await isPhoneSuspended(phoneHash)) {
      return res.status(403).json({ error: SUSPENDED_LOGIN_MESSAGE });
    }

    // Only THIS phone's codes. Sans le filtre, la requête ramenait les 10 OTP
    // les plus récents de toute la base : dix demandes d'autres numéros
    // pendant les 5 minutes de validité suffisaient à faire échouer un code
    // parfaitement valide.
    // La boucle reste nécessaire : bcrypt ne permet pas de comparer en SQL,
    // et plusieurs codes peuvent coexister si l'utilisateur en redemande un.
    // L'essai est compté AVANT la comparaison, en une requête : des essais
    // envoyés tous ensemble ne passent pas sous le plafond.
    const { rows: otpRows } = await pool.query(
      `UPDATE otp_codes SET attempts = attempts + 1
       WHERE phone_hash = $1 AND expires_at > NOW() AND used = FALSE AND attempts < $2
       RETURNING id, code_hash`,
      [phoneHash, MAX_ATTEMPTS]
    );
    if (otpRows.length === 0) {
      const { rows: spent } = await pool.query(
        'SELECT 1 FROM otp_codes WHERE phone_hash = $1 AND expires_at > NOW() AND used = FALSE LIMIT 1',
        [phoneHash]
      );
      if (spent.length) return res.status(429).json({ error: 'Trop d\'essais. Demandez un nouveau code.' });
    }

    let accepted = false;
    for (const row of otpRows) {
      if (!(await bcrypt.compare(code, row.code_hash))) continue;
      // Un code sert une fois, même présenté deux fois au même instant
      const { rowCount } = await pool.query(
        'UPDATE otp_codes SET used = TRUE WHERE id = $1 AND used = FALSE', [row.id]);
      accepted = rowCount === 1;
      break;
    }
    if (!accepted) {
      return res.status(401).json({ error: 'Ce code est faux ou a expiré.' });
    }

    const phoneLast4 = normalisedPhone.slice(-4);

    // Upsert user
    const { rows: userRows } = await pool.query(
      `INSERT INTO users (phone_hash, phone_last4, public_key)
       VALUES ($1, $2, $3)
       ON CONFLICT (phone_hash) DO UPDATE
         SET public_key = EXCLUDED.public_key,
             last_seen_at = NOW()
       RETURNING id, display_name`,
      [phoneHash, phoneLast4, publicKey]
    );

    const user = userRows[0];
    // Un compte, un téléphone : la session précédente se ferme. Un téléphone
    // perdu ou volé perd l'accès dès que son propriétaire se reconnecte ailleurs
    const token = signToken(user.id, await closeSessions(user.id));
    dropSockets();

    logger.info('User authenticated', { userId: user.id });

    res.json({
      token,
      user: {
        id: user.id,
        displayName: user.display_name,
        phoneLast4,
      },
    });
  } catch (err) {
    sendError(res, err, 'verifyOtp', 'Connexion impossible. Réessayez dans un instant.');
  }
};

// ── Refresh token ─────────────────────────────────────────────────────────────
// Appelé par l'app à chaque lancement : la session dure tant qu'on s'en sert,
// et s'arrête après JWT_EXPIRES_IN (30 jours) sans ouvrir l'app.
exports.refresh = async (req, res) => {
  try {
    const token = req.headers.authorization?.split(' ')[1];
    if (!token) return res.status(401).json({ error: 'No token provided' });

    let session;
    try {
      session = readToken(token);
    } catch {
      return res.status(401).json({ error: 'Invalid token' });
    }

    // Pas de nouveau jeton pour une session fermée, un compte suspendu ou supprimé
    const state = await sessionState(session);
    if (state !== OPEN) {
      return res.status(401).json({ error: state === SUSPENDED ? SUSPENDED_TOKEN_MESSAGE : 'Invalid token' });
    }

    res.json({ token: signToken(session.userId, session.version) });
  } catch (err) {
    sendError(res, err, 'refresh', 'Session non renouvelée');
  }
};

// ── Déconnexion ───────────────────────────────────────────────────────────────
// Le jeton ne vaut plus rien, et le téléphone ne reçoit plus de notifications.
exports.logout = async (req, res) => {
  try {
    await closeSessions(req.userId);
    dropSockets();
    res.json({ success: true });
  } catch (err) {
    sendError(res, err, 'logout', 'Déconnexion impossible. Réessayez dans un instant.');
  }
};
