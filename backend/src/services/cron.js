const cron = require('node-cron');
const { pool } = require('../models/db');
const logger = require('./logger');
const { remindPendingReports } = require('./moderationAlerts');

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

/**
 * Supprime les signalements traités depuis plus de 12 mois (durée annoncée par
 * la politique de confidentialité). Un signalement non traité est gardé.
 */
async function purgeHandledReports() {
  const { rowCount } = await pool.query(
    `DELETE FROM reports WHERE handled_at IS NOT NULL AND handled_at < NOW() - INTERVAL '12 months'`
  );
  return rowCount;
}

function schedule(expression, label, job, options) {
  cron.schedule(expression, async () => {
    try {
      const count = await job();
      if (count > 0) logger.info(`Cron: ${label}`, { count });
    } catch (err) {
      logger.error(`Cron: ${label} failed`, { error: err.message });
    }
  }, options);
}

function startCronJobs() {
  schedule('* * * * *', 'purge expired messages', purgeExpiredMessages);
  schedule('*/10 * * * *', 'purge expired OTP codes', purgeExpiredOtpCodes);
  schedule('15 4 * * *', 'purge handled reports', purgeHandledReports);
  schedule('0 9 * * *', 'remind pending reports', remindPendingReports, { timezone: 'Europe/Brussels' });
}

module.exports = { startCronJobs, purgeExpiredMessages, purgeExpiredOtpCodes, purgeHandledReports };
