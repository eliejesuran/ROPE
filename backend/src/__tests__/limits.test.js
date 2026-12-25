/** Plafonds : ce qu'un seul compte peut occuper ou déclencher. */
const crypto = require('crypto');
const request = require('supertest');
const { createApp } = require('../app');
const { pool, initDB } = require('../models/db');
const { getRedis } = require('../services/redis');
const smsService = require('../services/sms');
const media = require('../services/media');
const { purgeDeletedMessages } = require('../services/cron');
const { createUserAndLogin } = require('./helpers/auth');

jest.mock('../services/redis');
jest.mock('../services/websocket', () => ({
  getIO: () => ({ to: () => ({ emit: jest.fn() }) }),
  initWebSocket: jest.fn(),
  isOnline: jest.fn().mockReturnValue(true),
  dropClosedSessions: jest.fn(),
}));

let app, a, b, conv;
const as = (u, method, path) => request(app)[method](path).set('Authorization', `Bearer ${u.token}`);

beforeAll(async () => { await initDB(); app = createApp(); });
beforeEach(async () => {
  await pool.query('DELETE FROM otp_codes');
  await pool.query('DELETE FROM conversations');
  await pool.query('DELETE FROM users');
  a = await createUserAndLogin(app, '+32471000001');
  b = await createUserAndLogin(app, '+32471000002');
  conv = (await as(a, 'post', '/api/contacts/find').send({ phone: '+32471000002' })).body.conversationId;
});
afterEach(() => jest.restoreAllMocks());
afterAll(() => pool.end());

const send = (ciphertext = 'abc') => as(a, 'post', '/api/messages').send({ conversationId: conv, ciphertext, iv: 'x' });
const upload = (size, u = a) => as(u, 'put', `/api/media/${crypto.randomUUID()}?conversationId=${conv}`)
  .set('Content-Type', 'application/octet-stream').send(Buffer.alloc(size, 7));

describe('place occupée', () => {
  it('messages : 20 Mo par jour et par compte, puis 429 (l\'app réessaie)', async () => {
    expect((await send()).status).toBe(201);
    await getRedis().incrBy(`messages:bytes:${a.user.id}`, 20 * 1024 * 1024);
    expect((await send()).status).toBe(429);
    const reply = await as(b, 'post', '/api/messages').send({ conversationId: conv, ciphertext: 'abc', iv: 'x' });
    expect(reply.status).toBe(201);
  });

  it('fichiers pas encore reçus : 100 Mo par compte, les autres gardent leur place', async () => {
    const id = crypto.randomUUID();
    await media.store({ id, ownerId: a.user.id, conversationId: conv, data: Buffer.from('x') });
    await pool.query('UPDATE media SET size = $2 WHERE id = $1', [id, 100 * 1024 * 1024]);
    expect((await upload(1000)).status).toBe(507);
    expect((await upload(1000, b)).status).toBe(201);
  });

  it('fichiers envoyés en même temps : trois par compte, et la place se libère', async () => {
    const places = [1, 2, 3].map(() => media.startUpload(a.user.id));
    expect(places.every(Boolean)).toBe(true);
    expect((await upload(1000)).status).toBe(503);
    expect((await upload(1000, b)).status).toBe(201);
    places.forEach((free) => { free(); free(); });
    for (let i = 0; i < 5; i++) expect((await upload(1000)).status).toBe(201);
  });

  it('clés à usage unique : 200 gardées au plus', async () => {
    for (let k = 0; k < 4; k++) {
      const oneTimePreKeys = Array.from({ length: 90 }, (_, i) => ({ id: k * 100 + i, pub: 'p' }));
      expect((await as(a, 'put', '/api/keys/bundle').send({
        ikPub: 'i', ikSigningPub: 's', spkPub: 'p', spkSig: 'g', spkId: 1, oneTimePreKeys,
      })).status).toBe(200);
    }
    expect((await as(a, 'get', '/api/keys/status')).body.opkCount).toBe(180);
  });
});

