// Comptes suspendus après signalement (posé et levé par deploy/reports.sh).
//
// Un compte suspendu :
//   - ne peut plus se connecter (request-otp et verify-otp : 403, aucun SMS envoyé) ;
//   - voit ses jetons refusés (API : 401 ; WebSocket : « Invalid token », ce qui
//     déconnecte l'app au lancement suivant) ;
//   - n'est plus trouvable, et ne reçoit plus de messages.
// Ses droits RGPD (export, suppression) passent par privacy@ropeapp.eu.
const { pool } = require('../models/db');

const SUSPENDED_LOGIN_MESSAGE = 'Ce compte est suspendu. Pour toute question : support@ropeapp.eu';
const SUSPENDED_TOKEN_MESSAGE = 'Compte suspendu';

async function isSuspended(userId) {
  const { rows } = await pool.query('SELECT suspended_at FROM users WHERE id = $1', [userId]);
  return Boolean(rows[0]?.suspended_at);
}

async function isPhoneSuspended(phoneHash) {
  const { rows } = await pool.query(
    'SELECT 1 FROM users WHERE phone_hash = $1 AND suspended_at IS NOT NULL',
    [phoneHash]
  );
  return rows.length > 0;
}

module.exports = { isSuspended, isPhoneSuspended, SUSPENDED_LOGIN_MESSAGE, SUSPENDED_TOKEN_MESSAGE };
