// routes/account.js
const express = require('express');
const router = express.Router();
const { authenticate, authenticateEvenDeleted } = require('../middleware/auth');
const { dropClosedSessions } = require('../services/websocket');
const { announceChange } = require('../services/groupEvents');
const { forgetUser } = require('../services/groups');
const { pool } = require('../models/db');
const logger = require('../services/logger');

const DISPLAY_NAME_MAX = 30;

// GDPR: full account deletion
router.delete('/', authenticateEvenDeleted, async (req, res) => {
  if (req.accountDeleted) return res.json({ success: true });
  const userId = req.userId;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Erase all messages content
    await client.query(
      `UPDATE messages SET ciphertext = '', iv = '', deleted_at = NOW()
       WHERE sender_id = $1`,
      [userId]
    );

    // Codes OTP liés à l'ancien numéro (le numéro est anonymisé juste après)
    const { rows: userRows } = await client.query(
      'SELECT phone_hash FROM users WHERE id = $1 FOR UPDATE',
      [userId]
    );
    if (userRows[0]) {
      await client.query('DELETE FROM otp_codes WHERE phone_hash = $1', [userRows[0].phone_hash]);
    }

    // Messages reçus : seul l'utilisateur pouvait les déchiffrer, on les supprime du serveur
    await client.query(
      `DELETE FROM messages m
       USING conversations c
       WHERE m.conversation_id = c.id
         AND (c.participant_a = $1 OR c.participant_b = $1)
         AND m.sender_id IS DISTINCT FROM $1`,
      [userId]
    );

    // Photos et messages vocaux en attente, dans les deux sens
    await client.query(
      `DELETE FROM media m
       USING conversations c
       WHERE m.conversation_id = c.id AND (c.participant_a = $1 OR c.participant_b = $1)`,
      [userId]
    );

    // Groupes : ses messages sont effacés, et il n'en est plus membre
    const left = await forgetUser(client, userId);

    // Données de session X3DH (clés publiques d'initialisation) liées au compte
    await client.query(
      `DELETE FROM x3dh_sessions
       WHERE initiator_id = $1
          OR conversation_id IN (
            SELECT id FROM conversations WHERE participant_a = $1 OR participant_b = $1
          )`,
      [userId]
    );

    // Clés publiques et prékeys (les clés privées ne quittent jamais l'appareil)
    await client.query('DELETE FROM one_time_prekeys WHERE user_id = $1', [userId]);
    await client.query('DELETE FROM device_keys WHERE user_id = $1', [userId]);

    // Jetons de notification push
    await client.query('DELETE FROM device_tokens WHERE user_id = $1', [userId]);

    // Blocages dans les deux sens
    await client.query('DELETE FROM blocks WHERE blocker_id = $1 OR blocked_id = $1', [userId]);

    // Signalements déposés par l'utilisateur : auteur anonymisé, le signalement reste pour la modération
    await client.query('UPDATE reports SET reporter_id = NULL WHERE reporter_id = $1', [userId]);

    // Soft-delete user (keeps foreign key integrity, phone hash anonymised)
    await client.query(
      `UPDATE users SET
         phone_hash = 'DELETED_' || id,
         phone_last4 = '****',
         display_name = NULL,
         public_key = '',
         deleted_at = NOW()
       WHERE id = $1`,
      [userId]
    );

    await client.query('COMMIT');
    logger.info('User account deleted (GDPR)', { userId });
    Promise.resolve().then(dropClosedSessions)
      .catch((err) => logger.error('WebSocket: closing sessions failed', { error: err.message }));
    announceChange(left);
    res.json({ success: true, message: 'Your account and all data have been permanently deleted.' });
  } catch (err) {
    await client.query('ROLLBACK');
    logger.error('Account deletion failed', { error: err.message });
    res.status(500).json({ error: 'Suppression impossible. Réessayez dans un instant.' });
  } finally {
    client.release();
  }
});

// Tout le reste demande un compte actif
router.use(authenticate);

