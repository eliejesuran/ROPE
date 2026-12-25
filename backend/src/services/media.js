// Photos et messages vocaux. Le serveur ne garde qu'un paquet d'octets chiffré
// sur le téléphone de l'expéditeur : la clé voyage dans le message, lui-même
// chiffré de bout en bout. Il ne sait pas s'il s'agit d'une photo ou d'une voix.
//
// Gardé le moins longtemps possible : effacé dès que le destinataire l'a reçu,
// à l'expiration ou à la suppression du message, et après 30 jours au plus.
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
  return Number(rows[0].used) + size > totalMax() || Number(rows[0].own) + size > PENDING_MAX_PER_USER;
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
async function store({ id, ownerId, conversationId, data }) {
  await pool.query(
    `INSERT INTO media (id, owner_id, conversation_id, size, data, expires_at)
     VALUES ($1, $2, $3, $4, $5, NOW() + make_interval(days => $6))
     ON CONFLICT (id) DO NOTHING`,
    [id, ownerId, conversationId, data.length, data, UNSENT_KEEP_DAYS]
  );
  return belongsTo(id, ownerId, conversationId);
}

/** Vrai si ce fichier attend bien, envoyé par ce compte dans cette conversation. */
async function belongsTo(id, ownerId, conversationId) {
  const { rows } = await pool.query(
    'SELECT 1 FROM media WHERE id = $1 AND owner_id = $2 AND conversation_id = $3 AND expires_at > NOW()',
    [id, ownerId, conversationId]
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

/** Le fichier, si `userId` participe à sa conversation. */
async function read(id, userId) {
  const { rows } = await pool.query(
    `SELECT m.data FROM media m JOIN conversations c ON c.id = m.conversation_id
     WHERE m.id = $1 AND m.expires_at > NOW()
       AND (c.participant_a = $2 OR c.participant_b = $2)`,
    [id, userId]
  );
  return rows[0]?.data ?? null;
}

/**
 * Le destinataire l'a rangé sur son téléphone, ou l'expéditeur y renonce : le
 * serveur n'en a plus besoin.
 */
async function remove(id, userId) {
  await pool.query(
    `DELETE FROM media m USING conversations c
     WHERE m.id = $1 AND c.id = m.conversation_id
       AND (c.participant_a = $2 OR c.participant_b = $2)`,
    [id, userId]
  );
}

async function purgeExpiredMedia() {
  const { rowCount } = await pool.query('DELETE FROM media WHERE expires_at < NOW()');
  return rowCount;
}

module.exports = {
  MEDIA_MAX_BYTES, MEDIA_MAX_PER_DAY,
  isFull, startUpload, store, belongsTo, attach, read, remove, purgeExpiredMedia,
};
