const logger = require('./logger');
const { smsSenderFor } = require('../config/env');
const { UserError } = require('./validate');

/**
 * SMS Service
 *
 * Sprint 1: OTP_BYPASS_ENABLED=true → code returned in API response, no SMS sent
 * Sprint 2: Infobip (https://www.infobip.com/)
 *
 * Contrat avec Infobip Ltd (Royaume-Uni, pays reconnu adéquat par l'UE). Son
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
 * L'expéditeur dépend du pays (SMS_SENDERS, voir config/env.js) : la Belgique
 * exige un numéro, « ROPE » n'y passe pas.
 */

// Groupes de statuts Infobip : une réponse 200 peut porter un message déjà
// refusé (crédit épuisé, expéditeur interdit, pays non activé...).
const FAILED_STATUS_GROUPS = new Set(['UNDELIVERABLE', 'EXPIRED', 'REJECTED']);

async function sendOtp(phoneNumber, otp) {
  if (process.env.OTP_BYPASS_ENABLED === 'true') {
    logger.warn('[DEV MODE] SMS not sent. OTP returned in API response.', {
      phoneLast4: phoneNumber.slice(-4),
    });
    return { success: true, dev: true };
  }

  const sender = smsSenderFor(phoneNumber);
  if (!sender) throw new UserError('ROPE n\'est pas encore disponible dans ce pays.');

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
        text: `Your ROPE code: ${otp}. Valid 5 minutes. Never share it.`,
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
  return { success: true };
}

module.exports = { sendOtp };
