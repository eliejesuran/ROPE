const jwt = require('jsonwebtoken');
const logger = require('../services/logger');
const { isSuspended, SUSPENDED_TOKEN_MESSAGE } = require('../services/suspension');

exports.authenticate = async (req, res, next) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'Authentication required' });

  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET);
  } catch {
    return res.status(401).json({ error: 'Session expirée. Reconnectez-vous.' });
  }

  // Un jeton valide ne suffit pas : le compte a pu être suspendu depuis.
  try {
    if (await isSuspended(decoded.sub)) {
      return res.status(401).json({ error: SUSPENDED_TOKEN_MESSAGE });
    }
  } catch (err) {
    logger.error('authenticate: suspension check failed', { error: err.message });
    return res.status(500).json({ error: 'Le serveur a rencontré un problème. Réessayez dans un instant.' });
  }

  req.userId = decoded.sub;
  next();
};
