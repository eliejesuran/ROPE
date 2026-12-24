const request = require('supertest');
const { createApp } = require('../app');
const { pool, initDB } = require('../models/db');
const { createUserAndLogin } = require('./helpers/auth');

jest.mock('../services/websocket', () => ({
  getIO: () => ({ to: () => ({ emit: jest.fn() }) }),
  initWebSocket: jest.fn(),
  isOnline: jest.fn().mockReturnValue(true),
}));

// Quota de synchronisation : un compteur par clé, comme Redis
const mockCounters = new Map();
let mockRedisDown = false;
jest.mock('../services/redis', () => ({
  getRedis: () => {
    if (mockRedisDown) throw new Error('Redis not initialised');
    return {
      incr: async () => 1,
      incrBy: async (key, n) => {
        mockCounters.set(key, (mockCounters.get(key) ?? 0) + n);
        return mockCounters.get(key);
      },
      expire: async () => 1,
    };
  },
  initRedis: jest.fn(),
}));

let app;
let userA, userB;

beforeAll(async () => {
  await initDB();
  app = createApp();
});

beforeEach(async () => {
  mockCounters.clear();
  mockRedisDown = false;
  await pool.query('DELETE FROM otp_codes');
  await pool.query('DELETE FROM users'); // cascades conversations + messages
  userA = await createUserAndLogin(app, '+32471111111');
  userB = await createUserAndLogin(app, '+32472222222');
});

// ── Find contact ──────────────────────────────────────────────────────────────

describe('POST /api/contacts/find', () => {
  it('finds a registered user and creates a conversation', async () => {
    const res = await request(app)
      .post('/api/contacts/find')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ phone: '+32472222222' });

    expect(res.status).toBe(200);
    expect(res.body.user.phoneLast4).toBe('2222');
    expect(res.body.user.publicKey).toBeDefined();
    expect(res.body.conversationId).toBeDefined();
  });

  it('is idempotent — repeated calls return the same conversationId', async () => {
    const r1 = await request(app)
      .post('/api/contacts/find')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ phone: '+32472222222' });

    const r2 = await request(app)
      .post('/api/contacts/find')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ phone: '+32472222222' });

    expect(r1.body.conversationId).toBe(r2.body.conversationId);
  });

  it('conversation order is canonical (A finds B = B finds A → same conv)', async () => {
    const fromA = await request(app)
      .post('/api/contacts/find')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ phone: '+32472222222' });

    const fromB = await request(app)
      .post('/api/contacts/find')
      .set('Authorization', `Bearer ${userB.token}`)
      .send({ phone: '+32471111111' });

    expect(fromA.body.conversationId).toBe(fromB.body.conversationId);
  });

  it('returns 404 for an unregistered phone number', async () => {
    const res = await request(app)
      .post('/api/contacts/find')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ phone: '+32479999999' });

    expect(res.status).toBe(404);
  });

  it('returns 404 when searching your own number', async () => {
    const res = await request(app)
      .post('/api/contacts/find')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ phone: '+32471111111' });

    expect(res.status).toBe(404);
  });

  it('never exposes the full phone number in the response (GDPR)', async () => {
    const res = await request(app)
      .post('/api/contacts/find')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ phone: '+32472222222' });

    const body = JSON.stringify(res.body);
    expect(body).not.toContain('+32472222222');
    expect(body).not.toContain('32472222222');
  });

  it('plafonne les recherches par jour, pour chaque compte', async () => {
    mockCounters.set(`contacts:find:${userA.user.id}`, 100);
    const find = (user, phone) => request(app).post('/api/contacts/find')
      .set('Authorization', `Bearer ${user.token}`).send({ phone });

    expect((await find(userA, '+32472222222')).status).toBe(429);
    expect((await find(userB, '+32471111111')).status).toBe(200);
  });

  it('refuse sans compteur disponible, et un numéro mal formé', async () => {
    const find = (phone) => request(app).post('/api/contacts/find')
      .set('Authorization', `Bearer ${userA.token}`).send({ phone });
    expect((await find('0472222222')).status).toBe(400);
    expect((await find(32472222222)).status).toBe(400);
    mockRedisDown = true;
    expect((await find('+32472222222')).status).toBe(503);
  });

  it('requires authentication', async () => {
    const res = await request(app)
      .post('/api/contacts/find')
      .send({ phone: '+32472222222' });
    expect(res.status).toBe(401);
  });

  it('returns 400 when phone field is missing', async () => {
    const res = await request(app)
      .post('/api/contacts/find')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({});
    expect(res.status).toBe(400);
  });
});

// ── Synchronisation du carnet d'adresses ──────────────────────────────────────

