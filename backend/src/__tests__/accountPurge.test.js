// Suppression de compte : rien ne doit subsister des clés, jetons, messages reçus et codes OTP.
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
  await pool.query('DELETE FROM users'); // cascades conversations, messages, keys, tokens
});

const BUNDLE = {
  ikPub: 'aWstcHViLXRlc3Q=',
  ikSigningPub: 'aWstc2lnbi10ZXN0',
  spkPub: 'c3BrLXB1Yi10ZXN0',
  spkSig: 'c3BrLXNpZy10ZXN0',
  spkId: 1,
  oneTimePreKeys: [{ id: 1, pub: 'b3BrLTE=' }, { id: 2, pub: 'b3BrLTI=' }],
};

// Crée une conversation A ↔ B, avec des clés et un jeton de notification pour A
async function setupConversation() {
  const a = await createUserAndLogin(app, '+32471111111');
  const b = await createUserAndLogin(app, '+32472222222');

  await request(app)
    .put('/api/keys/bundle')
    .set('Authorization', `Bearer ${a.token}`)
    .send(BUNDLE);

  await request(app)
    .post('/api/push/register')
    .set('Authorization', `Bearer ${a.token}`)
    .send({ token: 'ExponentPushToken[test-a]', platform: 'ios' });

  const found = await request(app)
    .post('/api/contacts/find')
    .set('Authorization', `Bearer ${a.token}`)
    .send({ phone: '+32472222222' });

  return { a, b, convId: found.body.conversationId };
}

describe('DELETE /api/account — purge complète', () => {
  it('supprime clés publiques, prékeys, sessions X3DH et jetons de notification', async () => {
    const { a, convId } = await setupConversation();

    await request(app)
      .post('/api/keys/x3dh-init')
      .set('Authorization', `Bearer ${a.token}`)
      .send({ conversationId: convId, ikPub: BUNDLE.ikPub, ekPub: 'ZWstdGVzdA==', opkId: 1 });

    // Préconditions : les données existent avant la suppression
    const before = await pool.query(
      `SELECT
         (SELECT COUNT(*) FROM device_keys WHERE user_id = $1)::int AS keys,
         (SELECT COUNT(*) FROM one_time_prekeys WHERE user_id = $1)::int AS opks,
         (SELECT COUNT(*) FROM device_tokens WHERE user_id = $1)::int AS tokens,
         (SELECT COUNT(*) FROM x3dh_sessions WHERE initiator_id = $1)::int AS sessions`,
      [a.user.id]
    );
    expect(before.rows[0]).toEqual({ keys: 1, opks: 2, tokens: 1, sessions: 1 });

    const res = await request(app)
      .delete('/api/account')
      .set('Authorization', `Bearer ${a.token}`);
    expect(res.status).toBe(200);

    const after = await pool.query(
      `SELECT
         (SELECT COUNT(*) FROM device_keys WHERE user_id = $1)::int AS keys,
         (SELECT COUNT(*) FROM one_time_prekeys WHERE user_id = $1)::int AS opks,
         (SELECT COUNT(*) FROM device_tokens WHERE user_id = $1)::int AS tokens,
         (SELECT COUNT(*) FROM x3dh_sessions WHERE initiator_id = $1)::int AS sessions`,
      [a.user.id]
    );
    expect(after.rows[0]).toEqual({ keys: 0, opks: 0, tokens: 0, sessions: 0 });
  });

  it('refuse un message adressé à un compte supprimé, sans rien stocker', async () => {
    const { a, b, convId } = await setupConversation();
    await request(app).delete('/api/account').set('Authorization', `Bearer ${a.token}`);

    const res = await request(app)
      .post('/api/messages')
      .set('Authorization', `Bearer ${b.token}`)
      .send({ conversationId: convId, ciphertext: 'dHJvcC10YXJk', iv: 'aXY=' });

    expect(res.status).toBe(403);
    const { rows } = await pool.query(
      'SELECT COUNT(*)::int AS n FROM messages WHERE conversation_id = $1', [convId]
    );
    expect(rows[0].n).toBe(0);
  });

  it('supprime les messages reçus par le compte, et efface le contenu des messages envoyés', async () => {
    const { a, b, convId } = await setupConversation();

    await request(app)
      .post('/api/messages')
      .set('Authorization', `Bearer ${b.token}`)
      .send({ conversationId: convId, ciphertext: 'Y2lwaGVyLWRlLWI=', iv: 'aXYtYg==' });

    await request(app)
      .post('/api/messages')
      .set('Authorization', `Bearer ${a.token}`)
      .send({ conversationId: convId, ciphertext: 'Y2lwaGVyLWRlLWE=', iv: 'aXYtYQ==' });

    await request(app).delete('/api/account').set('Authorization', `Bearer ${a.token}`);

    // Messages reçus par A (envoyés par B) : supprimés
    const received = await pool.query(
      'SELECT COUNT(*)::int AS n FROM messages WHERE conversation_id = $1 AND sender_id = $2',
      [convId, b.user.id]
    );
    expect(received.rows[0].n).toBe(0);

    // Messages envoyés par A : contenu effacé (enregistrement conservé)
    const sent = await pool.query(
      'SELECT ciphertext, iv, deleted_at FROM messages WHERE conversation_id = $1 AND sender_id = $2',
      [convId, a.user.id]
    );
    expect(sent.rows).toHaveLength(1);
    expect(sent.rows[0].ciphertext).toBe('');
    expect(sent.rows[0].iv).toBe('');
    expect(sent.rows[0].deleted_at).not.toBeNull();
  });

  it('supprime les codes OTP liés à l\'ancien numéro', async () => {
    const { a } = await setupConversation();

    const { rows: userRows } = await pool.query('SELECT phone_hash FROM users WHERE id = $1', [a.user.id]);
    const originalHash = userRows[0].phone_hash;

    const beforeCount = await pool.query(
      'SELECT COUNT(*)::int AS n FROM otp_codes WHERE phone_hash = $1',
      [originalHash]
    );
    expect(beforeCount.rows[0].n).toBeGreaterThan(0);

    await request(app).delete('/api/account').set('Authorization', `Bearer ${a.token}`);

    const afterCount = await pool.query(
      'SELECT COUNT(*)::int AS n FROM otp_codes WHERE phone_hash = $1',
      [originalHash]
    );
    expect(afterCount.rows[0].n).toBe(0);
  });

  it('supprime les blocages dans les deux sens et anonymise les signalements déposés', async () => {
    const { a, b, convId } = await setupConversation();

    await request(app)
      .post('/api/moderation/blocks')
      .set('Authorization', `Bearer ${a.token}`)
      .send({ userId: b.user.id });

    await request(app)
      .post('/api/moderation/reports')
      .set('Authorization', `Bearer ${a.token}`)
      .send({ conversationId: convId, reason: 'spam' });

    await request(app).delete('/api/account').set('Authorization', `Bearer ${a.token}`);

    const blocks = await pool.query(
      'SELECT COUNT(*)::int AS n FROM blocks WHERE blocker_id = $1 OR blocked_id = $1',
      [a.user.id]
    );
    expect(blocks.rows[0].n).toBe(0);

    // Le signalement reste pour la modération, sans identifiant de l'auteur
    const reports = await pool.query(
      'SELECT reporter_id, reported_id FROM reports WHERE reported_id = $1',
      [b.user.id]
    );
    expect(reports.rows).toHaveLength(1);
    expect(reports.rows[0].reporter_id).toBeNull();
  });
});
