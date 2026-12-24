// routes/contacts.js
const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/auth');
const crypto = require('crypto');

function deterministicPhoneHash(phone, pepper) {
  return crypto.createHmac('sha256', pepper).update(phone).digest('hex');
}
const { pool } = require('../models/db');
const logger = require('../services/logger');
const { getRedis } = require('../services/redis');

const MATCH_MAX_PER_REQUEST = 250;    // reste sous la limite de 10 ko du corps JSON
const MATCH_MAX_PER_DAY = 5000;
const E164_RE = /^\+[1-9]\d{6,14}$/;

router.use(authenticate);

/**
 * POST /api/contacts/find
 * Body: { phone: "+32471234567" }
 * Finds a user by phone number and creates/returns a conversation.
 * The phone number is hashed before lookup — server never sees it in clear.
 */
router.post('/find', async (req, res) => {
  try {
    const { phone } = req.body;
    if (!phone) return res.status(400).json({ error: 'Phone required' });

    const cleaned = phone.replace(/\s+/g, '').replace(/-/g, '');
    const searchHash = deterministicPhoneHash(cleaned, process.env.SERVER_PEPPER);

    const { rows } = await pool.query(
      `SELECT id, phone_last4, display_name, public_key
       FROM users
       WHERE phone_hash = $1 AND deleted_at IS NULL AND suspended_at IS NULL AND id != $2`,
      [searchHash, req.userId]
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: 'User not found or not registered on ROPE' });
    }
    const found = rows[0];

    // Ensure conversation exists (canonical order to avoid duplicates)
    const [a, b] = [req.userId, found.id].sort();
    const { rows: convRows } = await pool.query(
      `INSERT INTO conversations (participant_a, participant_b)
       VALUES ($1, $2)
       ON CONFLICT (participant_a, participant_b) DO NOTHING
       RETURNING id`,
      [a, b]
    );

    const convId = convRows[0]?.id || (await pool.query(
      'SELECT id FROM conversations WHERE participant_a = $1 AND participant_b = $2',
      [a, b]
    )).rows[0].id;

    res.json({
      user: {
        id: found.id,
        displayName: found.display_name,
        phoneLast4: found.phone_last4,
        publicKey: found.public_key,
      },
      conversationId: convId,
    });
  } catch (err) {
    logger.error('contacts/find error', { error: err.message });
    res.status(500).json({ error: 'Search failed' });
  }
});

/**
 * POST /api/contacts/match
 * Body: { phones: ["+32471234567", ...] } (250 au plus)
 * Synchronisation du carnet d'adresses, à la demande de l'utilisateur : dit
 * lesquels de ces numéros ont un compte. Ni conversation créée, ni numéro
 * enregistré ou journalisé : ils sont hachés en mémoire, puis oubliés.
 *
 * Plafond par compte et par jour : sans lui, un compte pourrait essayer tous
 * les numéros d'un pays pour savoir qui utilise ROPE. Redis indisponible :
 * refus, plutôt qu'une recherche sans limite.
 */
router.post('/match', async (req, res) => {
  try {
    const { phones } = req.body || {};
    if (!Array.isArray(phones) || phones.length > MATCH_MAX_PER_REQUEST
        || !phones.every((p) => typeof p === 'string' && E164_RE.test(p))) {
      return res.status(400).json({
        error: `phones : liste de ${MATCH_MAX_PER_REQUEST} numéros E.164 au plus`,
      });
    }
    if (phones.length === 0) return res.json({ matches: [] });

    let used;
    try {
      const redis = getRedis();
      const key = `contacts:match:${req.userId}`;
      used = await redis.incrBy(key, phones.length);
      if (used === phones.length) await redis.expire(key, 24 * 60 * 60);
    } catch (err) {
      logger.warn('contacts/match : quota indisponible', { error: err.message });
      return res.status(503).json({ error: 'Synchronisation momentanément indisponible.' });
    }
    if (used > MATCH_MAX_PER_DAY) {
      return res.status(429).json({ error: 'Trop de numéros vérifiés aujourd\'hui. Réessayez demain.' });
    }

    const phoneByHash = new Map(
      phones.map((p) => [deterministicPhoneHash(p, process.env.SERVER_PEPPER), p])
    );
    const { rows } = await pool.query(
      `SELECT id, phone_hash, phone_last4, display_name
       FROM users
       WHERE phone_hash = ANY($1) AND deleted_at IS NULL AND suspended_at IS NULL AND id != $2`,
      [[...phoneByHash.keys()], req.userId]
    );

    res.json({
      matches: rows.map((u) => ({
        phone: phoneByHash.get(u.phone_hash),
        id: u.id,
        displayName: u.display_name,
        phoneLast4: u.phone_last4,
      })),
    });
  } catch (err) {
    logger.error('contacts/match error', { error: err.message });
    res.status(500).json({ error: 'Synchronisation impossible' });
  }
});

/**
 * GET /api/contacts/conversations
 * Returns all conversations for the current user.
 * Un contact qui a supprimé son compte reste listé avec contact_deleted = true
 * (nom et numéro déjà anonymisés) : les messages reçus restent sur le téléphone
 * du correspondant, qui doit pouvoir les relire et les supprimer.
 */
router.get('/conversations', async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT c.id as conversation_id,
              u.id as contact_id,
              u.display_name,
              u.phone_last4,
              u.public_key,
              (u.deleted_at IS NOT NULL) AS contact_deleted,
              (SELECT ciphertext FROM messages m
               WHERE m.conversation_id = c.id AND m.deleted_at IS NULL
               ORDER BY sent_at DESC LIMIT 1) as last_ciphertext,
              (SELECT sent_at FROM messages m
               WHERE m.conversation_id = c.id
               ORDER BY sent_at DESC LIMIT 1) as last_message_at
       FROM conversations c
       JOIN users u ON u.id = CASE
         WHEN c.participant_a = $1 THEN c.participant_b
         ELSE c.participant_a
       END
       WHERE (c.participant_a = $1 OR c.participant_b = $1)
       ORDER BY last_message_at DESC NULLS LAST`,
      [req.userId]
    );
    res.json({ conversations: rows });
  } catch (err) {
    logger.error('conversations error', { error: err.message });
    res.status(500).json({ error: 'Failed to fetch conversations' });
  }
});

module.exports = router;
