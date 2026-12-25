// Messages non lus. Un message est « non lu » tant que son destinataire ne l'a
// ni récupéré en ouvrant la conversation (delivered_at, posé par getMessages),
// ni reçu dans une conversation déjà ouverte (read_at, posé par message:read).
// Les deux dates existaient avant le compteur : il est juste aussi pour les
// apps déjà installées.
const { pool } = require('../models/db');
const { isUuid } = require('./validate');
const { countUnreadInGroups } = require('./groups');

/** Condition SQL, pour un message « m ». L'index idx_messages_unread la suit. */
const UNREAD_SQL = `m.delivered_at IS NULL AND m.read_at IS NULL AND m.deleted_at IS NULL
  AND (m.expires_at IS NULL OR m.expires_at > NOW())`;

/** Total de l'utilisateur, groupes compris (sauf en silencieux) : le chiffre de la pastille. */
async function countUnread(userId) {
  const { rows } = await pool.query(
    `SELECT COUNT(*)::int AS n
     FROM conversations c JOIN messages m ON m.conversation_id = c.id
     WHERE (c.participant_a = $1 OR c.participant_b = $1)
       AND m.sender_id <> $1 AND ${UNREAD_SQL}`,
    [userId]
  );
  return rows[0].n + await countUnreadInGroups(userId);
}

/** Marque un message lu, si `userId` en est bien le destinataire. */
async function markRead(userId, messageId) {
  if (!isUuid(messageId)) return;
  await pool.query(
    `UPDATE messages m SET read_at = NOW()
     FROM conversations c
     WHERE m.id = $2 AND c.id = m.conversation_id AND m.read_at IS NULL
       AND m.sender_id <> $1 AND (c.participant_a = $1 OR c.participant_b = $1)`,
    [userId, messageId]
  );
}

module.exports = { UNREAD_SQL, countUnread, markRead };
