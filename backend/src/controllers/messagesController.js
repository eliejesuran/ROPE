const { pool } = require('../models/db');
const { getIO, isOnline } = require('../services/websocket');
const { sendPushNotifications } = require('../services/push');
const { countUnread } = require('../services/unread');
const { isUuid, isText } = require('../services/validate');
const { canReach, otherParticipant } = require('../services/delivery');
const media = require('../services/media');
const { consume } = require('../services/quota');
const logger = require('../services/logger');

// Par compte et par jour. Un message ordinaire pèse moins de 1 ko, enregistrement compris
const BYTES_MAX_PER_DAY = 20 * 1024 * 1024;
const ROW_BYTES = 512;

const TTL_MAX_S = 365 * 24 * 60 * 60;   // l'app propose 7 jours au plus

/** Notification au destinataire hors ligne, avec son nombre de messages non lus. */
async function notifyRecipient(recipientId, conversationId) {
  const { rows } = await pool.query(
    'SELECT token FROM device_tokens WHERE user_id = $1',
    [recipientId]
  );
  if (rows.length === 0) return;
  await sendPushNotifications(rows.map(r => r.token), {
    title: 'Nouveau message',
    body: 'Vous avez reçu un message chiffré.',
    badge: await countUnread(recipientId),
    data: { conversationId },
  });
}

/** Message déjà enregistré sous cet identifiant d'envoi, ou undefined. */
async function findSent(senderId, clientId) {
  const { rows } = await pool.query(
    'SELECT id, conversation_id, sent_at, expires_at FROM messages WHERE sender_id = $1 AND client_id = $2',
    [senderId, clientId]
  );
  return rows[0];
}

// ── Send a message ────────────────────────────────────────────────────────────
// The server ONLY receives ciphertext + IV. It cannot decrypt the message.
exports.sendMessage = async (req, res) => {
  try {
    const { conversationId, ciphertext, iv, ratchetHeader, expiresIn, clientId, mediaId } = req.body;
    const senderId = req.userId;

    if (!conversationId || !ciphertext || !iv) {
      return res.status(400).json({ error: 'conversationId, ciphertext and iv are required' });
    }
    if (!isUuid(conversationId) || !isText(ciphertext) || !isText(iv)
        || (ratchetHeader != null && !isText(ratchetHeader))) {
      return res.status(400).json({ error: 'Message mal formé' });
    }

    if (expiresIn !== undefined && expiresIn !== null) {
      const ttl = Number(expiresIn);
      if (!Number.isInteger(ttl) || ttl <= 0 || ttl > TTL_MAX_S) {
        return res.status(400).json({ error: `expiresIn must be an integer between 1 and ${TTL_MAX_S} (seconds)` });
      }
    }

    if (clientId != null && !isUuid(clientId)) {
      return res.status(400).json({ error: 'clientId must be a UUID' });
    }
    if (mediaId != null && !isUuid(mediaId)) {
      return res.status(400).json({ error: 'mediaId must be a UUID' });
    }

    // Verify sender is a participant in this conversation
    const recipientId = await otherParticipant(conversationId, senderId);
    if (!recipientId) return res.status(403).json({ error: 'Forbidden' });

    // Réponse perdue en route, l'app renvoie : même message, même réponse. Avant
    // le contrôle des blocages : un message déjà parti n'est pas « refusé »
    const already = (existing) => {
      if (existing.conversation_id !== conversationId) {
        return res.status(400).json({ error: 'clientId already used' });
      }
      return res.status(200).json({
        id: existing.id, sentAt: existing.sent_at, expiresAt: existing.expires_at,
      });
    };
    if (clientId) {
      const existing = await findSent(senderId, clientId);
      if (existing) return already(existing);
    }

    if (!(await canReach(senderId, recipientId))) {
      return res.status(403).json({ error: 'Message impossible à envoyer' });
    }

    // Le disque est partagé par tous. Redis en panne : on laisse passer
    const size = ROW_BYTES + ciphertext.length + iv.length + (ratchetHeader?.length ?? 0);
    const used = await consume(`messages:bytes:${senderId}`, size).catch((err) => {
      logger.warn('messages : quota indisponible', { error: err.message });
      return 0;
    });
    if (used > BYTES_MAX_PER_DAY) {
      return res.status(429).json({ error: 'Trop de messages envoyés aujourd\'hui. Réessayez demain.' });
    }

    // Photo ou vocal purgé avant l'envoi du message : l'app renvoie le fichier
    if (mediaId && !(await media.belongsTo(mediaId, senderId, conversationId))) {
      return res.status(410).json({ error: 'Fichier à renvoyer' });
    }

    // Store ciphertext only — server is blind to content
    const expiresAt = (expiresIn != null)
      ? new Date(Date.now() + Number(expiresIn) * 1000).toISOString()
      : null;

    const { rows: msgRows } = await pool.query(
      `INSERT INTO messages (conversation_id, sender_id, ciphertext, iv, ratchet_header, expires_at, client_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (sender_id, client_id) WHERE client_id IS NOT NULL DO NOTHING
       RETURNING id, sent_at, expires_at`,
      [conversationId, senderId, ciphertext, iv, ratchetHeader || null, expiresAt, clientId || null]
    );
    // Deux essais du même envoi arrivés ensemble : le premier a tout fait
    if (!msgRows.length) return already(await findSent(senderId, clientId));

    const message = msgRows[0];
    if (mediaId) await media.attach(mediaId, message.id, message.expires_at);

    // Real-time delivery via WebSocket
    const io = getIO();
    io.to(`user:${recipientId}`).emit('message:new', {
      id: message.id,
      conversationId,
      senderId,
      ciphertext,
      iv,
      ratchetHeader: ratchetHeader || null,
      sentAt: message.sent_at,
      expiresAt: message.expires_at,
    });

    // Le message est enregistré : une notification qui échoue ne fait pas
    // échouer l'envoi, et l'expéditeur ne l'attend pas
    if (!isOnline(recipientId)) {
      notifyRecipient(recipientId, conversationId)
        .catch(err => logger.error('Push notification failed', { error: err.message }));
    }

    logger.info('Message stored', { messageId: message.id, conversationId });

    res.status(201).json({ id: message.id, sentAt: message.sent_at, expiresAt: message.expires_at });
  } catch (err) {
    logger.error('sendMessage error', { error: err.message });
    res.status(500).json({ error: 'Failed to send message' });
  }
};

