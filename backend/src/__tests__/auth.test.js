const request = require('supertest');
const { createApp } = require('../app');
const { pool, initDB } = require('../models/db');
const { createUserAndLogin, TEST_PUBLIC_KEY } = require('./helpers/auth');

jest.mock('../services/websocket', () => ({
  getIO: () => ({ to: () => ({ emit: jest.fn() }) }),
  initWebSocket: jest.fn(),
  isOnline: jest.fn().mockReturnValue(true),
}));

const mockRedis = {
  incr: jest.fn().mockResolvedValue(1),
  expire: jest.fn().mockResolvedValue(1),
};
jest.mock('../services/redis', () => ({
  getRedis: () => mockRedis,
  initRedis: jest.fn(),
}));

let app;

beforeAll(async () => {
  await initDB();
  app = createApp();
});

beforeEach(async () => {
  mockRedis.incr.mockResolvedValue(1);
  mockRedis.expire.mockResolvedValue(1);
  await pool.query('DELETE FROM otp_codes');
  await pool.query('DELETE FROM users');
});

// ── Request OTP ───────────────────────────────────────────────────────────────

describe('POST /api/auth/request-otp', () => {
  it('accepts a valid E.164 phone and returns devCode in bypass mode', async () => {
    const res = await request(app)
      .post('/api/auth/request-otp')
      .send({ phone: '+32471234567' });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.expiresIn).toBe(300);
    expect(res.body.devCode).toBe('123456');
  });

  it('strips spaces and dashes from phone number', async () => {
    const res = await request(app)
      .post('/api/auth/request-otp')
      .send({ phone: '+32 471 234 567' });
    expect(res.status).toBe(200);
  });

  it('rejects a phone without + prefix', async () => {
    const res = await request(app)
      .post('/api/auth/request-otp')
      .send({ phone: '0471234567' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/^Numéro invalide/);
  });

  it('rejects a missing phone field', async () => {
    const res = await request(app)
      .post('/api/auth/request-otp')
      .send({});
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Entrez votre numéro de téléphone.');
  });

  it('une panne ne montre aucun détail interne', async () => {
    const sms = require('../services/sms');
    const send = jest.spyOn(sms, 'sendOtp').mockRejectedValueOnce(new Error('connect ECONNREFUSED 10.0.0.1'));
    const res = await request(app).post('/api/auth/request-otp').send({ phone: '+32471234567' });
    send.mockRestore();
    expect(res.status).toBe(500);
    expect(res.body.error).toMatch(/^Le code n'a pas pu être envoyé/);
  });

  it('refuse un numéro ou un code qui n\'est pas du texte', async () => {
    expect((await request(app).post('/api/auth/request-otp').send({ phone: 32471234567 })).status).toBe(400);
    expect((await request(app).post('/api/auth/verify-otp')
      .send({ phone: '+32471234567', code: 123456, publicKey: TEST_PUBLIC_KEY })).status).toBe(400);
  });

  it('rate-limits after 5 OTP requests in 10 minutes', async () => {
    mockRedis.incr.mockResolvedValueOnce(6);

    const res = await request(app)
      .post('/api/auth/request-otp')
      .send({ phone: '+32471234567' });

    expect(res.status).toBe(429);
    expect(res.body.error).toMatch(/^Trop de codes demandés/);
  });
});

// ── Verify OTP ────────────────────────────────────────────────────────────────

describe('POST /api/auth/verify-otp', () => {
  const phone = '+32471234567';

  beforeEach(async () => {
    await request(app).post('/api/auth/request-otp').send({ phone });
  });

  it('returns a JWT and user info on correct OTP', async () => {
    const res = await request(app)
      .post('/api/auth/verify-otp')
      .send({ phone, code: '123456', publicKey: TEST_PUBLIC_KEY });

    expect(res.status).toBe(200);
    expect(res.body.token).toBeDefined();
    expect(res.body.user.phoneLast4).toBe('4567');
    expect(res.body.user.id).toBeDefined();
    // Server must never echo the full phone number
    expect(JSON.stringify(res.body)).not.toContain('32471234567');
  });

  it('rejects a wrong OTP code', async () => {
    const res = await request(app)
      .post('/api/auth/verify-otp')
      .send({ phone, code: '000000', publicKey: TEST_PUBLIC_KEY });

    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Ce code est faux ou a expiré.');
  });

  it('OTP cannot be reused after successful login', async () => {
    await request(app)
      .post('/api/auth/verify-otp')
      .send({ phone, code: '123456', publicKey: TEST_PUBLIC_KEY });

    const res = await request(app)
      .post('/api/auth/verify-otp')
      .send({ phone, code: '123456', publicKey: TEST_PUBLIC_KEY });

    expect(res.status).toBe(401);
  });

  it('rejects when phone, code, or publicKey is missing', async () => {
    const res = await request(app)
      .post('/api/auth/verify-otp')
      .send({ phone, code: '123456' }); // missing publicKey

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/required/);
  });

  it('second login with same phone updates publicKey (upsert)', async () => {
    const newKey = Buffer.from('rope-new-public-key-32bytes-xxxxx').toString('base64');

    await request(app)
      .post('/api/auth/verify-otp')
      .send({ phone, code: '123456', publicKey: TEST_PUBLIC_KEY });

    // Request a second OTP and re-login with a new public key
    await pool.query('DELETE FROM otp_codes');
    await request(app).post('/api/auth/request-otp').send({ phone });
    const res = await request(app)
      .post('/api/auth/verify-otp')
      .send({ phone, code: '123456', publicKey: newKey });

    expect(res.status).toBe(200);
    const { rows } = await pool.query('SELECT public_key FROM users WHERE phone_last4 = $1', ['4567']);
    expect(rows[0].public_key).toBe(newKey);
  });
});

