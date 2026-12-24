const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');
const { pool } = require('../models/db');
const { getRedis } = require('../services/redis');
const smsService = require('../services/sms');
const logger = require('../services/logger');
const { reviewCodeFor } = require('../config/env');
const { UserError, isText } = require('../services/validate');
const {
  isSuspended, isPhoneSuspended, SUSPENDED_LOGIN_MESSAGE, SUSPENDED_TOKEN_MESSAGE,
} = require('../services/suspension');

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

/** Refus prévu : son message. Autre erreur : journalisée, texte générique. */
function sendError(res, err, where, fallback) {
  if (err instanceof UserError) return res.status(err.status).json({ error: err.message });
  logger.error(`${where} error`, { error: err.message });
  return res.status(500).json({ error: fallback });
}

function signToken(userId) {
  return jwt.sign(
    { sub: userId },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || '30d' }
  );
}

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

    // Rate limit: 5 OTP requests per phone per 10 minutes (fail-open if Redis unavailable)
    try {
      const redis = getRedis();
      const rateLimitKey = `otp:ratelimit:${phoneHash}`;
      const count = await redis.incr(rateLimitKey);
      if (count === 1) await redis.expire(rateLimitKey, 600);
      if (count > 5) {
        return res.status(429).json({ error: 'Trop de codes demandés. Réessayez dans 10 minutes.' });
      }
    } catch (err) {
      logger.warn('Redis rate-limit unavailable', { error: err.message });
    }

    // Comptes de revue des stores : code fixe, pour ces numéros seulement
    // (REVIEW_ACCOUNTS, voir config/env.js). Sinon : bypass en dev, ou code aléatoire.
    const reviewCode = reviewCodeFor(normalisedPhone);
    const bypass = process.env.OTP_BYPASS_ENABLED === 'true';
    const otp = reviewCode ?? (bypass ? process.env.OTP_BYPASS_CODE : generateOtp());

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

    logger.info('OTP requested', {
      phoneLast4: normalisedPhone.slice(-4),
      ...(reviewCode && { reviewAccount: true }),
    });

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
    const { rows: otpRows } = await pool.query(
      `SELECT id, code_hash, attempts
       FROM otp_codes
       WHERE phone_hash = $1 AND expires_at > NOW() AND used = FALSE
       ORDER BY created_at DESC
       LIMIT 10`,
      [phoneHash]
    );

    let validOtp = null;
    for (const row of otpRows) {
      if (row.attempts >= 5) {
        return res.status(429).json({ error: 'Trop d\'essais. Demandez un nouveau code.' });
      }
      if (await bcrypt.compare(code, row.code_hash)) {
        validOtp = row;
        break;
      }
      await pool.query(
        'UPDATE otp_codes SET attempts = attempts + 1 WHERE id = $1',
        [row.id]
      );
    }

    if (!validOtp) {
      return res.status(401).json({ error: 'Ce code est faux ou a expiré.' });
    }

    // Mark OTP as used
    await pool.query('UPDATE otp_codes SET used = TRUE WHERE id = $1', [validOtp.id]);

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
    const token = signToken(user.id);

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

    let decoded;
    try {
      decoded = jwt.verify(token, process.env.JWT_SECRET);
    } catch {
      return res.status(401).json({ error: 'Invalid token' });
    }

    // Pas de nouveau jeton pour un compte suspendu ou supprimé
    if (await isSuspended(decoded.sub)) {
      return res.status(401).json({ error: SUSPENDED_TOKEN_MESSAGE });
    }
    const { rows } = await pool.query(
      'SELECT 1 FROM users WHERE id = $1 AND deleted_at IS NULL', [decoded.sub]);
    if (rows.length === 0) return res.status(401).json({ error: 'Invalid token' });

    res.json({ token: signToken(decoded.sub) });
  } catch (err) {
    sendError(res, err, 'refresh', 'Session non renouvelée');
  }
};
