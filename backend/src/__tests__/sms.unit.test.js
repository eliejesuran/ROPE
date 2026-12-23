/**
 * Pure unit tests — no DB, no network (fetch est simulé).
 * Envoi des codes par SMS : expéditeur par pays, pays fermés, refus d'Infobip.
 */
const logger = require('../services/logger');
const { sendOtp } = require('../services/sms');

const PHONE_BE = '+32470000001';
const PHONE_FR = '+33600000002';

function infobipReply(status, { ok = true, httpStatus = 200 } = {}) {
  return { ok, status: httpStatus, json: async () => ({ messages: [{ to: 'x', status }] }) };
}

describe('sendOtp', () => {
  const saved = { ...process.env };
  let logError;

  beforeEach(() => {
    process.env.OTP_BYPASS_ENABLED = 'false';
    process.env.INFOBIP_BASE_URL = 'https://example.api.infobip.com';
    process.env.INFOBIP_API_KEY = 'key';
    process.env.SMS_SENDERS = '+32:32460000001,+33:ROPE';
    global.fetch = jest.fn().mockResolvedValue(infobipReply({ groupName: 'PENDING', name: 'PENDING_ACCEPTED' }));
    logError = jest.spyOn(logger, 'error').mockImplementation(() => logger);
  });

  afterEach(() => {
    process.env = { ...saved };
    delete global.fetch;
    logError.mockRestore();
  });

  const sentMessage = () => JSON.parse(global.fetch.mock.calls[0][1].body).messages[0];

  it('utilise l\'expéditeur du pays : un numéro en Belgique, « ROPE » en France', async () => {
    await sendOtp(PHONE_BE, '482915');
    expect(sentMessage().from).toBe('32460000001');
    expect(sentMessage().text).toContain('482915');

    global.fetch.mockClear();
    await sendOtp(PHONE_FR, '482915');
    expect(sentMessage().from).toBe('ROPE');
  });

  it('n\'envoie rien vers un pays fermé', async () => {
    await expect(sendOtp('+2250700000000', '482915')).rejects.toThrow(/pas encore disponible dans ce pays/);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('SMS_SENDERS vide : « ROPE » partout, comme avant', async () => {
    process.env.SMS_SENDERS = '';
    await sendOtp(PHONE_BE, '482915');
    expect(sentMessage().from).toBe('ROPE');
  });

  it('une réponse 200 qui refuse le message est un échec, sans numéro dans les journaux', async () => {
    global.fetch.mockResolvedValue(infobipReply({
      groupName: 'REJECTED', name: 'REJECTED_NOT_ENOUGH_CREDITS', description: `refus pour ${PHONE_BE}`,
    }));
    await expect(sendOtp(PHONE_BE, '482915')).rejects.toThrow('SMS delivery failed');
    const logged = JSON.stringify(logError.mock.calls);
    expect(logged).toContain('REJECTED_NOT_ENOUGH_CREDITS');
    expect(logged).not.toContain('470000001');
    expect(logged).not.toContain('482915');
  });

  it('une erreur HTTP est un échec', async () => {
    global.fetch.mockResolvedValue(infobipReply(undefined, { ok: false, httpStatus: 401 }));
    await expect(sendOtp(PHONE_BE, '482915')).rejects.toThrow('SMS delivery failed');
  });
});
