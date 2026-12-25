const request = require('supertest');
const { createApp } = require('../app');
const { pool, initDB } = require('../models/db');
const { createUserAndLogin } = require('./helpers/auth');

jest.mock('../services/websocket', () => ({
  getIO: () => ({ to: () => ({ emit: jest.fn() }) }),
  initWebSocket: jest.fn(),
  isOnline: jest.fn().mockReturnValue(true),
}));

jest.mock('../services/redis');

let app;

const BUNDLE = {
  ikPub:        'aWtQdWI=',
  ikSigningPub: 'aWtTaWduaW5nUHVi',
  spkPub:       'c3BrUHVi',
  spkSig:       'c3BrU2ln',
  spkId:        1,
  oneTimePreKeys: [
    { id: 1, pub: 'b3BrMQ==' },
    { id: 2, pub: 'b3BrMg==' },
  ],
};

/** Conversation entre deux comptes : sans elle, pas de clés. */
async function converse(u1, u2) {
  const { rows } = await pool.query(
    'INSERT INTO conversations (participant_a, participant_b) VALUES ($1, $2) RETURNING id',
    [u1.id, u2.id].sort());
  return rows[0].id;
}

beforeAll(async () => {
  await initDB();
  app = createApp();
});

beforeEach(async () => {
  await pool.query('DELETE FROM x3dh_sessions');
  await pool.query('DELETE FROM one_time_prekeys');
  await pool.query('DELETE FROM device_keys');
  await pool.query('DELETE FROM messages');
  await pool.query('DELETE FROM conversations');
  await pool.query('DELETE FROM otp_codes');
  await pool.query('DELETE FROM users');
});

// ── PUT /api/keys/bundle ──────────────────────────────────────────────────────

describe('PUT /api/keys/bundle', () => {
  it('uploads key bundle for authenticated user', async () => {
    const { token } = await createUserAndLogin(app, '+32471000001');
    const res = await request(app)
      .put('/api/keys/bundle')
      .set('Authorization', `Bearer ${token}`)
      .send(BUNDLE);
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });

  it('upserts on re-upload with new keys', async () => {
    const { token } = await createUserAndLogin(app, '+32471000001');
    await request(app).put('/api/keys/bundle').set('Authorization', `Bearer ${token}`).send(BUNDLE);

    const updated = { ...BUNDLE, ikPub: 'bmV3SWtQdWI=', oneTimePreKeys: [] };
    const res = await request(app)
      .put('/api/keys/bundle')
      .set('Authorization', `Bearer ${token}`)
      .send(updated);
    expect(res.status).toBe(200);

    const { rows } = await pool.query('SELECT ik_pub FROM device_keys');
    expect(rows[0].ik_pub).toBe('bmV3SWtQdWI=');
  });

  it('returns 400 if required fields are missing', async () => {
    const { token } = await createUserAndLogin(app, '+32471000001');
    const res = await request(app)
      .put('/api/keys/bundle')
      .set('Authorization', `Bearer ${token}`)
      .send({ ikPub: 'abc' });
    expect(res.status).toBe(400);
  });

  it('invalidates OPKs and pending X3DH inits when the identity key changes', async () => {
    const { token: aliceToken, user: alice } = await createUserAndLogin(app, '+32471000001');
    const { user: bob } = await createUserAndLogin(app, '+32471000002');
    await request(app).put('/api/keys/bundle').set('Authorization', `Bearer ${aliceToken}`).send(BUNDLE);

    const [a, b] = [alice.id, bob.id].sort();
    const { rows } = await pool.query(
      'INSERT INTO conversations (participant_a, participant_b) VALUES ($1, $2) RETURNING id',
      [a, b]
    );
    await request(app)
      .post('/api/keys/x3dh-init')
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({ conversationId: rows[0].id, ikPub: BUNDLE.ikPub, ekPub: 'ZWtQdWI=', opkId: null });

    // Reinstall: same user uploads a DIFFERENT identity key
    await request(app)
      .put('/api/keys/bundle')
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({ ...BUNDLE, ikPub: 'bmV3SWtQdWI=', oneTimePreKeys: [] });

    const { rows: opks } = await pool.query('SELECT * FROM one_time_prekeys WHERE user_id = $1', [alice.id]);
    const { rows: inits } = await pool.query('SELECT * FROM x3dh_sessions WHERE conversation_id = $1', [rows[0].id]);
    expect(opks.length).toBe(0);
    expect(inits.length).toBe(0);
  });

  it('keeps OPKs and X3DH inits when re-uploading the same identity key', async () => {
    const { token: aliceToken, user: alice } = await createUserAndLogin(app, '+32471000001');
    const { user: bob } = await createUserAndLogin(app, '+32471000002');
    await request(app).put('/api/keys/bundle').set('Authorization', `Bearer ${aliceToken}`).send(BUNDLE);

    const [a, b] = [alice.id, bob.id].sort();
    const { rows } = await pool.query(
      'INSERT INTO conversations (participant_a, participant_b) VALUES ($1, $2) RETURNING id',
      [a, b]
    );
    await request(app)
      .post('/api/keys/x3dh-init')
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({ conversationId: rows[0].id, ikPub: BUNDLE.ikPub, ekPub: 'ZWtQdWI=', opkId: null });

    // Routine re-login: same identity key, rotated SPK
    await request(app)
      .put('/api/keys/bundle')
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({ ...BUNDLE, spkId: 2, oneTimePreKeys: [] });

    const { rows: opks } = await pool.query('SELECT * FROM one_time_prekeys WHERE user_id = $1', [alice.id]);
    const { rows: inits } = await pool.query('SELECT * FROM x3dh_sessions WHERE conversation_id = $1', [rows[0].id]);
    expect(opks.length).toBe(2);
    expect(inits.length).toBe(1);
  });

  it('requires authentication', async () => {
    const res = await request(app).put('/api/keys/bundle').send(BUNDLE);
    expect(res.status).toBe(401);
  });
});

