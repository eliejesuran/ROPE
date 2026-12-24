// Signalement et blocage entre utilisateurs.
const request = require('supertest');
const { createApp } = require('../app');
const { pool, initDB } = require('../models/db');
const { createUserAndLogin } = require('./helpers/auth');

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
  await pool.query('DELETE FROM users'); // cascades conversations, messages, blocks
  await pool.query('DELETE FROM reports');
});

// A et B ont une conversation ; C n'en a aucune avec eux
async function setup() {
  const a = await createUserAndLogin(app, '+32471111111');
  const b = await createUserAndLogin(app, '+32472222222');
  const c = await createUserAndLogin(app, '+32473333333');
  const found = await request(app)
    .post('/api/contacts/find')
    .set('Authorization', `Bearer ${a.token}`)
    .send({ phone: '+32472222222' });
  return { a, b, c, convId: found.body.conversationId };
}

const CIPHER = { ciphertext: 'Y2lwaGVy', iv: 'aXY=' };

// ── Signalement ───────────────────────────────────────────────────────────────

describe('POST /api/moderation/reports', () => {
  it('enregistre le signalement avec le contact comme cible', async () => {
    const { a, b, convId } = await setup();

    const res = await request(app)
      .post('/api/moderation/reports')
      .set('Authorization', `Bearer ${a.token}`)
      .send({ conversationId: convId, reason: 'harassment', details: 'Messages menaçants' });

    expect(res.status).toBe(201);
    const { rows } = await pool.query('SELECT * FROM reports');
    expect(rows).toHaveLength(1);
    expect(rows[0].reporter_id).toBe(a.user.id);
    expect(rows[0].reported_id).toBe(b.user.id);
    expect(rows[0].reason).toBe('harassment');
    expect(rows[0].details).toBe('Messages menaçants');
  });

  it('refuse un motif inconnu', async () => {
    const { a, convId } = await setup();
    const res = await request(app)
      .post('/api/moderation/reports')
      .set('Authorization', `Bearer ${a.token}`)
      .send({ conversationId: convId, reason: 'n-importe-quoi' });
    expect(res.status).toBe(400);
  });

  it('refuse des précisions de plus de 500 caractères', async () => {
    const { a, convId } = await setup();
    const res = await request(app)
      .post('/api/moderation/reports')
      .set('Authorization', `Bearer ${a.token}`)
      .send({ conversationId: convId, reason: 'other', details: 'x'.repeat(501) });
    expect(res.status).toBe(400);
  });

  it('refuse un identifiant de conversation mal formé', async () => {
    const { a } = await setup();
    const res = await request(app)
      .post('/api/moderation/reports')
      .set('Authorization', `Bearer ${a.token}`)
      .send({ conversationId: "'; DROP TABLE users; --", reason: 'spam' });
    expect(res.status).toBe(400);
  });

  it('refuse à quelqu\'un qui n\'est pas participant de la conversation', async () => {
    const { c, convId } = await setup();
    const res = await request(app)
      .post('/api/moderation/reports')
      .set('Authorization', `Bearer ${c.token}`)
      .send({ conversationId: convId, reason: 'spam' });
    expect(res.status).toBe(403);
  });

  it('exige une authentification', async () => {
    const { convId } = await setup();
    const res = await request(app)
      .post('/api/moderation/reports')
      .send({ conversationId: convId, reason: 'spam' });
    expect(res.status).toBe(401);
  });
});

// ── Blocage ───────────────────────────────────────────────────────────────────

