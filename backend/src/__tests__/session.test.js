/** Sessions : ce qui les ferme, sur l'API et sur la connexion temps réel. */
const http = require('http');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const { io: connect } = require('socket.io-client');
const { createApp } = require('../app');
const { pool, initDB } = require('../models/db');
const { initWebSocket, dropClosedSessions, isOnline } = require('../services/websocket');
const { createUserAndLogin, TEST_PUBLIC_KEY } = require('./helpers/auth');

jest.mock('../services/redis');

const PHONE = '+32471000001';
let app, server, url;
const sockets = [];

beforeAll(async () => {
  await initDB();
  app = createApp();
  server = http.createServer(app);
  initWebSocket(server);
  await new Promise((r) => server.listen(0, '::1', r));
  url = `http://[::1]:${server.address().port}`;
});
afterEach(() => { sockets.splice(0).forEach((s) => s.disconnect()); });
afterAll(async () => { server.close(); await pool.end(); });
beforeEach(async () => {
  await pool.query('DELETE FROM otp_codes');
  await pool.query('DELETE FROM users');
});

const open = (token) => new Promise((resolve, reject) => {
  const s = connect(url, { auth: { token }, transports: ['websocket'], reconnection: false, forceNew: true });
  sockets.push(s);
  s.on('connect', () => resolve(s));
  s.on('connect_error', reject);
});
const closed = (s) => new Promise((resolve) => (s.connected ? s.on('disconnect', resolve) : resolve()));
const list = (token) => request(app).get('/api/contacts/conversations').set('Authorization', `Bearer ${token}`);
const post = (path, token) => request(app).post(path).set('Authorization', `Bearer ${token}`);

describe('fin de session', () => {
  it('déconnexion : jeton refusé partout, plus de notifications, connexion coupée', async () => {
    const { token, user } = await createUserAndLogin(app, PHONE);
    await post('/api/push/register', token).send({ token: 'ExponentPushToken[abc]', platform: 'ios' });
    const s = await open(token);

    expect((await post('/api/auth/logout', token)).status).toBe(200);
    await closed(s);
    expect((await list(token)).status).toBe(401);
    expect((await post('/api/auth/refresh', token)).status).toBe(401);
    await expect(open(token)).rejects.toThrow('Invalid token');
    const { rows } = await pool.query('SELECT 1 FROM device_tokens WHERE user_id = $1', [user.id]);
    expect(rows).toHaveLength(0);
  });

  it('connexion sur un autre téléphone : la session précédente se ferme', async () => {
    const first = await createUserAndLogin(app, PHONE);
    const s = await open(first.token);
    const second = await createUserAndLogin(app, PHONE);
    await closed(s);
    expect((await list(first.token)).status).toBe(401);
    expect((await list(second.token)).status).toBe(200);
  });

  it('compte supprimé : plus rien n\'est accepté, sauf redemander la suppression', async () => {
    const { token, user } = await createUserAndLogin(app, PHONE);
    const s = await open(token);
    const remove = () => request(app).delete('/api/account').set('Authorization', `Bearer ${token}`);
    expect((await remove()).status).toBe(200);
    await closed(s);

    expect((await list(token)).status).toBe(401);
    expect((await request(app).patch('/api/account/display-name').set('Authorization', `Bearer ${token}`)
      .send({ displayName: 'Moi' })).status).toBe(401);
    const { rows } = await pool.query('SELECT display_name FROM users WHERE id = $1', [user.id]);
    expect(rows[0].display_name).toBeNull();
    expect((await remove()).status).toBe(200);
  });

  it('suspension : la connexion ouverte est coupée au passage suivant', async () => {
    const a = await createUserAndLogin(app, PHONE);
    const b = await createUserAndLogin(app, '+32471000002');
    const [sa, sb] = [await open(a.token), await open(b.token)];
    await pool.query('UPDATE users SET suspended_at = NOW() WHERE id = $1', [a.user.id]);
    expect(await dropClosedSessions()).toBe(1);
    await closed(sa);
    expect(sb.connected).toBe(true);
  });
});

describe('jetons', () => {
  it('jeton d\'une version précédente, sans numéro de session : accepté', async () => {
    const { user } = await createUserAndLogin(app, PHONE);
    await pool.query('UPDATE users SET token_version = 0 WHERE id = $1', [user.id]);
    const old = jwt.sign({ sub: user.id }, process.env.JWT_SECRET, { expiresIn: '1h' });
    expect((await list(old)).status).toBe(200);
    expect((await post('/api/auth/refresh', old)).status).toBe(200);
  });

  it('autre algorithme, autre secret ou compte inconnu : refusé', async () => {
    const { user } = await createUserAndLogin(app, PHONE);
    const claims = { sub: user.id, v: 1 };
    const none = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${
      Buffer.from(JSON.stringify(claims)).toString('base64url')}.`;
    const bad = [
      none,
      jwt.sign(claims, 'un autre secret'),
      jwt.sign(claims, process.env.JWT_SECRET, { algorithm: 'HS512' }),
      jwt.sign({ sub: '00000000-0000-4000-8000-000000000000' }, process.env.JWT_SECRET),
    ];
    for (const token of bad) expect((await list(token)).status).toBe(401);
  });
});

describe('connexion temps réel', () => {
  it('cinq connexions par compte : la plus ancienne laisse sa place', async () => {
    const { token, user } = await createUserAndLogin(app, PHONE);
    const all = [];
    for (let i = 0; i < 6; i++) all.push(await open(token));
    await closed(all[0]);
    expect(all.slice(1).every((s) => s.connected)).toBe(true);
    expect(isOnline(user.id)).toBe(true);
  });

  it('trop d\'événements à la suite : connexion coupée', async () => {
    const { token } = await createUserAndLogin(app, PHONE);
    const s = await open(token);
    for (let i = 0; i < 400; i++) s.emit('message:read', { messageId: 'x' });
    await closed(s);
  });

  it('un message trop gros coupe la connexion', async () => {
    const { token } = await createUserAndLogin(app, PHONE);
    const s = await open(token);
    s.emit('message:read', { messageId: 'x'.repeat(100000) });
    await closed(s);
  });
});

describe('code de connexion', () => {
  const ask = () => request(app).post('/api/auth/request-otp').send({ phone: PHONE });
  const verify = (code) => request(app).post('/api/auth/verify-otp').send({ phone: PHONE, code, publicKey: TEST_PUBLIC_KEY });

  it('cinq essais par code, même envoyés tous ensemble', async () => {
    await ask();
    const res = await Promise.all(Array.from({ length: 30 }, (_, i) => verify(String(200000 + i))));
    expect(res.filter((r) => r.status === 401)).toHaveLength(5);
    expect(res.filter((r) => r.status === 429)).toHaveLength(25);
    expect((await verify('123456')).status).toBe(429);
  });

  it('un code sert une fois, même présenté plusieurs fois au même instant', async () => {
    await ask();
    const res = await Promise.all(Array.from({ length: 5 }, () => verify('123456')));
    expect(res.filter((r) => r.status === 200)).toHaveLength(1);
  });
});
