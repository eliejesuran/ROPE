// Photos et messages vocaux. Le serveur ne garde qu'un paquet d'octets chiffré
// sur le téléphone de l'expéditeur : la clé voyage dans le message, lui-même
// chiffré de bout en bout. Il ne sait pas s'il s'agit d'une photo ou d'une voix.
//
// Gardé le moins longtemps possible : effacé dès que le destinataire l'a reçu
// (dans un groupe : dès que tous l'ont reçu), à l'expiration ou à la suppression
// du message, et après 30 jours au plus (groupe : 14, voir services/groups.js).
const { pool } = require('../models/db');

const MB = 1024 * 1024;
const MEDIA_MAX_BYTES = 5 * MB;               // l'app envoie des photos de 300 à 600 ko
const MEDIA_MAX_PER_DAY = 150 * MB;           // par compte
const PENDING_MAX_PER_USER = 100 * MB;        // pas encore reçus : un seul compte ne prend pas toute la place
const UPLOADS_MAX_PER_USER = 3;               // en même temps : chaque fichier passe par la mémoire
const UPLOADS_MAX = 20;
const KEEP_DAYS = 30;
const UNSENT_KEEP_DAYS = 2;                   // envoyé, mais le message n'a pas suivi

// Le disque est partagé avec la base : plein, il l'arrêterait. Au-delà, les
// envois attendent sur les téléphones (l'app réessaie).
const totalMax = () => (Number(process.env.MEDIA_TOTAL_MAX_MB) || 512) * MB;

async function isFull(ownerId, size) {
  const { rows } = await pool.query(
    `SELECT COALESCE(SUM(size), 0)::bigint AS used,
            COALESCE(SUM(size) FILTER (WHERE owner_id = $1), 0)::bigint AS own
     FROM media`,
    [ownerId]
  );
  const used = Number(rows[0].used);
  const excess = Number(rows[0].own) + size - PENDING_MAX_PER_USER;
  if (excess <= 0) return used + size > totalMax();
  const freed = await dropOldestInGroups(ownerId, excess);
  return freed < excess || used - freed + size > totalMax();
}

/**
 * Dans un groupe, un seul membre absent, ou qui ne télécharge pas les photos,
 * retient chaque fichier : les plus anciens cèdent leur place, plutôt que
 * d'empêcher l'expéditeur d'en envoyer d'autres. Rend la place libérée.
 */
async function dropOldestInGroups(ownerId, needed) {
  const { rows } = await pool.query(
    `DELETE FROM media WHERE id IN (
       SELECT id FROM (
         SELECT id, size, SUM(size) OVER (ORDER BY created_at, id) AS upto
         FROM media WHERE owner_id = $1 AND group_message_id IS NOT NULL
       ) t WHERE upto - size < $2)
     RETURNING size`,
    [ownerId, needed]
  );
  return rows.reduce((sum, r) => sum + r.size, 0);
}

const uploading = new Map();                   // compte → envois en cours

/** Réserve une place pour lire un fichier. Rend la fonction qui la libère, ou null. */
function startUpload(userId) {
  const mine = uploading.get(userId) ?? 0;
  const all = [...uploading.values()].reduce((sum, n) => sum + n, 0);
  if (mine >= UPLOADS_MAX_PER_USER || all >= UPLOADS_MAX) return null;
  uploading.set(userId, mine + 1);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    const left = uploading.get(userId) - 1;
    if (left > 0) uploading.set(userId, left); else uploading.delete(userId);
  };
}

/**
 * Enregistre un fichier sous l'identifiant tiré par l'app. Renvoyé après une
 * réponse perdue, il n'est pas enregistré deux fois. Faux si l'identifiant est
 * déjà pris par quelqu'un d'autre.
 */
async function store({ id, ownerId, conversationId = null, groupId = null, data }) {
  await pool.query(
    `INSERT INTO media (id, owner_id, conversation_id, group_id, size, data, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, NOW() + make_interval(days => $7))
     ON CONFLICT (id) DO NOTHING`,
    [id, ownerId, conversationId, groupId, data.length, data, UNSENT_KEEP_DAYS]
  );
  return belongsTo(id, ownerId, conversationId ?? groupId);
}

/** Vrai si ce fichier attend bien, envoyé par ce compte dans cette conversation ou ce groupe. */
async function belongsTo(id, ownerId, placeId) {
  const { rows } = await pool.query(
    `SELECT 1 FROM media WHERE id = $1 AND owner_id = $2 AND $3 IN (conversation_id, group_id) AND expires_at > NOW()`,
    [id, ownerId, placeId]
  );
  return rows.length > 0;
}

/** Le message est parti : le fichier vit aussi longtemps que lui, 30 jours au plus. */
async function attach(id, messageId, messageExpiresAt) {
  await pool.query(
    `UPDATE media SET message_id = $2,
       expires_at = LEAST(created_at + make_interval(days => $4), $3::timestamptz)
     WHERE id = $1`,
    [id, messageId, messageExpiresAt, KEEP_DAYS]
  );
}

/** Le fichier, si `userId` participe à sa conversation ou, dans un groupe, s'il l'attend encore. */
async function read(id, userId) {
  const { rows } = await pool.query(
    `SELECT m.data FROM media m LEFT JOIN conversations c ON c.id = m.conversation_id
     WHERE m.id = $1 AND m.expires_at > NOW()
       AND (c.participant_a = $2 OR c.participant_b = $2
            OR EXISTS (SELECT 1 FROM media_waiting w WHERE w.media_id = m.id AND w.user_id = $2))`,
    [id, userId]
  );
  return rows[0]?.data ?? null;
}

/**
 * Le destinataire l'a rangé sur son téléphone : le serveur n'en a plus besoin.
 * Dans un groupe, il attend que chacun l'ait fait.
 */
async function remove(id, userId) {
  const { rowCount } = await pool.query(
    `DELETE FROM media m USING conversations c
     WHERE m.id = $1 AND c.id = m.conversation_id
       AND (c.participant_a = $2 OR c.participant_b = $2)`,
    [id, userId]
  );
  if (rowCount) return;
  const waited = await pool.query('DELETE FROM media_waiting WHERE media_id = $1 AND user_id = $2', [id, userId]);
  if (!waited.rowCount) return;
  await pool.query(
    `DELETE FROM media m WHERE m.id = $1 AND NOT EXISTS (SELECT 1 FROM media_waiting w WHERE w.media_id = m.id)`, [id]);
}

async function purgeExpiredMedia() {
  const { rowCount } = await pool.query('DELETE FROM media WHERE expires_at < NOW()');
  return rowCount;
}

module.exports = {
  MEDIA_MAX_BYTES, MEDIA_MAX_PER_DAY,
  isFull, startUpload, store, belongsTo, attach, read, remove, purgeExpiredMedia,
};
