// Jetons de session. Un jeton bien signé ne suffit pas : le compte peut avoir
// été suspendu ou supprimé depuis, ou la session fermée (déconnexion, connexion
// sur un autre téléphone).
const jwt = require('jsonwebtoken');
const { pool } = require('../models/db');

const OPEN = 'open', SUSPENDED = 'suspended', DELETED = 'deleted', CLOSED = 'closed';

function signToken(userId, version) {
  return jwt.sign(
    { sub: userId, v: version },
    process.env.JWT_SECRET,
    { algorithm: 'HS256', expiresIn: process.env.JWT_EXPIRES_IN || '30d' }
  );
}

/** Contenu du jeton : { userId, version }. Lève une erreur s'il est faux ou expiré. */
function readToken(token) {
  const { sub, v = 0 } = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
  return { userId: sub, version: v };
}

function stateOf(user, version) {
  if (!user) return CLOSED;
  if (user.deleted_at) return DELETED;
  if (user.suspended_at) return SUSPENDED;
  return user.token_version === version ? OPEN : CLOSED;
}

async function sessionState({ userId, version }) {
  const { rows } = await pool.query(
    'SELECT suspended_at, deleted_at, token_version FROM users WHERE id = $1', [userId]);
  return stateOf(rows[0], version);
}

/** Parmi ces sessions, celles qui ne sont plus ouvertes. */
async function closedAmong(sessions) {
  if (sessions.length === 0) return [];
  const { rows } = await pool.query(
    'SELECT id, suspended_at, deleted_at, token_version FROM users WHERE id = ANY($1)',
    [[...new Set(sessions.map((s) => s.userId))]]);
  const users = new Map(rows.map((u) => [u.id, u]));
  return sessions.filter((s) => stateOf(users.get(s.userId), s.version) !== OPEN);
}

/** Ferme toutes les sessions du compte et rend le numéro de la prochaine. */
async function closeSessions(userId) {
  const { rows } = await pool.query(
    'UPDATE users SET token_version = token_version + 1 WHERE id = $1 RETURNING token_version', [userId]);
  await pool.query('DELETE FROM device_tokens WHERE user_id = $1', [userId]);
  return rows[0]?.token_version;
}

module.exports = {
  OPEN, SUSPENDED, DELETED, CLOSED, signToken, readToken, sessionState, closedAmong, closeSessions,
};
