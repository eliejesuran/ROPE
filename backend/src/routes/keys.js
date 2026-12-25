const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/auth');
const { pool } = require('../models/db');
const logger = require('../services/logger');
const { consume } = require('../services/quota');
const { isUuid, isId, isText, uuidParam } = require('../services/validate');

const OPK_MAX_PER_UPLOAD = 100;
const OPK_MAX_STORED = 200;    // par compte : l'app en garde une dizaine
const OPK_MAX_PER_PAIR = 5;   // par jour : une conversation en demande une, plus une par réinstallation

router.use(authenticate);
router.param('userId', uuidParam);
router.param('conversationId', uuidParam);

const isOptionalId = (value) => value == null || isId(value);

/**
 * Les clés à usage unique sont en nombre limité : sans plafond, un contact
 * pourrait vider celles d'un autre. Au-delà, la session s'établit sans elle
 * (prévu par X3DH). Redis indisponible : on sert la clé.
 */
async function mayTakeOneTimeKey(callerId, targetId) {
  try {
    return await consume(`opk:${callerId}:${targetId}`) <= OPK_MAX_PER_PAIR;
  } catch (err) {
    logger.warn('keys/bundle : quota indisponible', { error: err.message });
    return true;
  }
}

async function haveConversation(a, b) {
  const { rows } = await pool.query(
    `SELECT 1 FROM conversations
     WHERE (participant_a = $1 AND participant_b = $2) OR (participant_a = $2 AND participant_b = $1)`,
    [a, b]
  );
  return rows.length > 0;
}

// ── Upload key bundle ─────────────────────────────────────────────────────────
router.put('/bundle', async (req, res) => {
  try {
    const { ikPub, ikSigningPub, spkPub, spkSig, spkId, oneTimePreKeys } = req.body;
    if (!ikPub || !ikSigningPub || !spkPub || !spkSig || spkId === undefined) {
      return res.status(400).json({ error: 'ikPub, ikSigningPub, spkPub, spkSig, spkId required' });
    }
    const opks = oneTimePreKeys ?? [];
    if (![ikPub, ikSigningPub, spkPub, spkSig].every(isText) || !isId(spkId)
        || !Array.isArray(opks) || opks.length > OPK_MAX_PER_UPLOAD
        || !opks.every((k) => isId(k?.id) && isText(k?.pub))) {
      return res.status(400).json({ error: 'Clés mal formées' });
    }

    // A new identity key means the device was reinstalled or the account
    // changed hands: every stored OPK and pending X3DH init references private
    // keys that no longer exist — consuming them would silently derive a wrong
    // session key. Invalidate them all.
    const { rows: prevRows } = await pool.query(
      'SELECT ik_pub FROM device_keys WHERE user_id = $1',
      [req.userId]
    );
    if (prevRows.length > 0 && prevRows[0].ik_pub !== ikPub) {
      await pool.query('DELETE FROM one_time_prekeys WHERE user_id = $1', [req.userId]);
      await pool.query(
        `DELETE FROM x3dh_sessions WHERE conversation_id IN (
           SELECT id FROM conversations WHERE participant_a = $1 OR participant_b = $1
         )`,
        [req.userId]
      );
      logger.info('Identity key changed — invalidated OPKs and pending X3DH inits', { userId: req.userId });
    }

    await pool.query(
      `INSERT INTO device_keys (user_id, ik_pub, ik_signing_pub, spk_pub, spk_sig, spk_id)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (user_id) DO UPDATE SET
         ik_pub = EXCLUDED.ik_pub, ik_signing_pub = EXCLUDED.ik_signing_pub,
         spk_pub = EXCLUDED.spk_pub, spk_sig = EXCLUDED.spk_sig,
         spk_id = EXCLUDED.spk_id, updated_at = NOW(),
         spk_created_at = CASE
           WHEN device_keys.spk_id IS DISTINCT FROM EXCLUDED.spk_id THEN NOW()
           ELSE device_keys.spk_created_at
         END`,
      [req.userId, ikPub, ikSigningPub, spkPub, spkSig, spkId]
    );

    const { rows: [stored] } = await pool.query(
      'SELECT COUNT(*)::int AS n FROM one_time_prekeys WHERE user_id = $1', [req.userId]);
    if (opks.length > 0 && stored.n + opks.length <= OPK_MAX_STORED) {
      const values = opks.map((_, i) => `($1, $${2 + i * 2}, $${3 + i * 2})`).join(', ');
      const params = [req.userId];
      opks.forEach(({ id, pub }) => params.push(id, pub));
      await pool.query(
        `INSERT INTO one_time_prekeys (user_id, key_id, opk_pub) VALUES ${values} ON CONFLICT DO NOTHING`,
        params
      );
    }

    res.json({ success: true });
  } catch (err) {
    logger.error('keys/bundle upload error', { error: err.message });
    res.status(500).json({ error: 'Failed to upload key bundle' });
  }
});