// ── GET /api/keys/bundle/:userId ──────────────────────────────────────────────

describe('GET /api/keys/bundle/:userId', () => {
  it('returns bundle with one OPK and consumes it', async () => {
    const { token: aliceToken, user: alice } = await createUserAndLogin(app, '+32471000001');
    const { token: bobToken, user: bob } = await createUserAndLogin(app, '+32471000002');
    await converse(alice, bob);

    await request(app)
      .put('/api/keys/bundle')
      .set('Authorization', `Bearer ${aliceToken}`)
      .send(BUNDLE);

    const res = await request(app)
      .get(`/api/keys/bundle/${alice.id}`)
      .set('Authorization', `Bearer ${bobToken}`);

    expect(res.status).toBe(200);
    expect(res.body.ikPub).toBe(BUNDLE.ikPub);
    expect(res.body.opk).not.toBeNull();
    expect(res.body.opk.id).toBe(1);

    // OPK 1 consumed — next fetch returns OPK 2
    const res2 = await request(app)
      .get(`/api/keys/bundle/${alice.id}`)
      .set('Authorization', `Bearer ${bobToken}`);
    expect(res2.body.opk.id).toBe(2);

    // All OPKs consumed — no more
    const res3 = await request(app)
      .get(`/api/keys/bundle/${alice.id}`)
      .set('Authorization', `Bearer ${bobToken}`);
    expect(res3.body.opk).toBeNull();
  });

  it('un contact ne vide pas les clés d\'un autre : 5 par jour, puis plus aucune', async () => {
    const { token: aliceToken, user: alice } = await createUserAndLogin(app, '+32471000001');
    const { token: bobToken, user: bob } = await createUserAndLogin(app, '+32471000002');
    await converse(alice, bob);
    await request(app).put('/api/keys/bundle').set('Authorization', `Bearer ${aliceToken}`)
      .send({ ...BUNDLE, oneTimePreKeys: Array.from({ length: 10 }, (_, i) => ({ id: i + 1, pub: 'b3Br' })) });

    const taken = [];
    for (let i = 0; i < 7; i++) {
      const res = await request(app).get(`/api/keys/bundle/${alice.id}`).set('Authorization', `Bearer ${bobToken}`);
      expect(res.status).toBe(200);          // la session peut toujours s'établir
      taken.push(res.body.opk?.id ?? null);
    }
    expect(taken).toEqual([1, 2, 3, 4, 5, null, null]);
  });

  it('returns bundle without OPK when pool is empty', async () => {
    const { token: aliceToken, user: alice } = await createUserAndLogin(app, '+32471000001');
    const { token: bobToken, user: bob } = await createUserAndLogin(app, '+32471000002');
    await converse(alice, bob);

    await request(app)
      .put('/api/keys/bundle')
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({ ...BUNDLE, oneTimePreKeys: [] });

    const res = await request(app)
      .get(`/api/keys/bundle/${alice.id}`)
      .set('Authorization', `Bearer ${bobToken}`);

    expect(res.status).toBe(200);
    expect(res.body.opk).toBeNull();
  });

  it('returns 404 if no bundle exists for user', async () => {
    const { token, user } = await createUserAndLogin(app, '+32471000001');
    const { user: stranger } = await createUserAndLogin(app, '+32471000002');
    await converse(user, stranger);

    const res = await request(app)
      .get(`/api/keys/bundle/${stranger.id}`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(404);
  });

  it('requires authentication', async () => {
    const res = await request(app).get('/api/keys/bundle/some-uuid');
    expect(res.status).toBe(401);
  });
});

// ── GET /api/keys/identity/:userId ───────────────────────────────────────────

describe('GET /api/keys/identity/:userId', () => {
  it('returns the identity key without consuming an OPK', async () => {
    const { token: aliceToken, user: alice } = await createUserAndLogin(app, '+32471000001');
    const { token: bobToken } = await createUserAndLogin(app, '+32471000002');
    await request(app).put('/api/keys/bundle').set('Authorization', `Bearer ${aliceToken}`).send(BUNDLE);
    const identity = (token) => request(app)
      .get(`/api/keys/identity/${alice.id}`)
      .set('Authorization', `Bearer ${token}`);

    // La sienne, toujours ; celle d'un autre, avec une conversation
    expect((await identity(aliceToken)).status).toBe(200);
    expect((await identity(bobToken)).status).toBe(403);
    await request(app).post('/api/contacts/find').set('Authorization', `Bearer ${bobToken}`)
      .send({ phone: '+32471000001' });

    const res = await identity(bobToken);
    expect(res.status).toBe(200);
    expect(res.body.ikPub).toBe(BUNDLE.ikPub);

    // Unlike GET /bundle, the OPK pool must be untouched
    const { rows } = await pool.query('SELECT COUNT(*) FROM one_time_prekeys WHERE user_id = $1', [alice.id]);
    expect(parseInt(rows[0].count)).toBe(2);
  });

  it('returns 404 when the user has no bundle', async () => {
    const { token } = await createUserAndLogin(app, '+32471000001');
    const { user: stranger } = await createUserAndLogin(app, '+32471000002');
    await request(app).post('/api/contacts/find').set('Authorization', `Bearer ${token}`)
      .send({ phone: '+32471000002' });
    const res = await request(app)
      .get(`/api/keys/identity/${stranger.id}`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(404);
  });

  it('requires authentication', async () => {
    const res = await request(app).get('/api/keys/identity/some-uuid');
    expect(res.status).toBe(401);
  });
});

// ── POST /api/keys/x3dh-init ─────────────────────────────────────────────────

describe('POST /api/keys/x3dh-init', () => {
  async function makeConversation(aliceId, bobId) {
    const [a, b] = [aliceId, bobId].sort();
    const { rows } = await pool.query(
      'INSERT INTO conversations (participant_a, participant_b) VALUES ($1, $2) RETURNING id',
      [a, b]
    );
    return rows[0].id;
  }

  it('stores X3DH init for a conversation', async () => {
    const { token: aliceToken, user: alice } = await createUserAndLogin(app, '+32471000001');
    const { user: bob } = await createUserAndLogin(app, '+32471000002');
    const convId = await makeConversation(alice.id, bob.id);

    const res = await request(app)
      .post('/api/keys/x3dh-init')
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({ conversationId: convId, ikPub: 'aWtQdWI=', ekPub: 'ZWtQdWI=', opkId: 1 });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
  });

  it('returns 409 if init already exists', async () => {
    const { token: aliceToken, user: alice } = await createUserAndLogin(app, '+32471000001');
    const { user: bob } = await createUserAndLogin(app, '+32471000002');
    const convId = await makeConversation(alice.id, bob.id);

    const payload = { conversationId: convId, ikPub: 'aWtQdWI=', ekPub: 'ZWtQdWI=', opkId: null };
    await request(app).post('/api/keys/x3dh-init').set('Authorization', `Bearer ${aliceToken}`).send(payload);

    const res = await request(app)
      .post('/api/keys/x3dh-init')
      .set('Authorization', `Bearer ${aliceToken}`)
      .send(payload);
    expect(res.status).toBe(409);
  });

  it('returns 403 if user is not a participant', async () => {
    const { user: alice } = await createUserAndLogin(app, '+32471000001');
    const { user: bob } = await createUserAndLogin(app, '+32471000002');
    const { token: eveToken } = await createUserAndLogin(app, '+32471000003');
    const convId = await makeConversation(alice.id, bob.id);

    const res = await request(app)
      .post('/api/keys/x3dh-init')
      .set('Authorization', `Bearer ${eveToken}`)
      .send({ conversationId: convId, ikPub: 'x', ekPub: 'y', opkId: null });
    expect(res.status).toBe(403);
  });

  it('requires authentication', async () => {
    const res = await request(app).post('/api/keys/x3dh-init').send({});
    expect(res.status).toBe(401);
  });
});

// ── GET /api/keys/status ──────────────────────────────────────────────────────

describe('GET /api/keys/status', () => {
  it('returns opkCount 0 and null spkId when no bundle uploaded', async () => {
    const { token } = await createUserAndLogin(app, '+32471000001');

    const res = await request(app)
      .get('/api/keys/status')
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.opkCount).toBe(0);
    expect(res.body.spkId).toBeNull();
    expect(res.body.spkCreatedAt).toBeNull();
  });

  it('returns correct opkCount and spkId after bundle upload', async () => {
    const { token } = await createUserAndLogin(app, '+32471000001');

    await request(app)
      .put('/api/keys/bundle')
      .set('Authorization', `Bearer ${token}`)
      .send(BUNDLE);

    const res = await request(app)
      .get('/api/keys/status')
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.opkCount).toBe(2);
    expect(res.body.spkId).toBe(1);
    expect(res.body.spkCreatedAt).not.toBeNull();
  });

  it('requires authentication', async () => {
    const res = await request(app).get('/api/keys/status');
    expect(res.status).toBe(401);
  });
});