describe('blocage entre utilisateurs', () => {
  it('bloque un contact avec qui on a une conversation, et la liste le reflète', async () => {
    const { a, b } = await setup();

    const res = await request(app)
      .post('/api/moderation/blocks')
      .set('Authorization', `Bearer ${a.token}`)
      .send({ userId: b.user.id });
    expect(res.status).toBe(201);

    const list = await request(app)
      .get('/api/moderation/blocks')
      .set('Authorization', `Bearer ${a.token}`);
    expect(list.body.blockedIds).toEqual([b.user.id]);
  });

  it('est idempotent', async () => {
    const { a, b } = await setup();
    await request(app).post('/api/moderation/blocks').set('Authorization', `Bearer ${a.token}`).send({ userId: b.user.id });
    const again = await request(app).post('/api/moderation/blocks').set('Authorization', `Bearer ${a.token}`).send({ userId: b.user.id });
    expect(again.status).toBe(201);
  });

  it('refuse de se bloquer soi-même', async () => {
    const { a } = await setup();
    const res = await request(app)
      .post('/api/moderation/blocks')
      .set('Authorization', `Bearer ${a.token}`)
      .send({ userId: a.user.id });
    expect(res.status).toBe(400);
  });

  it('refuse de bloquer quelqu\'un sans conversation commune', async () => {
    const { a, c } = await setup();
    const res = await request(app)
      .post('/api/moderation/blocks')
      .set('Authorization', `Bearer ${a.token}`)
      .send({ userId: c.user.id });
    expect(res.status).toBe(404);
  });

  it('débloque', async () => {
    const { a, b } = await setup();
    await request(app).post('/api/moderation/blocks').set('Authorization', `Bearer ${a.token}`).send({ userId: b.user.id });

    const res = await request(app)
      .delete(`/api/moderation/blocks/${b.user.id}`)
      .set('Authorization', `Bearer ${a.token}`);
    expect(res.status).toBe(200);

    const list = await request(app).get('/api/moderation/blocks').set('Authorization', `Bearer ${a.token}`);
    expect(list.body.blockedIds).toEqual([]);
  });
});

// ── Effet du blocage sur les envois ──────────────────────────────────────────

describe('effet du blocage sur les messages', () => {
  it('empêche le contact bloqué d\'envoyer un message, et rien n\'est stocké', async () => {
    const { a, b, convId } = await setup();
    await request(app).post('/api/moderation/blocks').set('Authorization', `Bearer ${a.token}`).send({ userId: b.user.id });

    const res = await request(app)
      .post('/api/messages')
      .set('Authorization', `Bearer ${b.token}`)
      .send({ conversationId: convId, ...CIPHER });

    expect(res.status).toBe(403);
    expect(res.body.error).toBe('Message impossible à envoyer');
    const { rows } = await pool.query('SELECT COUNT(*)::int AS n FROM messages WHERE conversation_id = $1', [convId]);
    expect(rows[0].n).toBe(0);
  });

  it('empêche aussi celui qui a bloqué d\'envoyer', async () => {
    const { a, b, convId } = await setup();
    await request(app).post('/api/moderation/blocks').set('Authorization', `Bearer ${a.token}`).send({ userId: b.user.id });

    const res = await request(app)
      .post('/api/messages')
      .set('Authorization', `Bearer ${a.token}`)
      .send({ conversationId: convId, ...CIPHER });
    expect(res.status).toBe(403);
  });

  it('rétablit les échanges après déblocage', async () => {
    const { a, b, convId } = await setup();
    await request(app).post('/api/moderation/blocks').set('Authorization', `Bearer ${a.token}`).send({ userId: b.user.id });
    await request(app).delete(`/api/moderation/blocks/${b.user.id}`).set('Authorization', `Bearer ${a.token}`);

    const res = await request(app)
      .post('/api/messages')
      .set('Authorization', `Bearer ${b.token}`)
      .send({ conversationId: convId, ...CIPHER });
    expect(res.status).toBe(201);
  });

  it('ne bloque pas les autres conversations', async () => {
    const { a, b, c } = await setup();
    await request(app).post('/api/moderation/blocks').set('Authorization', `Bearer ${a.token}`).send({ userId: b.user.id });

    // C écrit à A dans une autre conversation : non concerné
    const found = await request(app)
      .post('/api/contacts/find')
      .set('Authorization', `Bearer ${c.token}`)
      .send({ phone: '+32471111111' });
    const res = await request(app)
      .post('/api/messages')
      .set('Authorization', `Bearer ${c.token}`)
      .send({ conversationId: found.body.conversationId, ...CIPHER });
    expect(res.status).toBe(201);
  });
});