// ── Refresh token ─────────────────────────────────────────────────────────────

describe('POST /api/auth/refresh', () => {
  it('issues a new valid JWT for a valid token', async () => {
    const { token } = await createUserAndLogin(app, '+32471234567');

    const res = await request(app)
      .post('/api/auth/refresh')
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.token).toBeDefined();
    // JWT structure: header.payload.signature
    expect(res.body.token.split('.')).toHaveLength(3);
  });

  it('rejects an invalid token', async () => {
    const res = await request(app)
      .post('/api/auth/refresh')
      .set('Authorization', 'Bearer not.a.real.token');

    expect(res.status).toBe(401);
  });

  it('pas de nouveau jeton pour un compte supprimé', async () => {
    const { token } = await createUserAndLogin(app, '+32471234567');
    await request(app).delete('/api/account').set('Authorization', `Bearer ${token}`).expect(200);

    const res = await request(app).post('/api/auth/refresh').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(401);
    expect(res.body.token).toBeUndefined();
  });

  it('rejects a missing Authorization header', async () => {
    const res = await request(app).post('/api/auth/refresh');
    expect(res.status).toBe(401);
  });
});

// ── Isolation par numéro (régression CRIT-1) ─────────────────────────────────

describe('POST /api/auth/verify-otp — isolation par numéro', () => {
  /**
   * La recherche du code ne doit porter QUE sur les OTP du numéro présenté.
   * Elle lisait auparavant les 10 OTP les plus récents de toute la base : dix
   * demandes d'autres numéros pendant les 5 minutes de validité suffisaient à
   * faire échouer un code valide — l'appli devenait inutilisable en charge.
   */
  it('un code reste valable après 10 demandes d\'autres numéros', async () => {
    const victime = '+32471111111';
    await request(app).post('/api/auth/request-otp').send({ phone: victime });

    for (let i = 0; i < 10; i++) {
      await request(app).post('/api/auth/request-otp').send({ phone: `+3348000000${i}` });
    }

    const res = await request(app)
      .post('/api/auth/verify-otp')
      .send({ phone: victime, code: '123456', publicKey: TEST_PUBLIC_KEY });

    expect(res.status).toBe(200);
    expect(res.body.token).toBeDefined();
  });

  it('tient la charge avec 40 demandes concurrentes d\'autres numéros', async () => {
    const victime = '+32472222222';
    await request(app).post('/api/auth/request-otp').send({ phone: victime });

    await Promise.all(
      Array.from({ length: 40 }, (_, i) =>
        request(app).post('/api/auth/request-otp').send({ phone: `+334810${String(i).padStart(5, '0')}` })),
    );

    const res = await request(app)
      .post('/api/auth/verify-otp')
      .send({ phone: victime, code: '123456', publicKey: TEST_PUBLIC_KEY });

    expect(res.status).toBe(200);
  });

  it('le code d\'un numéro ne déverrouille pas un autre numéro', async () => {
    await request(app).post('/api/auth/request-otp').send({ phone: '+32473333333' });

    // Aucun code demandé pour ce numéro-ci
    const res = await request(app)
      .post('/api/auth/verify-otp')
      .send({ phone: '+32474444444', code: '123456', publicKey: TEST_PUBLIC_KEY });

    expect(res.status).toBe(401);
  });

  it('les tentatives ratées ne comptent que sur le code du bon numéro', async () => {
    const autre = '+32475555555';
    const moi   = '+32476666666';
    await request(app).post('/api/auth/request-otp').send({ phone: autre });
    await request(app).post('/api/auth/request-otp').send({ phone: moi });

    // 5 échecs sur l'autre numéro : c'est LUI qui doit être verrouillé
    for (let i = 0; i < 5; i++) {
      await request(app).post('/api/auth/verify-otp')
        .send({ phone: autre, code: '000000', publicKey: TEST_PUBLIC_KEY });
    }

    const bloque = await request(app).post('/api/auth/verify-otp')
      .send({ phone: autre, code: '123456', publicKey: TEST_PUBLIC_KEY });
    expect(bloque.status).toBe(429);

    const moiOk = await request(app).post('/api/auth/verify-otp')
      .send({ phone: moi, code: '123456', publicKey: TEST_PUBLIC_KEY });
    expect(moiOk.status).toBe(200);
  });
});

