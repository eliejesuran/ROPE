// routes/moderation.js
// Signalement et blocage entre utilisateurs (exigés pour les apps à messages entre utilisateurs).
const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/auth');
const { pool } = require('../models/db');
const logger = require('../services/logger');
const { notifyNewReport } = require('../services/moderationAlerts');
const { otherParticipant } = require('../services/delivery');
const { isUuid, isText } = require('../services/validate');
const { consume } = require('../services/quota');
const { isMember, wasThere, shareGroup } = require('../services/groups');

router.use(authenticate);

const REASONS = ['harassment', 'spam', 'illegal', 'other'];
const DETAILS_MAX = 500;
const REPORTS_MAX_PER_DAY = 20;   // par compte : chacun prévient les modérateurs

/**
 * POST /api/moderation/reports
 * Body: { conversationId, reason: 'harassment'|'spam'|'illegal'|'other', details?: string (≤ 500) }
 * Dans un groupe : { groupId, userId? } à la place de conversationId. Sans userId, tout le groupe est visé.
 * Le contenu des messages n'est pas transmis : le serveur ne peut pas le lire.
 * Le signalement est enregistré pour un traitement manuel.
 */
router.post('/reports', async (req, res) => {
  try {
    const { conversationId, groupId, userId: memberId, reason, details } = req.body || {};
    const userId = req.userId;

    const inGroup = groupId !== undefined;
    if (inGroup ? !isUuid(groupId) || (memberId != null && !isUuid(memberId)) : !isUuid(conversationId)) {
      return res.status(400).json({ error: inGroup ? 'Groupe invalide' : 'conversationId invalide' });
    }
    if (!REASONS.includes(reason)) {
      return res.status(400).json({ error: 'Motif de signalement invalide' });
    }
    if (details !== undefined && details !== null && details !== '' &&
        (!isText(details) || details.length > DETAILS_MAX)) {
      return res.status(400).json({ error: `Précisions : texte de ${DETAILS_MAX} caractères maximum` });
    }

    let reportedId = null;
    if (inGroup) {
      if (!(await isMember(groupId, userId)) || (memberId && !(await wasThere(groupId, memberId)))) {
        return res.status(403).json({ error: 'Signalement impossible depuis ce groupe. Écrivez à support@ropeapp.eu.' });
      }
      reportedId = memberId ?? null;
    } else {
      reportedId = await otherParticipant(conversationId, userId);
      if (!reportedId) return res.status(403).json({ error: 'Forbidden' });
    }

    // Redis en panne : le signalement passe
    const used = await consume(`reports:${userId}`).catch(() => 0);
    if (used > REPORTS_MAX_PER_DAY) {
      return res.status(429).json({ error: 'Trop de signalements aujourd\'hui. Écrivez à support@ropeapp.eu.' });
    }

    const { rows: inserted } = await pool.query(
      `INSERT INTO reports (reporter_id, reported_id, conversation_id, group_id, reason, details)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id`,
      [userId, reportedId, inGroup ? null : conversationId, inGroup ? groupId : null, reason, details || null]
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
    res.status(500).json({ error: 'Signalement non envoyé. Réessayez dans un instant.' });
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
 * Body: { userId }. Entre deux personnes ayant une conversation, ou un groupe en commun. Dans un
 * groupe, celui qui bloque ne reçoit plus les messages de l'autre (services/groups.js).
 */
router.post('/blocks', async (req, res) => {
  try {
    const { userId: targetId } = req.body || {};
    const userId = req.userId;

    if (!isUuid(targetId)) {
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
    if (!rows.length && !(await shareGroup(userId, targetId))) {
      return res.status(404).json({ error: 'Conversation introuvable' });
    }

    await pool.query(
      `INSERT INTO blocks (blocker_id, blocked_id) VALUES ($1, $2)
       ON CONFLICT (blocker_id, blocked_id) DO NOTHING`,
      [userId, targetId]
    );
    res.status(201).json({ success: true });
  } catch (err) {
    logger.error('moderation/blocks post error', { error: err.message });
    res.status(500).json({ error: 'Blocage impossible. Réessayez dans un instant.' });
  }
});

/**
 * DELETE /api/moderation/blocks/:userId
 */
router.delete('/blocks/:userId', async (req, res) => {
  try {
    const targetId = req.params.userId;
    if (!isUuid(targetId)) return res.status(400).json({ error: 'userId invalide' });

    await pool.query(
      'DELETE FROM blocks WHERE blocker_id = $1 AND blocked_id = $2',
      [req.userId, targetId]
    );
    res.json({ success: true });
  } catch (err) {
    logger.error('moderation/blocks delete error', { error: err.message });
    res.status(500).json({ error: 'Déblocage impossible. Réessayez dans un instant.' });
  }
});

module.exports = router;
