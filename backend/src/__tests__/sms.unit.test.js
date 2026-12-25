/**
 * Pure unit tests — no DB, no network (fetch est simulé).
 * Envoi des codes par SMS : expéditeur par pays, pays fermés, refus du fournisseur.
 */
const logger = require('../services/logger');
const { sendOtp } = require('../services/sms');

const PHONE_BE = '+32470000001';
const PHONE_FR = '+33600000002';

function infobipReply(status, { ok = true, httpStatus = 200 } = {}) {
  return { ok, status: httpStatus, json: async () => ({ messages: [{ to: 'x', status }] }) };
}

describe('sendOtp (Infobip)', () => {
  const saved = { ...process.env };
  let logError;

  beforeEach(() => {
    process.env.OTP_BYPASS_ENABLED = 'false';
    process.env.INFOBIP_BASE_URL = 'https://example.api.infobip.com';
    process.env.INFOBIP_API_KEY = 'key';
    delete process.env.SMSBOX_API_KEY;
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
    await expect(sendOtp(PHONE_BE, '482915')).rejects.toThrow('SMS non envoyé');
    const logged = JSON.stringify(logError.mock.calls);
    expect(logged).toContain('REJECTED_NOT_ENOUGH_CREDITS');
    expect(logged).not.toContain('470000001');
    expect(logged).not.toContain('482915');
  });

  it('une erreur HTTP est un échec', async () => {
    global.fetch.mockResolvedValue(infobipReply(undefined, { ok: false, httpStatus: 401 }));
    await expect(sendOtp(PHONE_BE, '482915')).rejects.toThrow('SMS non envoyé');
  });
});

describe('sendOtp (SMSBOX)', () => {
  const saved = { ...process.env };
  let logError;

  const smsboxReply = (body, { ok = true, status = 200 } = {}) => ({ ok, status, json: async () => body });

  beforeEach(() => {
    process.env.OTP_BYPASS_ENABLED = 'false';
    process.env.SMSBOX_API_KEY = 'cle-smsbox';
    process.env.INFOBIP_BASE_URL = 'https://example.api.infobip.com';
    process.env.INFOBIP_API_KEY = 'cle-infobip';
    process.env.SMS_SENDERS = '+32:ROPE,+352:ROPE';
    global.fetch = jest.fn().mockResolvedValue(smsboxReply({ code: 100, message: [{ msgid: 1, type: 'SMS' }] }));
    logError = jest.spyOn(logger, 'error').mockImplementation(() => logger);
  });

  afterEach(() => {
    process.env = { ...saved };
    delete global.fetch;
    logError.mockRestore();
  });

  const sent = () => JSON.parse(global.fetch.mock.calls[0][1].body);

  it('passe par SMSBOX dès que sa clé est là, même si Infobip est configuré', async () => {
    await expect(sendOtp(PHONE_BE, '482915')).resolves.toEqual({ success: true });

    expect(global.fetch).toHaveBeenCalledTimes(1);
    const [url, options] = global.fetch.mock.calls[0];
    expect(url).toBe('https://core.smsbox.be/api/v2/message/send');
    expect(options.headers['X-Api-Key']).toBe('cle-smsbox');
    expect(sent().mobile).toBe('32470000001');
    expect(sent().message).toContain('482915');
  });

  it('expéditeur : aucun pour la Belgique (numéro court imposé), celui de la liste ailleurs', async () => {
    await sendOtp(PHONE_BE, '482915');
    expect(sent().from).toBeUndefined();

    global.fetch.mockClear();
    await sendOtp('+352600000003', '482915');
    expect(sent().from).toBe('ROPE');
  });

  it('le texte tient en un SMS et ne contient aucune adresse (SMSBOX refuserait le message)', async () => {
    await sendOtp(PHONE_BE, '482915');
    expect(sent().message.length).toBeLessThanOrEqual(160);
    expect(sent().message).not.toMatch(/https?:|www\.|\w\.[a-z]{2,}/i);
  });

  it('n\'envoie rien vers un pays fermé', async () => {
    await expect(sendOtp(PHONE_FR, '482915')).rejects.toThrow(/pas encore disponible dans ce pays/);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('un code autre que 100 est un échec malgré la réponse 200, sans numéro ni code dans les journaux', async () => {
    global.fetch.mockResolvedValue(smsboxReply({ code: 10, message: `Not enough credits ${PHONE_BE}` }));
    await expect(sendOtp(PHONE_BE, '482915')).rejects.toThrow('SMS non envoyé');

    const logged = JSON.stringify(logError.mock.calls);
    expect(logged).toContain('"code":10');
    for (const secret of ['470000001', '482915', 'cle-smsbox']) expect(logged).not.toContain(secret);
  });

  it('limite atteinte (429) ou réponse illisible : échec', async () => {
    global.fetch.mockResolvedValue(smsboxReply({ code: 24 }, { ok: false, status: 429 }));
    await expect(sendOtp(PHONE_BE, '482915')).rejects.toThrow('SMS non envoyé');

    global.fetch.mockResolvedValue({ ok: true, status: 200, json: async () => { throw new Error('html'); } });
    await expect(sendOtp(PHONE_BE, '482915')).rejects.toThrow('SMS non envoyé');
  });
});
