// Photos et messages vocaux : le serveur garde des octets chiffrés, pour les
// deux participants seulement, et le moins longtemps possible.
const request = require('supertest');
const crypto = require('crypto');
const { createApp } = require('../app');
const { pool, initDB } = require('../models/db');
const { createUserAndLogin } = require('./helpers/auth');
const { purgeExpiredMedia, MEDIA_MAX_BYTES, MEDIA_MAX_PER_DAY } = require('../services/media');
const { purgeExpiredMessages } = require('../services/cron');
const { consume } = require('../services/quota');

jest.mock('../services/redis');
jest.mock('../services/websocket', () => ({
  getIO: () => ({ to: () => ({ emit: jest.fn() }) }),
  initWebSocket: jest.fn(),
  isOnline: jest.fn().mockReturnValue(true),
}));

let app, alice, bob, carol, conv;

const bearer = (u) => ({ Authorization: `Bearer ${u.token}` });
const BYTES = crypto.randomBytes(2000);

const upload = (user, id, { conversationId = conv, data = BYTES } = {}) => request(app)
  .put(`/api/media/${id}?conversationId=${conversationId}`)
  .set(bearer(user)).set('Content-Type', 'application/octet-stream')
  .send(data);
const download = (user, id) => request(app).get(`/api/media/${id}`).set(bearer(user)).buffer(true)
  .parse((res, done) => {
    const parts = [];
    res.on('data', c => parts.push(c)).on('end', () => done(null, Buffer.concat(parts)));
  });
const send = (user, body) => request(app).post('/api/messages').set(bearer(user))
  .send({ conversationId: conv, ciphertext: 'YWJj', iv: 'aXY=', ...body });
const row = async (id) => (await pool.query('SELECT * FROM media WHERE id = $1', [id])).rows[0];
const daysLeft = (date) => (new Date(date) - Date.now()) / 86400000;

beforeAll(async () => {
  await initDB();
  app = createApp();
});

beforeEach(async () => {
  await pool.query('DELETE FROM otp_codes');
  await pool.query('DELETE FROM users');
  alice = await createUserAndLogin(app, '+32471111111');
  bob = await createUserAndLogin(app, '+32472222222');
  carol = await createUserAndLogin(app, '+32473333333');
  const res = await request(app).post('/api/contacts/find').set(bearer(alice)).send({ phone: '+32472222222' });
  conv = res.body.conversationId;
});

afterAll(() => pool.end());

describe('envoi et réception', () => {
  it('le contact reçoit exactement les octets envoyés', async () => {
    const id = crypto.randomUUID();
    expect((await upload(alice, id)).status).toBe(201);
    expect((await send(alice, { mediaId: id })).status).toBe(201);

    const res = await download(bob, id);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(Buffer.compare(res.body, BYTES)).toBe(0);
  });

  it('renvoyé après une réponse perdue : une seule copie, quota compté une fois', async () => {
    const id = crypto.randomUUID();
    await upload(alice, id);
    const before = await consume(`media:bytes:${alice.user.id}`, 0);
    expect((await upload(alice, id)).status).toBe(200);
    expect(await consume(`media:bytes:${alice.user.id}`, 0)).toBe(before);
    expect((await pool.query('SELECT 1 FROM media')).rowCount).toBe(1);
  });

  it('reçu, le fichier quitte le serveur ; le renvoi du message reste reconnu', async () => {
    const id = crypto.randomUUID();
    const clientId = crypto.randomUUID();
    await upload(alice, id);
    const first = await send(alice, { mediaId: id, clientId });

    expect((await request(app).delete(`/api/media/${id}`).set(bearer(bob))).status).toBe(200);
    expect(await row(id)).toBeUndefined();
    expect((await download(bob, id)).status).toBe(404);

    const again = await send(alice, { mediaId: id, clientId });
    expect(again.status).toBe(200);
    expect(again.body.id).toBe(first.body.id);
  });

  it('message dont le fichier a disparu du serveur : 410, l\'app le renvoie', async () => {
    const id = crypto.randomUUID();
    expect((await send(alice, { mediaId: id })).status).toBe(410);
    expect((await pool.query('SELECT 1 FROM messages')).rowCount).toBe(0);
  });
});

