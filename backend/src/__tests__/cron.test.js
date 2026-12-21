// Tâches planifiées : purge des messages éphémères et des codes SMS expirés
// (promesses de la politique de confidentialité, section 3).
const request = require('supertest');
const { createApp } = require('../app');
const { pool, initDB } = require('../models/db');
const { purgeExpiredMessages, purgeExpiredOtpCodes, purgeHandledReports } = require('../services/cron');
const { TEST_PUBLIC_KEY } = require('./helpers/auth');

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

describe('purgeExpiredOtpCodes', () => {
  it('supprime les codes expirés, utilisés ou non, et garde les codes valides', async () => {
    await pool.query(
      `INSERT INTO otp_codes (phone_hash, code_hash, expires_at, used) VALUES
         ('h_expire', 'c1', NOW() - INTERVAL '1 minute', FALSE),
         ('h_utilise', 'c2', NOW() - INTERVAL '1 hour', TRUE),
         ('h_valide', 'c3', NOW() + INTERVAL '5 minutes', FALSE)`
    );

    expect(await purgeExpiredOtpCodes()).toBe(2);

    const { rows } = await pool.query('SELECT phone_hash FROM otp_codes');
    expect(rows.map((r) => r.phone_hash)).toEqual(['h_valide']);
  });

  it('un code encore valide fonctionne après la purge', async () => {
    const phone = '+32471234500';
    await request(app).post('/api/auth/request-otp').send({ phone }).expect(200);

    expect(await purgeExpiredOtpCodes()).toBe(0);

    const res = await request(app)
      .post('/api/auth/verify-otp')
      .send({ phone, code: process.env.OTP_BYPASS_CODE, publicKey: TEST_PUBLIC_KEY });
    expect(res.status).toBe(200);
  });

  it('ne fait rien quand aucun code n\'a expiré', async () => {
    expect(await purgeExpiredOtpCodes()).toBe(0);
  });
});

describe('purgeExpiredMessages', () => {
  it('efface le contenu des messages expirés et laisse les autres intacts', async () => {
    const { rows: users } = await pool.query(
      `INSERT INTO users (phone_hash, phone_last4, public_key) VALUES
         ('h_a', '0001', 'pk'), ('h_b', '0002', 'pk') RETURNING id`
    );
    const { rows: [conv] } = await pool.query(
      'INSERT INTO conversations (participant_a, participant_b) VALUES ($1, $2) RETURNING id',
      [users[0].id, users[1].id]
    );
    await pool.query(
      `INSERT INTO messages (conversation_id, sender_id, ciphertext, iv, expires_at) VALUES
         ($1, $2, 'expire', 'iv1', NOW() - INTERVAL '1 second'),
         ($1, $2, 'futur', 'iv2', NOW() + INTERVAL '1 hour'),
         ($1, $2, 'permanent', 'iv3', NULL)`,
      [conv.id, users[0].id]
    );

    expect(await purgeExpiredMessages()).toBe(1);
    expect(await purgeExpiredMessages()).toBe(0); // déjà purgé : rien à refaire

    const { rows } = await pool.query(
      'SELECT ciphertext, iv, deleted_at IS NOT NULL AS supprime FROM messages ORDER BY ciphertext'
    );
    expect(rows).toEqual([
      { ciphertext: '', iv: '', supprime: true },
      { ciphertext: 'futur', iv: 'iv2', supprime: false },
      { ciphertext: 'permanent', iv: 'iv3', supprime: false },
    ]);
  });
});

describe('purgeHandledReports', () => {
  it('supprime les signalements traités depuis plus de 12 mois, garde les autres', async () => {
    await pool.query('DELETE FROM reports');
    await pool.query(
      `INSERT INTO reports (reason, details, created_at, handled_at) VALUES
         ('spam', 'traité il y a 13 mois', NOW() - INTERVAL '14 months', NOW() - INTERVAL '13 months'),
         ('spam', 'traité il y a 11 mois', NOW() - INTERVAL '12 months', NOW() - INTERVAL '11 months'),
         ('spam', 'jamais traité, reçu il y a 2 ans', NOW() - INTERVAL '2 years', NULL)`
    );

    expect(await purgeHandledReports()).toBe(1);

    const { rows } = await pool.query('SELECT details FROM reports ORDER BY details');
    expect(rows.map((r) => r.details)).toEqual([
      'jamais traité, reçu il y a 2 ans',
      'traité il y a 11 mois',
    ]);
  });
});
