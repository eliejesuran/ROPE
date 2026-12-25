// Notification à un destinataire hors ligne, avec son nombre de messages non
// lus. Texte générique : ni nom, ni contenu ne passent par Expo, Apple et Google.
const { pool } = require('../models/db');
const { sendPushNotifications } = require('./push');
const { countUnread } = require('./unread');

/** `conversationId` : conversation ou groupe, que l'app ouvre quand on touche la notification. */
async function notify(recipientId, conversationId, body = 'Vous avez reçu un message chiffré.') {
  const { rows } = await pool.query('SELECT token FROM device_tokens WHERE user_id = $1', [recipientId]);
  if (rows.length === 0) return;
  await sendPushNotifications(rows.map((r) => r.token), {
    title: 'Nouveau message',
    body,
    badge: await countUnread(recipientId),
    data: { conversationId },
  });
}

module.exports = { notify };
