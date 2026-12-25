// Clés publiques d'un compte, remises à quelqu'un qui veut lui écrire.
const { pool } = require('../models/db');
const { consume } = require('./quota');
const logger = require('./logger');

const OPK_MAX_PER_PAIR = 5;     // par jour : une conversation en demande une, plus une par réinstallation
const OPK_KEPT_FOR_CONTACTS = 3; // un groupe en demande beaucoup : il en laisse aux conversations à deux

/**
 * Les clés à usage unique sont en nombre limité : sans plafond, un contact
 * pourrait vider celles d'un autre. Au-delà, la session s'établit sans elle
 * (prévu par X3DH). Redis indisponible : on sert la clé.
 */
async function mayTakeOneTimeKey(callerId, targetId) {
  try {
    return await consume(`opk:${callerId}:${targetId}`) <= OPK_MAX_PER_PAIR;
  } catch (err) {
    logger.warn('keys/bundle : quota indisponible', { error: err.message });
    return true;
  }
}

/** Clés de `userId`, dont une à usage unique s'il en reste. Null s'il n'en a pas publié. */
async function takeBundle(callerId, userId, { forGroup = false } = {}) {
  const { rows: [k] } = await pool.query(
    'SELECT ik_pub, ik_signing_pub, spk_pub, spk_sig, spk_id FROM device_keys WHERE user_id = $1',
    [userId]
  );
  if (!k) return null;

  let opk = null;
  if (await mayTakeOneTimeKey(callerId, userId)) {
    const { rows } = await pool.query(
      `DELETE FROM one_time_prekeys
       WHERE id = (SELECT id FROM one_time_prekeys WHERE user_id = $1 ORDER BY key_id LIMIT 1)
         AND (SELECT COUNT(*) FROM one_time_prekeys WHERE user_id = $1) > $2
       RETURNING key_id, opk_pub`,
      [userId, forGroup ? OPK_KEPT_FOR_CONTACTS : 0]
    );
    if (rows.length > 0) opk = { id: rows[0].key_id, pub: rows[0].opk_pub };
  }

  return {
    userId,
    ikPub: k.ik_pub,
    ikSigningPub: k.ik_signing_pub,
    spkPub: k.spk_pub,
    spkSig: k.spk_sig,
    spkId: k.spk_id,
    opk,
  };
}

module.exports = { takeBundle };