// GDPR Art. 20 — data export (metadata only, content is E2E encrypted)
router.get('/export', async (req, res) => {
  const userId = req.userId;
  try {
    const { rows: userRows } = await pool.query(
      'SELECT id, phone_last4, display_name, created_at FROM users WHERE id = $1 AND deleted_at IS NULL',
      [userId]
    );
    if (userRows.length === 0) return res.status(404).json({ error: 'User not found' });
    const u = userRows[0];

    const { rows: convRows } = await pool.query(
      `SELECT c.id, c.created_at AS started_at,
              other.phone_last4 AS contact_last4,
              other.display_name AS contact_display_name,
              COUNT(m.id) FILTER (WHERE m.deleted_at IS NULL) AS message_count
       FROM conversations c
       JOIN users other ON other.id = CASE WHEN c.participant_a = $1 THEN c.participant_b ELSE c.participant_a END
       LEFT JOIN messages m ON m.conversation_id = c.id
       WHERE (c.participant_a = $1 OR c.participant_b = $1)
       GROUP BY c.id, c.created_at, other.phone_last4, other.display_name
       ORDER BY c.created_at`,
      [userId]
    );

    const { rows: groupRows } = await pool.query(
      `SELECT gm.group_id, gm.is_admin, gm.muted, gm.joined_at,
              (SELECT COUNT(*)::int FROM group_members x WHERE x.group_id = gm.group_id) AS members,
              (SELECT COUNT(*)::int FROM group_messages m WHERE m.group_id = gm.group_id AND m.sender_id = $1) AS sent
       FROM group_members gm WHERE gm.user_id = $1 ORDER BY gm.joined_at`,
      [userId]
    );

    res.json({
      exportedAt: new Date().toISOString(),
      user: {
        id: u.id,
        phoneLast4: u.phone_last4,
        displayName: u.display_name,
        createdAt: u.created_at,
      },
      conversations: convRows.map(c => ({
        id: c.id,
        contactLast4: c.contact_last4,
        contactDisplayName: c.contact_display_name,
        startedAt: c.started_at,
        messageCount: parseInt(c.message_count),
      })),
      // Leur nom et les descriptions sont chiffrés : le serveur ne les connaît pas
      groups: groupRows.map(g => ({
        id: g.group_id,
        joinedAt: g.joined_at,
        admin: g.is_admin,
        muted: g.muted,
        memberCount: g.members,
        messagesSentLast30Days: g.sent,
      })),
      note: 'Les messages sont chiffrés de bout en bout — le serveur ne conserve jamais le contenu en clair.',
    });
  } catch (err) {
    logger.error('account/export error', { error: err.message });
    res.status(500).json({ error: 'Export impossible. Réessayez dans un instant.' });
  }
});

// Nom affiché aux contacts, facultatif : null l'efface
router.patch('/display-name', async (req, res) => {
  try {
    const { displayName } = req.body || {};
    // Caractères de contrôle et marques de sens d'écriture (qui permettent
    // d'afficher un autre nom que celui saisi) retirés
    const clean = displayName === null ? null : String(displayName ?? '')
      .replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ' ')
      // Espaces invisibles (le liant des emoji composés, U+200D, est gardé)
      .replace(/[\u200b\u2060-\u2064\ufeff\u115f\u1160\u3164\uffa0]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (clean !== null && (typeof displayName !== 'string' || !/[\p{L}\p{N}\p{P}\p{S}]/u.test(clean)
        || [...clean].length > DISPLAY_NAME_MAX)) {
      return res.status(400).json({ error: `Le nom doit compter de 1 à ${DISPLAY_NAME_MAX} caractères` });
    }
    await pool.query('UPDATE users SET display_name = $1 WHERE id = $2', [clean, req.userId]);
    res.json({ success: true, displayName: clean });
  } catch (err) {
    logger.error('display-name error', { error: err.message });
    res.status(500).json({ error: 'Nom non enregistré' });
  }
});

module.exports = router;
