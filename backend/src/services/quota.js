const { getRedis } = require('./redis');

const DAY = 24 * 60 * 60;

/**
 * Compte `n` usages sous cette clé et renvoie le total sur 24 h. Lève une
 * erreur si Redis ne répond pas : l'appelant choisit entre refuser et laisser
 * passer.
 */
async function consume(key, n = 1) {
  const redis = getRedis();
  const used = await redis.incrBy(key, n);
  if (used === n) await redis.expire(key, DAY);
  return used;
}

module.exports = { consume };