describe('accès', () => {
  it('ni lecture, ni suppression, ni envoi par quelqu\'un d\'autre', async () => {
    const id = crypto.randomUUID();
    await upload(alice, id);
    expect((await download(carol, id)).status).toBe(404);
    await request(app).delete(`/api/media/${id}`).set(bearer(carol));
    expect(await row(id)).toBeDefined();
    expect((await upload(carol, crypto.randomUUID())).status).toBe(403);
    expect((await upload(bob, id)).status).toBe(400);              // identifiant déjà pris
    expect(Buffer.compare((await row(id)).data, BYTES)).toBe(0);   // et jamais écrasé
    expect((await request(app).get(`/api/media/${id}`)).status).toBe(401);
    expect((await request(app).put(`/api/media/${id}?conversationId=${conv}`)).status).toBe(401);
  });

  it('un fichier ne s\'attache pas au message d\'un autre, ni à une autre conversation', async () => {
    const id = crypto.randomUUID();
    await upload(alice, id);
    expect((await send(bob, { mediaId: id })).status).toBe(410);
    const other = await request(app).post('/api/contacts/find').set(bearer(alice)).send({ phone: '+32473333333' });
    expect((await send(alice, { mediaId: id, conversationId: other.body.conversationId })).status).toBe(410);
  });

  it('refusé vers un contact qui bloque, comme un message', async () => {
    await request(app).post('/api/moderation/blocks').set(bearer(bob)).send({ userId: alice.user.id });
    expect((await upload(alice, crypto.randomUUID())).status).toBe(403);
  });
});

describe('limites', () => {
  it('entrées mal formées : refus, pas de panne', async () => {
    const id = crypto.randomUUID();
    expect((await upload(alice, 'pas-un-uuid')).status).toBe(400);
    expect((await upload(alice, id, { conversationId: 'x' })).status).toBe(400);
    expect((await upload(alice, id, { data: Buffer.alloc(0) })).status).toBe(400);
    expect((await send(alice, { mediaId: 'x' })).status).toBe(400);
    const json = await request(app).put(`/api/media/${id}?conversationId=${conv}`).set(bearer(alice)).send({ a: 1 });
    expect(json.status).toBe(400);
  });

  it('fichier trop gros : 413', async () => {
    const res = await upload(alice, crypto.randomUUID(), { data: Buffer.alloc(MEDIA_MAX_BYTES + 1) });
    expect(res.status).toBe(413);
  });

  it('plafond par jour : un refus définitif, que l\'app ne répète pas', async () => {
    await consume(`media:bytes:${alice.user.id}`, MEDIA_MAX_PER_DAY);
    const res = await upload(alice, crypto.randomUUID());
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/demain/);
    expect((await upload(bob, crypto.randomUUID())).status).toBe(201);
  });

  it('espace plein : l\'envoi attend, sans entamer le quota', async () => {
    process.env.MEDIA_TOTAL_MAX_MB = '0.001';
    try {
      const before = await consume(`media:bytes:${alice.user.id}`, 0);
      expect((await upload(alice, crypto.randomUUID())).status).toBe(507);
      expect(await consume(`media:bytes:${alice.user.id}`, 0)).toBe(before);
    } finally {
      delete process.env.MEDIA_TOTAL_MAX_MB;
    }
  });
});

describe('effacement', () => {
  it('2 jours sans message, 30 jours une fois envoyé', async () => {
    const id = crypto.randomUUID();
    await upload(alice, id);
    expect(daysLeft((await row(id)).expires_at)).toBeCloseTo(2, 1);
    await send(alice, { mediaId: id });
    expect(daysLeft((await row(id)).expires_at)).toBeCloseTo(30, 1);
  });

  it('message éphémère : le fichier disparaît avec lui', async () => {
    const id = crypto.randomUUID();
    await upload(alice, id);
    const { body } = await send(alice, { mediaId: id, expiresIn: 3600 });
    expect((await row(id)).expires_at.toISOString()).toBe(body.expiresAt);

    await pool.query(`UPDATE messages SET expires_at = NOW() - INTERVAL '1 second'`);
    await pool.query(`UPDATE media SET expires_at = NOW() - INTERVAL '1 second'`);
    expect((await download(bob, id)).status).toBe(404);   // avant même la purge
    await purgeExpiredMessages();
    expect(await purgeExpiredMedia()).toBe(1);
    expect(await row(id)).toBeUndefined();
  });

  it('message supprimé : le fichier aussi', async () => {
    const id = crypto.randomUUID();
    await upload(alice, id);
    const { body } = await send(alice, { mediaId: id });
    await request(app).delete(`/api/messages/${body.id}`).set(bearer(alice));
    expect(await row(id)).toBeUndefined();
  });

  it.each(['alice', 'bob'])('compte supprimé (%s) : plus aucun fichier dans ses conversations', async (who) => {
    const [a, b] = [crypto.randomUUID(), crypto.randomUUID()];
    await upload(alice, a);
    await send(alice, { mediaId: a });
    await upload(bob, b);
    const res = await request(app).delete('/api/account').set(bearer(who === 'alice' ? alice : bob));
    expect(res.status).toBe(200);
    expect((await pool.query('SELECT 1 FROM media')).rowCount).toBe(0);
  });
});
