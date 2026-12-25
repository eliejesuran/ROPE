// Qui peut envoyer quoi, dans quelle conversation. Partagé par les messages et
// les fichiers (photos, messages vocaux) : les mêmes règles valent pour les deux.
const { pool } = require('../models/db');

/** L'autre participant de la conversation, ou null si `userId` n'en fait pas partie. */
async function otherParticipant(conversationId, userId) {
  const { rows } = await pool.query(
    `SELECT CASE WHEN participant_a = $2 THEN participant_b ELSE participant_a END AS id
     FROM conversations
     WHERE id = $1 AND (participant_a = $2 OR participant_b = $2)`,
    [conversationId, userId]
  );
  return rows[0]?.id ?? null;
}

/**
 * Faux si un blocage existe dans un sens ou dans l'autre, ou si le destinataire
 * est suspendu ou supprimé. Rien n'est alors stocké ni acheminé (même réponse
 * dans tous les cas : rien ne trahit la suspension).
 */
async function canReach(senderId, recipientId) {
  const { rows } = await pool.query(
    `SELECT 1 FROM blocks
     WHERE (blocker_id = $1 AND blocked_id = $2) OR (blocker_id = $2 AND blocked_id = $1)
     UNION ALL
     SELECT 1 FROM users WHERE id = $2 AND (suspended_at IS NOT NULL OR deleted_at IS NOT NULL)
     LIMIT 1`,
    [senderId, recipientId]
  );
  return rows.length === 0;
}

module.exports = { otherParticipant, canReach };
