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

jest.mock('../services/push', () => ({
  sendPushNotifications: jest.fn().mockResolvedValue(undefined),
}));

let app;
let userA, userB, conversationId;

beforeAll(async () => {
  await initDB();
  app = createApp();
});

beforeEach(async () => {
  await pool.query('DELETE FROM otp_codes');
  await pool.query('DELETE FROM users'); // cascades conversations + messages

  userA = await createUserAndLogin(app, '+32471111111');
  userB = await createUserAndLogin(app, '+32472222222');

  const res = await request(app)
    .post('/api/contacts/find')
    .set('Authorization', `Bearer ${userA.token}`)
    .send({ phone: '+32472222222' });
  conversationId = res.body.conversationId;
});

// ── Renvoi après une coupure ──────────────────────────────────────────────────

describe('POST /api/messages avec clientId (renvoi après une coupure)', () => {
  const CLIENT_ID = '7b0f9f0e-3c1c-4a55-9d53-0f8b3a1c2d4e';
  const send = (user, body = {}) => request(app)
    .post('/api/messages')
    .set('Authorization', `Bearer ${user.token}`)
    .send({ conversationId, ciphertext: 'dGVzdA==', iv: 'aXY=', clientId: CLIENT_ID, ...body });
  const stored = async () => (await pool.query('SELECT id, client_id FROM messages')).rows;

  it('enregistré une seule fois, même réponse', async () => {
    const first = await send(userA);
    const second = await send(userA);
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);
    expect(await stored()).toHaveLength(1);
  });

  it('deux essais simultanés : une seule ligne', async () => {
    const all = await Promise.all([1, 2, 3, 4, 5].map(() => send(userA)));
    expect(new Set(all.map(r => r.body.id)).size).toBe(1);
    expect(all.map(r => r.status).sort()).toEqual([200, 200, 200, 200, 201]);
    expect(await stored()).toHaveLength(1);
  });

  it('déjà parti puis bloqué : le renvoi n\'est pas annoncé comme refusé', async () => {
    const first = await send(userA);
    await pool.query('INSERT INTO blocks (blocker_id, blocked_id) VALUES ($1, $2)', [userB.user.id, userA.user.id]);
    const second = await send(userA);
    expect(second.status).toBe(200);
    expect(second.body.id).toBe(first.body.id);
  });

  it('le même identifiant chez deux expéditeurs : deux messages', async () => {
    await send(userA);
    expect((await send(userB)).status).toBe(201);
    expect(await stored()).toHaveLength(2);
  });

  it('sans clientId (anciennes versions) : chaque envoi compte', async () => {
    await send(userA, { clientId: undefined });
    await send(userA, { clientId: undefined });
    expect(await stored()).toHaveLength(2);
  });

  it('clientId invalide → 400', async () => {
    for (const clientId of ['abc', 42, {}]) {
      expect((await send(userA, { clientId })).status).toBe(400);
    }
  });

  it('rendu à l\'expéditeur seulement', async () => {
    await send(userA);
    const list = async (u) => {
      const res = await request(app).get(`/api/messages/${conversationId}`)
        .set('Authorization', `Bearer ${u.token}`);
      expect({ status: res.status, error: res.body.error }).toEqual({ status: 200 });
      return res.body.messages;
    };
    expect((await list(userA))[0].client_id).toBe(CLIENT_ID);
    expect((await list(userB))[0].client_id).toBeNull();
  });
});

describe('taille d\'un message', () => {
  const send = (ciphertext) => request(app)
    .post('/api/messages')
    .set('Authorization', `Bearer ${userA.token}`)
    .send({ conversationId, ciphertext, iv: 'aXY=' });

  it('10 000 caractères passent', async () => {
    expect((await send('A'.repeat(40 * 1024))).status).toBe(201);
  });

  it('au-delà de 64 ko : 413 en clair, pas une erreur 500', async () => {
    const res = await send('A'.repeat(70 * 1024));
    expect(res.status).toBe(413);
    expect(res.body.error).toBe('Message trop long');
  });
});

// ── Send message ──────────────────────────────────────────────────────────────

