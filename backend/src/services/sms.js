const logger = require('./logger');
const { smsProvider, smsSenderFor } = require('../config/env');
const { UserError } = require('./validate');

/**
 * SMS Service
 *
 * OTP_BYPASS_ENABLED=true (dev) : le code revient dans la réponse, aucun SMS.
 * Sinon, SMSBOX si SMSBOX_API_KEY est renseignée, Infobip à défaut.
 *
 * SMSBOX (JAAN bv, Belgique, serveurs en Belgique, https://www.smsbox.be) :
 * numéro court 8xxx partagé inclus pour la Belgique, l'expéditeur n'y est pas
 * au choix. Un message qui contient une adresse web y est refusé (code 22) :
 * ne jamais en mettre dans le texte. Numéros et textes gardés 13 mois.
 *
 * Infobip : contrat avec Infobip Ltd (Royaume-Uni, pays reconnu adéquat par l'UE). Son
 * DPA fait partie des conditions acceptées à l'inscription : rien à signer.
 * Les données sont traitées dans ses centres de données de l'UE par défaut
 * (DPA, art. 6.2), mais son support peut y accéder depuis hors UE. Pour garder
 * les données dans l'UE autant que possible : région UE verrouillée, demandée
 * par écrit (docs/DEPLOIEMENT.md, checklist sécurité, ligne DPA).
 *
 * Production : OTP_BYPASS_ENABLED=false (le démarrage est refusé sinon,
 * voir config/env.js). Les comptes de revue des stores ne passent pas par
 * ce service (REVIEW_ACCOUNTS).
 *
 * SMS_SENDERS (config/env.js) donne les pays ouverts et leur expéditeur. Avec
 * Infobip, la Belgique exige un numéro : « ROPE » n'y passe pas.
 */

// Groupes de statuts Infobip : une réponse 200 peut porter un message déjà
// refusé (crédit épuisé, expéditeur interdit, pays non activé...).
const FAILED_STATUS_GROUPS = new Set(['UNDELIVERABLE', 'EXPIRED', 'REJECTED']);

async function sendOtp(phoneNumber, otp) {
  if (process.env.OTP_BYPASS_ENABLED === 'true') {
    logger.warn('[DEV MODE] SMS not sent. OTP returned in API response.');
    return { success: true, dev: true };
  }

  const sender = smsSenderFor(phoneNumber);
  if (!sender) throw new UserError('ROPE n\'est pas encore disponible dans ce pays.');

  const text = `Your ROPE code: ${otp}. Valid 5 minutes. Never share it.`;
  if (smsProvider() === 'smsbox') await sendWithSmsbox(phoneNumber, sender, text);
  else await sendWithInfobip(phoneNumber, sender, text);
  return { success: true };
}

// https://www.smsbox.be/en/api-documentation/reference#/operations/sendMessageV2
async function sendWithSmsbox(phoneNumber, sender, text) {
  const response = await fetch('https://core.smsbox.be/api/v2/message/send', {
    method: 'POST',
    headers: {
      'X-Api-Key': process.env.SMSBOX_API_KEY,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      mobile: phoneNumber.replace(/^\+/, ''),
      message: text,
      // En Belgique, le numéro court est imposé : SMSBOX ignore l'expéditeur
      ...(!phoneNumber.startsWith('+32') && { from: sender }),
    }),
  });

  // Tout revient en HTTP 200, sauf les limites (429) : le résultat est dans
  // `code`, 100 = parti. Une réponse illisible compte donc comme un échec.
  const body = await response.json().catch(() => null);
  if (!response.ok || Number(body?.code) !== 100) {
    // Le code seulement : `message` peut contenir le numéro
    logger.error('SMS refusé par SMSBOX', { httpStatus: response.status, code: body?.code ?? null });
    throw new Error('SMS non envoyé');
  }
}

async function sendWithInfobip(phoneNumber, sender, text) {
  const response = await fetch(`${process.env.INFOBIP_BASE_URL}/sms/2/text/advanced`, {
    method: 'POST',
    headers: {
      'Authorization': `App ${process.env.INFOBIP_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      messages: [{
        from: sender,
        destinations: [{ to: phoneNumber }],
        text,
      }],
    }),
  });
  if (!response.ok) {
    logger.error('SMS refusé par Infobip', { httpStatus: response.status });
    throw new Error('SMS non envoyé');
  }

  const body = await response.json().catch(() => null);
  const status = body?.messages?.[0]?.status;
  if (FAILED_STATUS_GROUPS.has(status?.groupName)) {
    // Le nom du statut seulement : la description peut contenir le numéro
    logger.error('SMS refusé par Infobip', { status: status.name });
    throw new Error('SMS non envoyé');
  }
}

module.exports = { sendOtp };
