// Alertes de modération : notification aux numéros de MODERATION_ALERT_PHONES,
// à chaque signalement et au rappel du matin.
const request = require('supertest');
const { createApp } = require('../app');
const { pool, initDB } = require('../models/db');
const { sendPushNotifications } = require('../services/push');
const { remindPendingReports } = require('../services/moderationAlerts');
const { createUserAndLogin } = require('./helpers/auth');

jest.mock('../services/push', () => ({ sendPushNotifications: jest.fn() }));
jest.mock('../services/redis');
jest.mock('../services/websocket', () => ({
  getIO: () => ({ to: () => ({ emit: jest.fn() }) }),
  initWebSocket: jest.fn(),
  isOnline: jest.fn().mockReturnValue(true),
}));

const MOD_PHONE = '+32479000001';
const MOD_TOKEN = 'ExponentPushToken[moderateur]';
let app;

beforeAll(async () => {
  await initDB();
  app = createApp();
});

beforeEach(async () => {
  await pool.query('DELETE FROM otp_codes');
  await pool.query('DELETE FROM users');
  await pool.query('DELETE FROM reports');
  sendPushNotifications.mockReset();
  process.env.MODERATION_ALERT_PHONES = MOD_PHONE;
});

afterAll(() => {
  delete process.env.MODERATION_ALERT_PHONES;
});

// Le modérateur a un compte ROPE avec les notifications ; A signale B.
async function setup() {
  const mod = await createUserAndLogin(app, MOD_PHONE);
  await request(app).post('/api/push/register')
    .set('Authorization', `Bearer ${mod.token}`)
    .send({ token: MOD_TOKEN, platform: 'ios' }).expect(200);
  const a = await createUserAndLogin(app, '+32479000002');
  await createUserAndLogin(app, '+32479000003');
  const found = await request(app).post('/api/contacts/find')
    .set('Authorization', `Bearer ${a.token}`).send({ phone: '+32479000003' });
  return { a, convId: found.body.conversationId };
}

const report = (a, convId) => request(app).post('/api/moderation/reports')
  .set('Authorization', `Bearer ${a.token}`)
  .send({ conversationId: convId, reason: 'spam', details: 'détail privé' });

describe('alerte à chaque signalement', () => {
  it('prévient le modérateur, sans aucune donnée du signalement', async () => {
    const { a, convId } = await setup();
    await report(a, convId).expect(201);

    expect(sendPushNotifications).toHaveBeenCalledTimes(1);
    const [tokens, message] = sendPushNotifications.mock.calls[0];
    expect(tokens).toEqual([MOD_TOKEN]);
    expect(JSON.stringify(message)).not.toMatch(/détail privé|spam|\+3247/);
  });

  it('sans modérateur configuré, rien n\'est envoyé et le signalement passe', async () => {
    const { a, convId } = await setup();
    process.env.MODERATION_ALERT_PHONES = '';
    await report(a, convId).expect(201);
    expect(sendPushNotifications).not.toHaveBeenCalled();
  });

  it('un échec de l\'alerte ne fait pas échouer le signalement', async () => {
    const { a, convId } = await setup();
    sendPushNotifications.mockRejectedValueOnce(new Error('Expo indisponible'));
    await report(a, convId).expect(201);
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM reports');
    expect(rows[0].n).toBe(1);
  });
});

describe('rappel du matin', () => {
  it('rappelle les signalements non traités, et se tait quand tout est traité', async () => {
    const { a, convId } = await setup();
    await report(a, convId).expect(201);
    await report(a, convId).expect(201);
    sendPushNotifications.mockReset();

    expect(await remindPendingReports()).toBe(1);
    expect(sendPushNotifications.mock.calls[0][1].body).toMatch(/^2 signalement\(s\) à traiter/);

    await pool.query('UPDATE reports SET handled_at = NOW()');
    sendPushNotifications.mockReset();
    expect(await remindPendingReports()).toBe(0);
    expect(sendPushNotifications).not.toHaveBeenCalled();
  });
});