describe('POST /api/messages', () => {
  it('stores ciphertext and returns id + sentAt', async () => {
    const res = await request(app)
      .post('/api/messages')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ conversationId, ciphertext: 'dGVzdC1jaXBoZXJ0ZXh0', iv: 'dGVzdC1pdg==' });

    expect(res.status).toBe(201);
    expect(res.body.id).toBeDefined();
    expect(res.body.sentAt).toBeDefined();
  });

  it('stores and returns ratchet_header (Double Ratchet)', async () => {
    const header = JSON.stringify({ dh: 'dGVzdFB1YktleQ==', n: 0, pn: 0 });

    const sendRes = await request(app)
      .post('/api/messages')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ conversationId, ciphertext: 'dGVzdA==', iv: 'aXY=', ratchetHeader: header });

    expect(sendRes.status).toBe(201);

    const getRes = await request(app)
      .get(`/api/messages/${conversationId}`)
      .set('Authorization', `Bearer ${userA.token}`);

    expect(getRes.body.messages[0].ratchet_header).toBe(header);
  });

  it('ratchet_header is null when not provided (backward compatibility)', async () => {
    await request(app)
      .post('/api/messages')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ conversationId, ciphertext: 'dGVzdA==', iv: 'aXY=' });

    const getRes = await request(app)
      .get(`/api/messages/${conversationId}`)
      .set('Authorization', `Bearer ${userA.token}`);

    expect(getRes.body.messages[0].ratchet_header).toBeNull();
  });

  it('server never stores or returns plaintext', async () => {
    const plaintext = 'super secret message';
    // Simulate: in real app, ciphertext would be AES-encrypted; here we use a string
    // that happens to not be the plaintext to verify server blindness
    const fakeCiphertext = Buffer.from('encrypted:' + plaintext).toString('base64');

    const sendRes = await request(app)
      .post('/api/messages')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ conversationId, ciphertext: fakeCiphertext, iv: 'dGVzdA==' });

    const getRes = await request(app)
      .get(`/api/messages/${conversationId}`)
      .set('Authorization', `Bearer ${userA.token}`);

    // The plaintext must never appear decoded in any field
    expect(JSON.stringify(getRes.body)).not.toContain(plaintext);
    // The ciphertext stored matches exactly what was sent (no transform)
    expect(getRes.body.messages[0].ciphertext).toBe(fakeCiphertext);
  });

  it('rejects missing conversationId, ciphertext, or iv', async () => {
    const res = await request(app)
      .post('/api/messages')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ conversationId, ciphertext: 'abc' }); // missing iv

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/required/);
  });

  it('returns 403 for a conversation the user is not part of', async () => {
    const userC = await createUserAndLogin(app, '+32473333333');
    const convBC = await request(app)
      .post('/api/contacts/find')
      .set('Authorization', `Bearer ${userB.token}`)
      .send({ phone: '+32473333333' });

    const res = await request(app)
      .post('/api/messages')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ conversationId: convBC.body.conversationId, ciphertext: 'xxx', iv: 'yyy' });

    expect(res.status).toBe(403);
  });

  it('requires authentication', async () => {
    const res = await request(app)
      .post('/api/messages')
      .send({ conversationId, ciphertext: 'abc', iv: 'def' });
    expect(res.status).toBe(401);
  });
});

// ── Ephemeral messages ────────────────────────────────────────────────────────

describe('POST /api/messages (ephemeral)', () => {
  it('stores expires_at when expiresIn is provided', async () => {
    const res = await request(app)
      .post('/api/messages')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ conversationId, ciphertext: 'dGVzdA==', iv: 'aXY=', expiresIn: 3600 });

    expect(res.status).toBe(201);
    expect(res.body.expiresAt).not.toBeNull();
    const expiresAt = new Date(res.body.expiresAt);
    expect(expiresAt.getTime()).toBeGreaterThan(Date.now());
  });

  it('expiresAt is null when expiresIn is not provided', async () => {
    const res = await request(app)
      .post('/api/messages')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ conversationId, ciphertext: 'dGVzdA==', iv: 'aXY=' });

    expect(res.status).toBe(201);
    expect(res.body.expiresAt).toBeNull();
  });

  it('expired messages are excluded from GET results', async () => {
    // Insert a message that expires in the past directly in DB
    await pool.query(
      `INSERT INTO messages (conversation_id, sender_id, ciphertext, iv, expires_at)
       VALUES ($1, $2, 'YWJj', 'aXY=', NOW() - INTERVAL '1 second')`,
      [conversationId, userA.user.id]
    );

    const res = await request(app)
      .get(`/api/messages/${conversationId}`)
      .set('Authorization', `Bearer ${userA.token}`);

    expect(res.status).toBe(200);
    expect(res.body.messages).toHaveLength(0);
  });

  it('rejects non-positive expiresIn', async () => {
    const res = await request(app)
      .post('/api/messages')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ conversationId, ciphertext: 'dGVzdA==', iv: 'aXY=', expiresIn: -1 });

    expect(res.status).toBe(400);
  });
});