describe('ce qui part vers d\'autres', () => {
  it('signalements : 20 par jour et par compte', async () => {
    const report = () => as(a, 'post', '/api/moderation/reports').send({ conversationId: conv, reason: 'spam' });
    for (let i = 0; i < 20; i++) expect((await report()).status).toBe(201);
    expect((await report()).status).toBe(429);
  });

  it('notifications : les cinq derniers appareils, et seulement de vrais jetons', async () => {
    const register = (token) => as(a, 'post', '/api/push/register').send({ token, platform: 'ios' });
    for (let i = 0; i < 7; i++) expect((await register(`ExponentPushToken[${i}]`)).status).toBe(200);
    const { rows } = await pool.query('SELECT token FROM device_tokens WHERE user_id = $1 ORDER BY token', [a.user.id]);
    expect(rows.map((r) => r.token)).toEqual([2, 3, 4, 5, 6].map((i) => `ExponentPushToken[${i}]`));
    for (const bad of [{ a: 1 }, ['ExponentPushToken[x]'], 'autre chose', `ExponentPushToken[${'x'.repeat(300)}]`]) {
      expect((await register(bad)).status).toBe(400);
    }
  });

  describe('codes par SMS', () => {
    const phone = '+32471000009';
    const env = { ...process.env };
    let counts, sms;
    beforeEach(() => {
      process.env.OTP_BYPASS_ENABLED = 'false';
      counts = {};
      jest.spyOn(getRedis(), 'incr').mockImplementation(async (key) => (counts[key.split(':')[1]] ?? 1));
      sms = jest.spyOn(smsService, 'sendOtp').mockResolvedValue({ success: true });
    });
    afterEach(() => { process.env = { ...env }; });
    const ask = () => request(app).post('/api/auth/request-otp').send({ phone });

    it('10 par jour et par numéro', async () => {
      counts.day = 10;
      expect((await ask()).status).toBe(200);
      counts.day = 11;
      expect((await ask()).status).toBe(429);
      expect(sms).toHaveBeenCalledTimes(1);
    });

    it('plafond du jour, tous numéros confondus', async () => {
      process.env.SMS_MAX_PER_DAY = '3';
      counts.sms = 4;
      expect((await ask()).status).toBe(503);
      expect(sms).not.toHaveBeenCalled();
    });

    it('un compte de revue ne compte pas dans les SMS', async () => {
      process.env.REVIEW_ACCOUNTS = `${phone}:482915`;
      counts.sms = 100000;
      counts.day = 20;
      expect((await ask()).status).toBe(200);
      counts.day = 21;
      expect((await ask()).status).toBe(429);
    });

    it('compteurs indisponibles : aucun SMS', async () => {
      getRedis().incr.mockRejectedValue(new Error('panne'));
      expect((await ask()).status).toBe(503);
      expect(sms).not.toHaveBeenCalled();
    });
  });
});

describe('entrées', () => {
  it('caractère nul : 400 partout', async () => {
    const nul = 'a\u0000b';
    const cases = [
      ['post', '/api/messages', { conversationId: conv, ciphertext: nul, iv: 'x' }],
      ['post', '/api/moderation/reports', { conversationId: conv, reason: 'spam', details: nul }],
      ['put', '/api/keys/bundle', { ikPub: nul, ikSigningPub: 's', spkPub: 'p', spkSig: 'g', spkId: 1 }],
      ['delete', '/api/push/unregister', { token: nul }],
    ];
    for (const [method, path, body] of cases) expect((await as(a, method, path).send(body)).status).toBe(400);
    expect((await as(a, 'get', `/api/messages/${conv}?before=-271821-04-20T00:00:00.000Z`)).status).toBe(400);
  });

  it('nom : invisible ou à l\'envers refusé ou nettoyé, emoji composé gardé', async () => {
    const name = (displayName) => as(a, 'patch', '/api/account/display-name').send({ displayName });
    for (const empty of ['\u200b\u200b', '\u3164', '\u2060', '\u200d']) expect((await name(empty)).status).toBe(400);
    expect((await name('Al\u200bice\u061c')).body.displayName).toBe('Alice');
    expect((await name('Zoé 👩‍🚀')).body.displayName).toBe('Zoé 👩‍🚀');
  });
});

describe('messages effacés', () => {
  it('leurs dates disparaissent après 30 jours, la conversation reste visible', async () => {
    const [old, recent] = [(await send()).body.id, (await send()).body.id];
    await pool.query(`UPDATE messages SET deleted_at = NOW() - INTERVAL '31 days' WHERE id = $1`, [old]);
    await pool.query('UPDATE messages SET deleted_at = NOW() WHERE id = $1', [recent]);
    expect(await purgeDeletedMessages()).toBe(1);
    await pool.query(`UPDATE messages SET deleted_at = NOW() - INTERVAL '31 days'`);
    expect(await purgeDeletedMessages()).toBe(1);
    const { conversations } = (await as(b, 'get', '/api/contacts/conversations')).body;
    expect(conversations.map((c) => c.conversation_id)).toEqual([conv]);
  });
});
