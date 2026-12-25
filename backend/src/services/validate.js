// Formats vérifiés avant toute requête SQL : une entrée mal formée est un refus
// (400), pas une panne du serveur (500).
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INT4_MAX = 2147483647;

const isUuid = (value) => typeof value === 'string' && UUID_RE.test(value);

/** Entier positif qui tient dans une colonne INTEGER. */
const isId = (value) => Number.isInteger(value) && value >= 0 && value <= INT4_MAX;

/** Texte non vide. PostgreSQL refuse le caractère nul. */
const isText = (value) => typeof value === 'string' && value.length > 0 && !value.includes('\0');

/** Pour `router.param('userId', uuidParam)`. */
function uuidParam(req, res, next, value) {
  if (!isUuid(value)) return res.status(400).json({ error: 'Identifiant invalide' });
  next();
}

/**
 * Erreur dont le message est écrit pour l'utilisateur. Toute autre erreur est
 * journalisée, et l'app reçoit un texte générique : pas de détail interne.
 */
class UserError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

module.exports = { isUuid, isId, isText, uuidParam, UserError };
