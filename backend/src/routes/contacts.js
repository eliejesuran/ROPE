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
const { consume } = require('../services/quota');
const { UNREAD_SQL } = require('../services/unread');

const FIND_MAX_PER_DAY = 100;
const MATCH_MAX_PER_REQUEST = 250;    // reste sous la limite de 10 ko du corps JSON
const MATCH_MAX_PER_DAY = 5000;
const E164_RE = /^\+[1-9]\d{6,14}$/;

router.use(authenticate);

/**
 * POST /api/contacts/find
 * Body: { phone: "+32471234567" }
 * Finds a user by phone number and creates/returns a conversation.
 * The phone number is hashed before lookup — server never sees it in clear.
 *
 * Même plafond quotidien que /match, pour la même raison. La conversation
 * n'apparaît chez l'autre qu'au premier message : être « essayé » par un
 * inconnu ne laisse rien dans sa liste.
 */
router.post('/find', async (req, res) => {
  try {
    const { phone } = req.body;
    const cleaned = typeof phone === 'string' ? phone.replace(/[\s-]/g, '') : '';
    if (!E164_RE.test(cleaned)) return res.status(400).json({ error: 'Numéro de téléphone invalide' });

    let used;
    try {
      used = await consume(`contacts:find:${req.userId}`);
    } catch (err) {
      logger.warn('contacts/find : quota indisponible', { error: err.message });
      return res.status(503).json({ error: 'Recherche momentanément indisponible.' });
    }
    if (used > FIND_MAX_PER_DAY) {
      return res.status(429).json({ error: 'Trop de numéros recherchés aujourd\'hui. Réessayez demain.' });
    }

    const searchHash = deterministicPhoneHash(cleaned, process.env.SERVER_PEPPER);

    const { rows } = await pool.query(
      `SELECT id, phone_last4, display_name, public_key
       FROM users
       WHERE phone_hash = $1 AND deleted_at IS NULL AND suspended_at IS NULL AND id != $2`,
      [searchHash, req.userId]
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: 'Ce numéro n\'est pas inscrit sur ROPE.' });
    }
    const found = rows[0];

    // Ensure conversation exists (canonical order to avoid duplicates)
    const [a, b] = [req.userId, found.id].sort();
    const { rows: convRows } = await pool.query(
      `INSERT INTO conversations (participant_a, participant_b, created_by)
       VALUES ($1, $2, $3)
       ON CONFLICT (participant_a, participant_b) DO UPDATE
         SET created_by = CASE WHEN conversations.created_by = $3 THEN conversations.created_by END
       RETURNING id`,
      [a, b, req.userId]
    );

    res.json({
      user: {
        id: found.id,
        displayName: found.display_name,
        phoneLast4: found.phone_last4,
        publicKey: found.public_key,
      },
      conversationId: convRows[0].id,
    });
  } catch (err) {
    logger.error('contacts/find error', { error: err.message });
    res.status(500).json({ error: 'Recherche impossible. Réessayez dans un instant.' });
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
      used = await consume(`contacts:match:${req.userId}`, phones.length);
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
 * unread_count : messages reçus et pas encore lus (services/unread.js).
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
               ORDER BY sent_at DESC LIMIT 1) as last_message_at,
              (SELECT COUNT(*)::int FROM messages m
               WHERE m.conversation_id = c.id AND m.sender_id <> $1 AND ${UNREAD_SQL}) as unread_count
       FROM conversations c
       JOIN users u ON u.id = CASE
         WHEN c.participant_a = $1 THEN c.participant_b
         ELSE c.participant_a
       END
       WHERE (c.participant_a = $1 OR c.participant_b = $1)
         AND (c.created_by IS NULL OR c.created_by = $1
              OR EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id))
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