// ── Fetch a contact's current identity key (NO OPK consumption) ──────────────
// Used to detect identity changes (reinstall / new device): the client
// compares this against the IK pinned at session establishment and resets
// the session when they differ.
// Réservé, comme les clés, à ceux qui ont une conversation avec ce compte.
router.get('/identity/:userId', async (req, res) => {
  try {
    if (req.params.userId !== req.userId && !(await haveConversation(req.userId, req.params.userId))) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    const { rows } = await pool.query(
      'SELECT ik_pub FROM device_keys WHERE user_id = $1',
      [req.params.userId]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'No key bundle for this user' });
    res.json({ userId: req.params.userId, ikPub: rows[0].ik_pub });
  } catch (err) {
    logger.error('keys/identity fetch error', { error: err.message });
    res.status(500).json({ error: 'Failed to fetch identity key' });
  }
});

// ── Fetch key bundle for a contact (consumes one OPK) ────────────────────────
// Réservé à ceux qui ont une conversation avec ce compte.
router.get('/bundle/:userId', async (req, res) => {
  try {
    const { userId } = req.params;

    if (!(await haveConversation(req.userId, userId))) return res.status(403).json({ error: 'Forbidden' });

    const { rows: keyRows } = await pool.query(
      'SELECT ik_pub, ik_signing_pub, spk_pub, spk_sig, spk_id FROM device_keys WHERE user_id = $1',
      [userId]
    );
    if (keyRows.length === 0) return res.status(404).json({ error: 'No key bundle for this user' });

    // Atomically consume one OPK
    let opk = null;
    if (await mayTakeOneTimeKey(req.userId, userId)) {
      const { rows } = await pool.query(
        `DELETE FROM one_time_prekeys
         WHERE id = (SELECT id FROM one_time_prekeys WHERE user_id = $1 ORDER BY key_id LIMIT 1)
         RETURNING key_id, opk_pub`,
        [userId]
      );
      if (rows.length > 0) opk = { id: rows[0].key_id, pub: rows[0].opk_pub };
    }

    const k = keyRows[0];
    res.json({
      userId,
      ikPub: k.ik_pub,
      ikSigningPub: k.ik_signing_pub,
      spkPub: k.spk_pub,
      spkSig: k.spk_sig,
      spkId: k.spk_id,
      opk,
    });
  } catch (err) {
    logger.error('keys/bundle fetch error', { error: err.message });
    res.status(500).json({ error: 'Failed to fetch key bundle' });
  }
});