// ── Get messages ──────────────────────────────────────────────────────────────
// Ouvrir une conversation la marque lue (services/unread.js). `peek` ne marque
// rien : l'app y prend de quoi montrer le début du dernier message dans la liste.
const readMessages = ({ peek }) => async (req, res) => {
  try {
    const { conversationId } = req.params;
    const { before, limit = '50' } = req.query;
    const userId = req.userId;

    const pageSize = Number(limit);
    const beforeDate = before === undefined ? null : new Date(before);
    if (!Number.isInteger(pageSize) || pageSize < 1 || Number.isNaN(beforeDate?.getTime())
        || beforeDate?.getTime() < 0) {
      return res.status(400).json({ error: 'limit ou before invalide' });
    }

    // Verify access
    const { rows: convRows } = await pool.query(
      `SELECT id FROM conversations
       WHERE id = $1 AND (participant_a = $2 OR participant_b = $2)`,
      [conversationId, userId]
    );

    if (!convRows.length) return res.status(403).json({ error: 'Forbidden' });

    const { rows: messages } = await pool.query(
      `SELECT id, sender_id, ciphertext, iv, ratchet_header, sent_at, delivered_at, read_at, expires_at,
              CASE WHEN sender_id = $3 THEN client_id END AS client_id
       FROM messages
       WHERE conversation_id = $1
         AND deleted_at IS NULL
         AND (expires_at IS NULL OR expires_at > NOW())
         ${beforeDate ? 'AND sent_at < $4' : ''}
       ORDER BY sent_at DESC
       LIMIT $2`,
      [conversationId, Math.min(pageSize, 100), userId, ...(beforeDate ? [beforeDate] : [])]
    );

    // Mark as delivered
    if (!peek) {
      await pool.query(
        `UPDATE messages SET delivered_at = NOW()
         WHERE conversation_id = $1 AND sender_id != $2 AND delivered_at IS NULL`,
        [conversationId, userId]
      );
    }

    res.json({ messages: messages.reverse() });
  } catch (err) {
    logger.error('getMessages error', { error: err.message });
    res.status(500).json({ error: 'Failed to fetch messages' });
  }
};
exports.getMessages = readMessages({ peek: false });
exports.peekMessages = readMessages({ peek: true });

// ── Delete a message (GDPR right to erasure) ──────────────────────────────────
exports.deleteMessage = async (req, res) => {
  try {
    const { messageId } = req.params;
    const userId = req.userId;

    const { rowCount } = await pool.query(
      `UPDATE messages SET deleted_at = NOW(), ciphertext = '', iv = ''
       WHERE id = $1 AND sender_id = $2`,
      [messageId, userId]
    );

    if (!rowCount) return res.status(404).json({ error: 'Message not found or not yours' });
    await pool.query('DELETE FROM media WHERE message_id = $1', [messageId]);

    res.json({ success: true });
  } catch (err) {
    logger.error('deleteMessage error', { error: err.message });
    res.status(500).json({ error: 'Failed to delete message' });
  }
};