// ── Get messages ──────────────────────────────────────────────────────────────

describe('GET /api/messages/:conversationId', () => {
  beforeEach(async () => {
    await request(app)
      .post('/api/messages')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ conversationId, ciphertext: 'bXNnMQ==', iv: 'aXYx' });
  });

  it('returns messages in chronological order', async () => {
    await request(app)
      .post('/api/messages')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ conversationId, ciphertext: 'bXNnMg==', iv: 'aXYy' });

    const res = await request(app)
      .get(`/api/messages/${conversationId}`)
      .set('Authorization', `Bearer ${userA.token}`);

    expect(res.status).toBe(200);
    expect(res.body.messages).toHaveLength(2);
    // First message should be oldest
    const times = res.body.messages.map(m => new Date(m.sent_at).getTime());
    expect(times[0]).toBeLessThanOrEqual(times[1]);
  });

  it('marks messages as delivered when recipient fetches', async () => {
    // getMessages runs SELECT then UPDATE — response reflects pre-update state.
    // Verify the delivery flag in DB after the fetch, not in the response body.
    await request(app)
      .get(`/api/messages/${conversationId}`)
      .set('Authorization', `Bearer ${userB.token}`);

    const { rows } = await pool.query(
      `SELECT delivered_at FROM messages WHERE conversation_id = $1 AND sender_id = $2`,
      [conversationId, userA.user.id]
    );
    expect(rows[0].delivered_at).not.toBeNull();
  });

  it('does not mark own messages as delivered (only recipient marks delivery)', async () => {
    const res = await request(app)
      .get(`/api/messages/${conversationId}`)
      .set('Authorization', `Bearer ${userA.token}`);

    expect(res.status).toBe(200);
    // A fetching their own sent messages should NOT mark them delivered
    expect(res.body.messages[0].delivered_at).toBeNull();
  });

  it('respects the limit query param (max 100)', async () => {
    const res = await request(app)
      .get(`/api/messages/${conversationId}?limit=1`)
      .set('Authorization', `Bearer ${userA.token}`);

    expect(res.status).toBe(200);
    expect(res.body.messages).toHaveLength(1);
  });

  it('returns 403 if user is not a participant', async () => {
    const userC = await createUserAndLogin(app, '+32473333333');
    const res = await request(app)
      .get(`/api/messages/${conversationId}`)
      .set('Authorization', `Bearer ${userC.token}`);

    expect(res.status).toBe(403);
  });

  it('requires authentication', async () => {
    const res = await request(app).get(`/api/messages/${conversationId}`);
    expect(res.status).toBe(401);
  });
});

// ── Delete message ────────────────────────────────────────────────────────────

describe('DELETE /api/messages/:messageId', () => {
  let messageId;

  beforeEach(async () => {
    const res = await request(app)
      .post('/api/messages')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ conversationId, ciphertext: 'dGVzdA==', iv: 'aXY=' });
    messageId = res.body.id;
  });

  it('allows sender to delete their own message (erases content)', async () => {
    const res = await request(app)
      .delete(`/api/messages/${messageId}`)
      .set('Authorization', `Bearer ${userA.token}`);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);

    // Verify ciphertext is erased in DB
    const { rows } = await pool.query('SELECT ciphertext, deleted_at FROM messages WHERE id = $1', [messageId]);
    expect(rows[0].ciphertext).toBe('');
    expect(rows[0].deleted_at).not.toBeNull();
  });

  it('returns 404 when trying to delete another user\'s message', async () => {
    const res = await request(app)
      .delete(`/api/messages/${messageId}`)
      .set('Authorization', `Bearer ${userB.token}`);

    expect(res.status).toBe(404);
  });

  it('deleted messages are excluded from GET results', async () => {
    await request(app)
      .delete(`/api/messages/${messageId}`)
      .set('Authorization', `Bearer ${userA.token}`);

    const res = await request(app)
      .get(`/api/messages/${conversationId}`)
      .set('Authorization', `Bearer ${userA.token}`);

    expect(res.body.messages).toHaveLength(0);
  });

  it('requires authentication', async () => {
    const res = await request(app).delete(`/api/messages/${messageId}`);
    expect(res.status).toBe(401);
  });
});
