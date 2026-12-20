const logger = require('./logger');

/**
 * SMS Service
 *
 * Sprint 1: OTP_BYPASS_ENABLED=true → code returned in API response, no SMS sent
 * Sprint 2: Infobip (https://www.infobip.com/)
 *
 * Infobip est née en Croatie, mais son entité principale est au Royaume-Uni.
 * Le lieu de traitement des numéros n'est donc pas garanti dans l'UE par
 * défaut : il doit être fixé par le contrat de sous-traitance (DPA) avant la
 * mise en ligne, sinon prendre un fournisseur SMS européen.
 * Voir dossier-soumission/01-checklist-soumission.md (« Fournisseur SMS »).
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