// ── Store X3DH init (Alice posts so Bob can derive SK) ────────────────────────
router.post('/x3dh-init', async (req, res) => {
  try {
    const { conversationId, ikPub, ekPub, opkId, spkId } = req.body;
    if (!conversationId || !ikPub || !ekPub) {
      return res.status(400).json({ error: 'conversationId, ikPub, ekPub required' });
    }
    if (!isUuid(conversationId) || !isText(ikPub) || !isText(ekPub)
        || !isOptionalId(opkId) || !isOptionalId(spkId)) {
      return res.status(400).json({ error: 'Session mal formée' });
    }

    // Requester must be a participant
    const { rows: convRows } = await pool.query(
      'SELECT id FROM conversations WHERE id = $1 AND (participant_a = $2 OR participant_b = $2)',
      [conversationId, req.userId]
    );
    if (convRows.length === 0) return res.status(403).json({ error: 'Forbidden' });

    // Store with DO NOTHING — first poster wins (avoids race-condition overwrites)
    const { rows } = await pool.query(
      `INSERT INTO x3dh_sessions (conversation_id, initiator_id, ik_pub, ek_pub, opk_id, spk_id)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (conversation_id) DO NOTHING
       RETURNING conversation_id`,
      [conversationId, req.userId, ikPub, ekPub, opkId ?? null, spkId ?? null]
    );

    if (rows.length === 0) {
      // Another party already posted init — client should fetch it and become responder
      return res.status(409).json({ error: 'X3DH init already exists' });
    }

    res.json({ success: true });
  } catch (err) {
    logger.error('keys/x3dh-init post error', { error: err.message });
    res.status(500).json({ error: 'Failed to store X3DH init' });
  }
});

// ── Key status (OPK count + SPK age) for client-side rotation logic ──────────
router.get('/status', async (req, res) => {
  try {
    const { rows: opkRows } = await pool.query(
      'SELECT COUNT(*) AS count FROM one_time_prekeys WHERE user_id = $1',
      [req.userId]
    );
    const { rows: spkRows } = await pool.query(
      'SELECT spk_id, spk_created_at FROM device_keys WHERE user_id = $1',
      [req.userId]
    );

    res.json({
      opkCount: parseInt(opkRows[0].count),
      spkId: spkRows.length > 0 ? spkRows[0].spk_id : null,
      spkCreatedAt: spkRows.length > 0 ? spkRows[0].spk_created_at : null,
    });
  } catch (err) {
    logger.error('keys/status error', { error: err.message });
    res.status(500).json({ error: 'Failed to fetch key status' });
  }
});

// ── Fetch X3DH init (Bob retrieves Alice's params) ────────────────────────────
router.get('/x3dh-init/:conversationId', async (req, res) => {
  try {
    const { conversationId } = req.params;

    // Requester must be a participant
    const { rows: convRows } = await pool.query(
      'SELECT id FROM conversations WHERE id = $1 AND (participant_a = $2 OR participant_b = $2)',
      [conversationId, req.userId]
    );
    if (convRows.length === 0) return res.status(403).json({ error: 'Forbidden' });

    const { rows } = await pool.query(
      'SELECT initiator_id, ik_pub, ek_pub, opk_id, spk_id FROM x3dh_sessions WHERE conversation_id = $1',
      [conversationId]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'No X3DH init found' });

    // Le serveur est la référence : l'initiateur doit pouvoir vérifier que son
    // init existe toujours (et qu'il est bien le sien). Les éléments renvoyés
    // sont publics (IK, EK, identifiants d'OPK/SPK) — aucun secret.
    const session = rows[0];
    res.json({
      initiatorId: session.initiator_id,
      ikPub: session.ik_pub,
      ekPub: session.ek_pub,
      opkId: session.opk_id,
      spkId: session.spk_id,
    });
  } catch (err) {
    logger.error('keys/x3dh-init get error', { error: err.message });
    res.status(500).json({ error: 'Failed to fetch X3DH init' });
  }
});

// ── Invalidate a pending X3DH init (session re-establishment) ─────────────────
// Used when the recorded initiator lost its local session state: the stored
// init is unrecoverable for everyone, so a participant deletes it and a fresh
// X3DH can be posted.
router.delete('/x3dh-init/:conversationId', async (req, res) => {
  try {
    const { conversationId } = req.params;

    const { rows: convRows } = await pool.query(
      'SELECT id FROM conversations WHERE id = $1 AND (participant_a = $2 OR participant_b = $2)',
      [conversationId, req.userId]
    );
    if (convRows.length === 0) return res.status(403).json({ error: 'Forbidden' });

    await pool.query('DELETE FROM x3dh_sessions WHERE conversation_id = $1', [conversationId]);
    res.json({ success: true });
  } catch (err) {
    logger.error('keys/x3dh-init delete error', { error: err.message });
    res.status(500).json({ error: 'Failed to delete X3DH init' });
  }
});

module.exports = router;