describe('POST /api/contacts/match', () => {
  const match = (phones, token = userA.token) => request(app)
    .post('/api/contacts/match')
    .set('Authorization', `Bearer ${token}`)
    .send({ phones });

  it('dit lesquels de ces numéros ont un compte', async () => {
    const res = await match(['+32472222222', '+32479999999']);

    expect(res.status).toBe(200);
    expect(res.body.matches).toEqual([
      { phone: '+32472222222', id: userB.user.id, displayName: null, phoneLast4: '2222' },
    ]);
  });

  it('ne crée aucune conversation et ne garde aucun numéro', async () => {
    await match(['+32472222222', '+32479999999']);

    const { rows } = await pool.query('SELECT COUNT(*)::int AS n FROM conversations');
    expect(rows[0].n).toBe(0);
    const users = await pool.query('SELECT COUNT(*)::int AS n FROM users');
    expect(users.rows[0].n).toBe(2);
  });

  it('ignore son propre numéro, les comptes suspendus et supprimés', async () => {
    const userC = await createUserAndLogin(app, '+32473333333');
    await request(app).delete('/api/account').set('Authorization', `Bearer ${userC.token}`);
    await pool.query('UPDATE users SET suspended_at = NOW() WHERE id = $1', [userB.user.id]);

    const res = await match(['+32471111111', '+32472222222', '+32473333333']);
    expect(res.body.matches).toEqual([]);
  });

  it('refuse une liste trop longue ou mal formée', async () => {
    const many = Array.from({ length: 251 }, (_, i) => `+3247${String(i).padStart(7, '0')}`);
    expect((await match(many)).status).toBe(400);
    expect((await match(many.slice(0, 250))).status).toBe(200);
    expect((await match(['0472222222'])).status).toBe(400);
    expect((await match([42])).status).toBe(400);
    expect((await match('+32472222222')).status).toBe(400);
  });

  it('plafonne le nombre de numéros par jour, pour chaque compte', async () => {
    mockCounters.set(`contacts:match:${userA.user.id}`, 5000);

    expect((await match(['+32472222222'])).status).toBe(429);
    expect((await match(['+32471111111'], userB.token)).status).toBe(200);
  });

  it('refuse sans compteur disponible, plutôt que de chercher sans limite', async () => {
    mockRedisDown = true;
    const res = await match(['+32472222222']);
    expect(res.status).toBe(503);
    expect(res.body.matches).toBeUndefined();
  });

  it('requires authentication', async () => {
    const res = await request(app).post('/api/contacts/match').send({ phones: [] });
    expect(res.status).toBe(401);
  });
});

// ── List conversations ────────────────────────────────────────────────────────

describe('GET /api/contacts/conversations', () => {
  beforeEach(async () => {
    await request(app)
      .post('/api/contacts/find')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ phone: '+32472222222' });
  });

  it('returns the conversation list for the authenticated user', async () => {
    const res = await request(app)
      .get('/api/contacts/conversations')
      .set('Authorization', `Bearer ${userA.token}`);

    expect(res.status).toBe(200);
    expect(res.body.conversations).toHaveLength(1);
    expect(res.body.conversations[0].phone_last4).toBe('2222');
  });

  describe('être ajouté par un inconnu', () => {
    const list = async (user) => (await request(app).get('/api/contacts/conversations')
      .set('Authorization', `Bearer ${user.token}`)).body.conversations;
    const find = (user, phone) => request(app).post('/api/contacts/find')
      .set('Authorization', `Bearer ${user.token}`).send({ phone });

    it('ne laisse rien dans la liste avant le premier message', async () => {
      expect(await list(userB)).toEqual([]);
      const [conv] = await list(userA);

      await request(app).post('/api/messages').set('Authorization', `Bearer ${userA.token}`)
        .send({ conversationId: conv.conversation_id, ciphertext: 'AAAA', iv: 'BBBB' });
      expect(await list(userB)).toHaveLength(1);
    });

    it('la montre aux deux dès que chacun a ajouté l\'autre', async () => {
      await find(userB, '+32471111111');
      await find(userA, '+32472222222');   // une recherche de plus ne la retire à personne
      expect(await list(userA)).toHaveLength(1);
      expect(await list(userB)).toHaveLength(1);
    });
  });

  it('signale un contact actif avec contact_deleted = false', async () => {
    const res = await request(app)
      .get('/api/contacts/conversations')
      .set('Authorization', `Bearer ${userA.token}`);

    expect(res.body.conversations[0].contact_deleted).toBe(false);
  });

  // Les messages reçus restent sur le téléphone du correspondant : la
  // conversation doit rester accessible, sans rien révéler du compte supprimé.
  it('garde la conversation d\'un compte supprimé, anonymisée', async () => {
    await request(app)
      .patch('/api/account/display-name')
      .set('Authorization', `Bearer ${userB.token}`)
      .send({ displayName: 'Bob' });

    await request(app)
      .delete('/api/account')
      .set('Authorization', `Bearer ${userB.token}`);

    const res = await request(app)
      .get('/api/contacts/conversations')
      .set('Authorization', `Bearer ${userA.token}`);

    expect(res.status).toBe(200);
    expect(res.body.conversations).toHaveLength(1);
    expect(res.body.conversations[0]).toMatchObject({
      contact_deleted: true,
      display_name: null,
      phone_last4: '****',
      public_key: '',
      last_ciphertext: null,
    });
  });

  it('requires authentication', async () => {
    const res = await request(app).get('/api/contacts/conversations');
    expect(res.status).toBe(401);
  });
});
