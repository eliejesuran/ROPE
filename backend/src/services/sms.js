const logger = require('./logger');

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
 * par écrit (CLAUDE.md, checklist sécurité, ligne DPA).
 *
 * Production : OTP_BYPASS_ENABLED=false (le démarrage est refusé sinon,
 * voir config/env.js). Les comptes de revue des stores ne passent pas par
 * ce service (REVIEW_ACCOUNTS).
 */

async function sendOtp(phoneNumber, otp) {
  if (process.env.OTP_BYPASS_ENABLED === 'true') {
    logger.warn('[DEV MODE] SMS not sent. OTP returned in API response.', {
      phoneLast4: phoneNumber.slice(-4),
    });
    return { success: true, dev: true };
  }

  const response = await fetch(`${process.env.INFOBIP_BASE_URL}/sms/2/text/advanced`, {
    method: 'POST',
    headers: {
      'Authorization': `App ${process.env.INFOBIP_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      messages: [{
        from: 'ROPE',
        destinations: [{ to: phoneNumber }],
        text: `Your ROPE code: ${otp}. Valid 5 minutes. Never share it.`,
      }],
    }),
  });
  if (!response.ok) throw new Error('SMS delivery failed');
  return { success: true };
}

module.exports = { sendOtp };
