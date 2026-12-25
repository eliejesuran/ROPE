const logger = require('../services/logger');
const { readToken, sessionState, OPEN, SUSPENDED, DELETED } = require('../services/session');
const { SUSPENDED_TOKEN_MESSAGE } = require('../services/suspension');

const EXPIRED = 'Session expirée. Reconnectez-vous.';

const authenticator = (accepted) => async (req, res, next) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'Authentication required' });

  let session;
  try {
    session = readToken(token);
  } catch {
    return res.status(401).json({ error: EXPIRED });
  }

  try {
    const state = await sessionState(session);
    if (!accepted.includes(state)) {
      return res.status(401).json({ error: state === SUSPENDED ? SUSPENDED_TOKEN_MESSAGE : EXPIRED });
    }
    req.accountDeleted = state === DELETED;
  } catch (err) {
    logger.error('authenticate: session check failed', { error: err.message });
    return res.status(500).json({ error: 'Le serveur a rencontré un problème. Réessayez dans un instant.' });
  }

  req.userId = session.userId;
  next();
};

exports.authenticate = authenticator([OPEN]);

/** Suppression du compte : redemandée après une réponse perdue, elle doit réussir encore. */
exports.authenticateEvenDeleted = authenticator([OPEN, DELETED]);