// ── GET /api/keys/x3dh-init/:conversationId ──────────────────────────────────

describe('GET /api/keys/x3dh-init/:conversationId', () => {
  it('returns X3DH init for the responder (not the initiator)', async () => {
    const { token: aliceToken, user: alice } = await createUserAndLogin(app, '+32471000001');
    const { token: bobToken, user: bob } = await createUserAndLogin(app, '+32471000002');
    const [a, b] = [alice.id, bob.id].sort();
    const { rows } = await pool.query(
      'INSERT INTO conversations (participant_a, participant_b) VALUES ($1, $2) RETURNING id',
      [a, b]
    );
    const convId = rows[0].id;

    await request(app)
      .post('/api/keys/x3dh-init')
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({ conversationId: convId, ikPub: 'aWtQdWI=', ekPub: 'ZWtQdWI=', opkId: 1 });

    // Bob (responder) can fetch
    const bobRes = await request(app)
      .get(`/api/keys/x3dh-init/${convId}`)
      .set('Authorization', `Bearer ${bobToken}`);
    expect(bobRes.status).toBe(200);
    expect(bobRes.body.ikPub).toBe('aWtQdWI=');
    expect(bobRes.body.opkId).toBe(1);

    // Alice (initiator) also gets the record: she must be able to verify that
    // her init still exists on the server (initiatorId === her id)
    const aliceRes = await request(app)
      .get(`/api/keys/x3dh-init/${convId}`)
      .set('Authorization', `Bearer ${aliceToken}`);
    expect(aliceRes.status).toBe(200);
    expect(aliceRes.body.initiatorId).toBe(alice.id);
  });

  it('returns 404 if no X3DH init exists yet', async () => {
    const { token, user: u1 } = await createUserAndLogin(app, '+32471000001');
    const { user: u2 } = await createUserAndLogin(app, '+32471000002');
    const [a, b] = [u1.id, u2.id].sort();
    const { rows } = await pool.query(
      'INSERT INTO conversations (participant_a, participant_b) VALUES ($1, $2) RETURNING id',
      [a, b]
    );
    const res = await request(app)
      .get(`/api/keys/x3dh-init/${rows[0].id}`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(404);
  });

  it('stores and returns the spkId used by the initiator', async () => {
    const { token: aliceToken, user: alice } = await createUserAndLogin(app, '+32471000001');
    const { token: bobToken, user: bob } = await createUserAndLogin(app, '+32471000002');
    const [a, b] = [alice.id, bob.id].sort();
    const { rows } = await pool.query(
      'INSERT INTO conversations (participant_a, participant_b) VALUES ($1, $2) RETURNING id',
      [a, b]
    );

    await request(app)
      .post('/api/keys/x3dh-init')
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({ conversationId: rows[0].id, ikPub: 'aWtQdWI=', ekPub: 'ZWtQdWI=', opkId: null, spkId: 3 });

    const res = await request(app)
      .get(`/api/keys/x3dh-init/${rows[0].id}`)
      .set('Authorization', `Bearer ${bobToken}`);
    expect(res.status).toBe(200);
    expect(res.body.spkId).toBe(3);
  });

  it('returns 403 if user is not a participant', async () => {
    const { user: alice } = await createUserAndLogin(app, '+32471000001');
    const { user: bob } = await createUserAndLogin(app, '+32471000002');
    const { token: eveToken } = await createUserAndLogin(app, '+32471000003');
    const [a, b] = [alice.id, bob.id].sort();
    const { rows } = await pool.query(
      'INSERT INTO conversations (participant_a, participant_b) VALUES ($1, $2) RETURNING id',
      [a, b]
    );
    const res = await request(app)
      .get(`/api/keys/x3dh-init/${rows[0].id}`)
      .set('Authorization', `Bearer ${eveToken}`);
    expect(res.status).toBe(403);
  });

  it('requires authentication', async () => {
    const res = await request(app).get('/api/keys/x3dh-init/some-uuid');
    expect(res.status).toBe(401);
  });
});

// ── DELETE /api/keys/x3dh-init/:conversationId ───────────────────────────────

describe('DELETE /api/keys/x3dh-init/:conversationId', () => {
  async function makeConvWithInit() {
    const { token: aliceToken, user: alice } = await createUserAndLogin(app, '+32471000001');
    const { token: bobToken, user: bob } = await createUserAndLogin(app, '+32471000002');
    const [a, b] = [alice.id, bob.id].sort();
    const { rows } = await pool.query(
      'INSERT INTO conversations (participant_a, participant_b) VALUES ($1, $2) RETURNING id',
      [a, b]
    );
    await request(app)
      .post('/api/keys/x3dh-init')
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({ conversationId: rows[0].id, ikPub: 'aWtQdWI=', ekPub: 'ZWtQdWI=', opkId: null });
    return { convId: rows[0].id, aliceToken, bobToken };
  }

  it('lets a participant delete a stale init so X3DH can restart', async () => {
    const { convId, aliceToken, bobToken } = await makeConvWithInit();

    const res = await request(app)
      .delete(`/api/keys/x3dh-init/${convId}`)
      .set('Authorization', `Bearer ${aliceToken}`);
    expect(res.status).toBe(200);

    // Init is gone — responder now gets 404 and a fresh init can be posted
    const getRes = await request(app)
      .get(`/api/keys/x3dh-init/${convId}`)
      .set('Authorization', `Bearer ${bobToken}`);
    expect(getRes.status).toBe(404);

    const repost = await request(app)
      .post('/api/keys/x3dh-init')
      .set('Authorization', `Bearer ${aliceToken}`)
      .send({ conversationId: convId, ikPub: 'bmV3', ekPub: 'bmV3RWs=', opkId: null });
    expect(repost.status).toBe(200);
  });

  it('returns 403 if user is not a participant', async () => {
    const { convId } = await makeConvWithInit();
    const { token: eveToken } = await createUserAndLogin(app, '+32471000003');

    const res = await request(app)
      .delete(`/api/keys/x3dh-init/${convId}`)
      .set('Authorization', `Bearer ${eveToken}`);
    expect(res.status).toBe(403);
  });

  it('requires authentication', async () => {
    const res = await request(app).delete('/api/keys/x3dh-init/some-uuid');
    expect(res.status).toBe(401);
  });
});