// ── Production : codes aléatoires et comptes de revue des stores ─────────────

describe('request-otp sans bypass (production) et comptes de revue', () => {
  const smsService = require('../services/sms');
  const REVIEW_PHONE = '+32470000099';
  const REVIEW_CODE = '482915';
  let sendOtp;
  let savedEnv;

  beforeEach(() => {
    savedEnv = {
      OTP_BYPASS_ENABLED: process.env.OTP_BYPASS_ENABLED,
      REVIEW_ACCOUNTS: process.env.REVIEW_ACCOUNTS,
    };
    process.env.OTP_BYPASS_ENABLED = 'false';
    process.env.REVIEW_ACCOUNTS = `${REVIEW_PHONE}:${REVIEW_CODE}`;
    sendOtp = jest.spyOn(smsService, 'sendOtp').mockResolvedValue({ success: true });
  });

  afterEach(() => {
    sendOtp.mockRestore();
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('numéro normal : SMS envoyé avec un code à 6 chiffres, jamais renvoyé par l\'API', async () => {
    const res = await request(app).post('/api/auth/request-otp').send({ phone: '+32471234567' });

    expect(res.status).toBe(200);
    expect(res.body.devCode).toBeUndefined();
    expect(sendOtp).toHaveBeenCalledTimes(1);
    const [to, code] = sendOtp.mock.calls[0];
    expect(to).toBe('+32471234567');
    expect(code).toMatch(/^\d{6}$/);
    expect(code).not.toBe('123456');

    const ok = await request(app).post('/api/auth/verify-otp')
      .send({ phone: '+32471234567', code, publicKey: TEST_PUBLIC_KEY });
    expect(ok.status).toBe(200);
  });

  it('compte de revue : pas de SMS, pas de devCode, le code fixe connecte', async () => {
    const res = await request(app).post('/api/auth/request-otp').send({ phone: '+32 470 00 00 99' });

    expect(res.status).toBe(200);
    expect(res.body.devCode).toBeUndefined();
    expect(sendOtp).not.toHaveBeenCalled();

    const ok = await request(app).post('/api/auth/verify-otp')
      .send({ phone: REVIEW_PHONE, code: REVIEW_CODE, publicKey: TEST_PUBLIC_KEY });
    expect(ok.status).toBe(200);
    expect(ok.body.token).toBeDefined();
  });

  it('le code de revue ne connecte aucun autre numéro', async () => {
    const autre = '+32471111111';
    await request(app).post('/api/auth/request-otp').send({ phone: autre });

    const res = await request(app).post('/api/auth/verify-otp')
      .send({ phone: autre, code: REVIEW_CODE, publicKey: TEST_PUBLIC_KEY });
    expect(res.status).toBe(401);
  });

  it('REVIEW_ACCOUNTS vidé : le numéro de revue redevient un numéro normal', async () => {
    process.env.REVIEW_ACCOUNTS = '';
    await request(app).post('/api/auth/request-otp').send({ phone: REVIEW_PHONE });
    expect(sendOtp).toHaveBeenCalledTimes(1);

    const res = await request(app).post('/api/auth/verify-otp')
      .send({ phone: REVIEW_PHONE, code: REVIEW_CODE, publicKey: TEST_PUBLIC_KEY });
    expect(res.status).toBe(401);
  });
});
