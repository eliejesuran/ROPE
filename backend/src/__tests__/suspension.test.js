// Suspension d'un compte après signalement (posée et levée par deploy/reports.sh).
const request = require('supertest');
const { createApp } = require('../app');
const { pool, initDB } = require('../models/db');
const smsService = require('../services/sms');
const { createUserAndLogin, TEST_PUBLIC_KEY } = require('./helpers/auth');

jest.mock('../services/redis');
jest.mock('../services/websocket', () => ({
  getIO: () => ({ to: () => ({ emit: jest.fn() }) }),
  initWebSocket: jest.fn(),
  isOnline: jest.fn().mockReturnValue(true),
}));

let app;

beforeAll(async () => {
  await initDB();
  app = createApp();
});

beforeEach(async () => {
  await pool.query('DELETE FROM otp_codes');
  await pool.query('DELETE FROM users'); // cascades conversations, messages
});

afterEach(() => jest.restoreAllMocks());

const suspend = (id) => pool.query('UPDATE users SET suspended_at = NOW() WHERE id = $1', [id]);
const lift = (id) => pool.query('UPDATE users SET suspended_at = NULL WHERE id = $1', [id]);
const bearer = (u) => ({ Authorization: `Bearer ${u.token}` });

describe('compte suspendu', () => {
  it('ses jetons sont refusés dès la suspension, et acceptés de nouveau après la levée', async () => {
    const a = await createUserAndLogin(app, '+32471000001');
    await request(app).get('/api/contacts/conversations').set(bearer(a)).expect(200);

    await suspend(a.user.id);
    const res = await request(app).get('/api/contacts/conversations').set(bearer(a));
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Compte suspendu');

    const refresh = await request(app).post('/api/auth/refresh').set(bearer(a));
    expect(refresh.status).toBe(401);
    expect(refresh.body.token).toBeUndefined();

    await lift(a.user.id);
    await request(app).get('/api/contacts/conversations').set(bearer(a)).expect(200);
  });

  it('ne reçoit aucun code, et aucun SMS ne part', async () => {
    const phone = '+32471000002';
    const a = await createUserAndLogin(app, phone);
    await suspend(a.user.id);
    const sms = jest.spyOn(smsService, 'sendOtp');

    const res = await request(app).post('/api/auth/request-otp').send({ phone });
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/suspendu/);
    expect(res.body.devCode).toBeUndefined();
    expect(sms).not.toHaveBeenCalled();
  });

  it('un code obtenu avant la suspension n\'ouvre pas de session', async () => {
    const phone = '+32471000003';
    const a = await createUserAndLogin(app, phone);
    await request(app).post('/api/auth/request-otp').send({ phone }).expect(200);
    await suspend(a.user.id);

    const res = await request(app)
      .post('/api/auth/verify-otp')
      .send({ phone, code: process.env.OTP_BYPASS_CODE, publicKey: TEST_PUBLIC_KEY });
    expect(res.status).toBe(403);
    expect(res.body.token).toBeUndefined();
  });

  it('n\'est plus trouvable, et ne reçoit plus de messages', async () => {
    const a = await createUserAndLogin(app, '+32471000004');
    const b = await createUserAndLogin(app, '+32471000005');
    const found = await request(app)
      .post('/api/contacts/find').set(bearer(a)).send({ phone: '+32471000005' });
    const convId = found.body.conversationId;

    await suspend(b.user.id);

    const again = await request(app)
      .post('/api/contacts/find').set(bearer(a)).send({ phone: '+32471000005' });
    expect(again.status).toBe(404);

    const send = await request(app)
      .post('/api/messages').set(bearer(a))
      .send({ conversationId: convId, ciphertext: 'Y2lwaGVy', iv: 'aXY=' });
    expect(send.status).toBe(403);
    expect(send.body.error).toBe('Message impossible à envoyer');
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM messages WHERE conversation_id = $1', [convId]);
    expect(rows[0].n).toBe(0);
  });

  it('les autres comptes ne sont pas touchés', async () => {
    const a = await createUserAndLogin(app, '+32471000006');
    const b = await createUserAndLogin(app, '+32471000007');
    await suspend(a.user.id);
    await request(app).get('/api/contacts/conversations').set(bearer(b)).expect(200);
    await request(app).post('/api/auth/request-otp').send({ phone: '+32471000007' }).expect(200);
  });
});
