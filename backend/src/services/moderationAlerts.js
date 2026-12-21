// Alertes de modération : notification push sur l'app ROPE des numéros listés
// dans MODERATION_ALERT_PHONES, à chaque signalement et chaque matin s'il en
// reste à traiter. La notification ne contient aucune donnée personnelle :
// le détail se lit sur le serveur (deploy/reports.sh).
const crypto = require('crypto');
const { pool } = require('../models/db');
const { sendPushNotifications } = require('./push');
const { moderatorPhones } = require('../config/env');

const TITLE = 'ROPE · modération';

async function moderatorTokens() {
  const phones = moderatorPhones();
  if (phones.length === 0) return [];
  const hashes = phones.map((phone) =>
    crypto.createHmac('sha256', process.env.SERVER_PEPPER).update(phone).digest('hex'));
  const { rows } = await pool.query(
    `SELECT t.token FROM device_tokens t
     JOIN users u ON u.id = t.user_id
     WHERE u.phone_hash = ANY($1) AND u.deleted_at IS NULL`,
    [hashes]
  );
  return rows.map((r) => r.token);
}

/** Prévient les modérateurs d'un nouveau signalement. Renvoie le nombre d'appareils visés. */
async function notifyNewReport() {
  const tokens = await moderatorTokens();
  if (tokens.length === 0) return 0;
  await sendPushNotifications(tokens, {
    title: TITLE,
    body: 'Nouveau signalement à traiter',
    data: { type: 'moderation' },
  });
  return tokens.length;
}

/** Rappel s'il reste des signalements non traités. Renvoie le nombre d'appareils visés. */
async function remindPendingReports() {
  const { rows: [pending] } = await pool.query(
    `SELECT count(*)::int AS n,
            coalesce(floor(extract(epoch FROM now() - min(created_at)) / 3600), 0)::int AS heures
     FROM reports WHERE handled_at IS NULL`
  );
  if (pending.n === 0) return 0;
  const tokens = await moderatorTokens();
  if (tokens.length === 0) return 0;
  await sendPushNotifications(tokens, {
    title: TITLE,
    body: `${pending.n} signalement(s) à traiter, le plus ancien depuis ${pending.heures} h`,
    data: { type: 'moderation' },
  });
  return tokens.length;
}

module.exports = { notifyNewReport, remindPendingReports };
