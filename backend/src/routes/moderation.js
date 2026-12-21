// routes/moderation.js
// Signalement et blocage entre utilisateurs (exigés pour les apps à messages entre utilisateurs).
const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/auth');
const { pool } = require('../models/db');
const logger = require('../services/logger');
const { notifyNewReport } = require('../services/moderationAlerts');

router.use(authenticate);

const REASONS = ['harassment', 'spam', 'illegal', 'other'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DETAILS_MAX = 500;

/**
 * POST /api/moderation/reports
 * Body: { conversationId, reason: 'harassment'|'spam'|'illegal'|'other', details?: string (≤ 500) }
 * Le contenu des messages n'est pas transmis : le serveur ne peut pas le lire.
 * Le signalement est enregistré pour un traitement manuel.
 */
router.post('/reports', async (req, res) => {
  try {
    const { conversationId, reason, details } = req.body || {};
    const userId = req.userId;

    if (typeof conversationId !== 'string' || !UUID_RE.test(conversationId)) {
      return res.status(400).json({ error: 'conversationId invalide' });
    }
    if (!REASONS.includes(reason)) {
      return res.status(400).json({ error: 'Motif de signalement invalide' });
    }
    if (details !== undefined && details !== null &&
        (typeof details !== 'string' || details.length > DETAILS_MAX)) {
      return res.status(400).json({ error: `Précisions : texte de ${DETAILS_MAX} caractères maximum` });
    }

    const { rows } = await pool.query(
      `SELECT participant_a, participant_b FROM conversations
       WHERE id = $1 AND (participant_a = $2 OR participant_b = $2)`,
      [conversationId, userId]
    );
    if (!rows.length) return res.status(403).json({ error: 'Forbidden' });

    const reportedId = rows[0].participant_a === userId ? rows[0].participant_b : rows[0].participant_a;

    const { rows: inserted } = await pool.query(
      `INSERT INTO reports (reporter_id, reported_id, conversation_id, reason, details)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id`,
      [userId, reportedId, conversationId, reason, details || null]
    );

    logger.warn('Report received', { reportId: inserted[0].id, reason });

    // L'alerte ne doit jamais faire échouer le signalement, déjà enregistré
    try {
      await notifyNewReport();
    } catch (err) {
      logger.error('Moderation alert failed', { error: err.message });
    }

    res.status(201).json({ success: true });
  } catch (err) {
    logger.error('moderation/reports error', { error: err.message });
    res.status(500).json({ error: 'Failed to send report' });
  }
});

/**
 * GET /api/moderation/blocks
 * Renvoie les identifiants des contacts bloqués par l'utilisateur.
 */
router.get('/blocks', async (req, res) => {
  try {
    const { rows } = await pool.query(
      'SELECT blocked_id FROM blocks WHERE blocker_id = $1',
      [req.userId]
    );
    res.json({ blockedIds: rows.map(r => r.blocked_id) });
  } catch (err) {
    logger.error('moderation/blocks error', { error: err.message });
    res.status(500).json({ error: 'Failed to load blocks' });
  }
});

/**
 * POST /api/moderation/blocks
 * Body: { userId }. Le blocage ne peut être posé qu'entre deux personnes ayant une conversation.
 */
router.post('/blocks', async (req, res) => {
  try {
    const { userId: targetId } = req.body || {};
    const userId = req.userId;

    if (typeof targetId !== 'string' || !UUID_RE.test(targetId)) {
      return res.status(400).json({ error: 'userId invalide' });
    }
    if (targetId === userId) {
      return res.status(400).json({ error: 'Impossible de se bloquer soi-même' });
    }

    const { rows } = await pool.query(
      `SELECT 1 FROM conversations
       WHERE (participant_a = $1 AND participant_b = $2)
          OR (participant_a = $2 AND participant_b = $1)
       LIMIT 1`,
      [userId, targetId]
    );
    if (!rows.length) return res.status(404).json({ error: 'Conversation introuvable' });

    await pool.query(
      `INSERT INTO blocks (blocker_id, blocked_id) VALUES ($1, $2)
       ON CONFLICT (blocker_id, blocked_id) DO NOTHING`,
      [userId, targetId]
    );
    res.status(201).json({ success: true });
  } catch (err) {
    logger.error('moderation/blocks post error', { error: err.message });
    res.status(500).json({ error: 'Failed to block user' });
  }
});

/**
 * DELETE /api/moderation/blocks/:userId
 */
router.delete('/blocks/:userId', async (req, res) => {
  try {
    const targetId = req.params.userId;
    if (!UUID_RE.test(targetId)) return res.status(400).json({ error: 'userId invalide' });

    await pool.query(
      'DELETE FROM blocks WHERE blocker_id = $1 AND blocked_id = $2',
      [req.userId, targetId]
    );
    res.json({ success: true });
  } catch (err) {
    logger.error('moderation/blocks delete error', { error: err.message });
    res.status(500).json({ error: 'Failed to unblock user' });
  }
});

module.exports = router;
