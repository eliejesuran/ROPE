const cron = require('node-cron');
const { pool } = require('../models/db');
const logger = require('./logger');

/** Efface le contenu des messages éphémères arrivés à expiration. */
async function purgeExpiredMessages() {
  const { rowCount } = await pool.query(
    `UPDATE messages SET ciphertext = '', iv = '', deleted_at = NOW()
     WHERE expires_at IS NOT NULL AND expires_at < NOW() AND deleted_at IS NULL`
  );
  return rowCount;
}

/**
 * Supprime les codes SMS expirés, utilisés ou non : la vérification ne lit que
 * les codes encore valides (5 minutes), les autres ne servent plus à rien. La
 * politique de confidentialité annonce leur effacement au plus tard 15 minutes
 * après leur création (5 minutes de validité + 10 minutes entre deux passages).
 */
async function purgeExpiredOtpCodes() {
  const { rowCount } = await pool.query('DELETE FROM otp_codes WHERE expires_at < NOW()');
  return rowCount;
}

function schedule(expression, label, job) {
  cron.schedule(expression, async () => {
    try {
      const count = await job();
      if (count > 0) logger.info(`Purged ${label}`, { count });
    } catch (err) {
      logger.error(`Cron: purge ${label} failed`, { error: err.message });
    }
  });
}

function startCronJobs() {
  schedule('* * * * *', 'expired messages', purgeExpiredMessages);
  schedule('*/10 * * * *', 'expired OTP codes', purgeExpiredOtpCodes);
}

module.exports = { startCronJobs, purgeExpiredMessages, purgeExpiredOtpCodes };
