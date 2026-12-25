/**
 * Messages non lus : compteur par conversation, pastille des notifications, et
 * message:read, qui passe ici par une vraie connexion WebSocket.
 */
const http = require('http');
const WebSocket = require('ws');
const request = require('supertest');
const { createApp } = require('../app');
const { pool, initDB } = require('../models/db');
const { initWebSocket, isOnline } = require('../services/websocket');
const { sendPushNotifications } = require('../services/push');
const { createUserAndLogin } = require('./helpers/auth');

jest.mock('../services/redis');
jest.mock('../services/push', () => ({ sendPushNotifications: jest.fn().mockResolvedValue(undefined) }));

let app, server, io;
let alice, bob, carol, convAB;

beforeAll(async () => {
  await initDB();
  app = createApp();
  server = http.createServer(app);
  io = initWebSocket(server);
  await new Promise((resolve) => server.listen(0, resolve));
});

afterAll(async () => {
  io.disconnectSockets(true);
  await new Promise((resolve) => io.close(resolve));
  await pool.end();
});

beforeEach(async () => {
  sendPushNotifications.mockClear();
  await pool.query('DELETE FROM otp_codes');
  await pool.query('DELETE FROM users');
  alice = await createUserAndLogin(app, '+32471111111');
  bob = await createUserAndLogin(app, '+32472222222');
  carol = await createUserAndLogin(app, '+32473333333');
  convAB = await converse(alice, '+32472222222');
});

const as = (user) => ({ Authorization: `Bearer ${user.token}` });

async function converse(user, phone) {
  const res = await request(app).post('/api/contacts/find').set(as(user)).send({ phone });
  return res.body.conversationId;
}

async function send(user, conversationId, extra = {}) {
  const res = await request(app).post('/api/messages').set(as(user))
    .send({ conversationId, ciphertext: 'AAAA', iv: 'BBBB', ...extra });
  expect(res.status).toBe(201);
  return res.body.id;
}

/** { conversation_id: nombre } */
async function unread(user) {
  const res = await request(app).get('/api/contacts/conversations').set(as(user));
  return Object.fromEntries(res.body.conversations.map((c) => [c.conversation_id, c.unread_count]));
}

async function until(check) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('condition jamais remplie');
}

/** Client Socket.IO réduit au protocole : `raw` envoie une trame telle quelle. */
async function connect(user) {
  const ws = new WebSocket(`ws://localhost:${server.address().port}/socket.io/?EIO=4&transport=websocket`);
  ws.on('message', (frame) => {
    if (frame.toString().startsWith('0')) ws.send(`40${JSON.stringify({ token: user.token })}`);
  });
  await until(() => isOnline(user.user.id));
  return { raw: (frame) => ws.send(frame), close: () => ws.close() };
}

describe('nombre de messages non lus', () => {
  it('compte ce que le destinataire a reçu, pas ce que l\'expéditeur a écrit', async () => {
    await send(alice, convAB);
    await send(alice, convAB);
    expect(await unread(bob)).toEqual({ [convAB]: 2 });
    expect(await unread(alice)).toEqual({ [convAB]: 0 });
  });

  it('revient à zéro quand la conversation est ouverte, sans toucher aux autres', async () => {
    const convCB = await converse(carol, '+32472222222');
    await send(alice, convAB);
    await send(carol, convCB);

    await request(app).get(`/api/messages/${convAB}`).set(as(bob)).expect(200);
    expect(await unread(bob)).toEqual({ [convAB]: 0, [convCB]: 1 });
  });

  it('relire ses propres messages ne change rien chez l\'autre', async () => {
    await send(alice, convAB);
    await request(app).get(`/api/messages/${convAB}`).set(as(alice)).expect(200);
    expect(await unread(bob)).toEqual({ [convAB]: 1 });
  });

  it('ignore les messages supprimés ou expirés', async () => {
    const id = await send(alice, convAB);
    await request(app).delete(`/api/messages/${id}`).set(as(alice)).expect(200);
    const ephemeral = await send(alice, convAB, { expiresIn: 3600 });
    expect(await unread(bob)).toEqual({ [convAB]: 1 });

    await pool.query('UPDATE messages SET expires_at = NOW() - INTERVAL \'1 minute\' WHERE id = $1', [ephemeral]);
    expect(await unread(bob)).toEqual({ [convAB]: 0 });
  });
});

describe('aperçu dans la liste (peek)', () => {
  const peek = (user, query = '') =>
    request(app).get(`/api/messages/${convAB}/peek${query}`).set(as(user));

  it('rend les mêmes messages, sans en marquer aucun comme lu', async () => {
    const ids = [await send(alice, convAB), await send(alice, convAB)];
    const res = await peek(bob).expect(200);
    expect(res.body.messages.map((m) => m.id)).toEqual(ids);
    expect(res.body.messages[0]).toMatchObject({ ciphertext: 'AAAA', iv: 'BBBB', sender_id: alice.user.id });
    expect(await unread(bob)).toEqual({ [convAB]: 2 });

    const opened = await request(app).get(`/api/messages/${convAB}`).set(as(bob)).expect(200);
    expect(opened.body.messages.map((m) => m.id)).toEqual(ids);
    expect(await unread(bob)).toEqual({ [convAB]: 0 });
  });

  it('mêmes pages, mêmes refus que la lecture', async () => {
    await send(alice, convAB);
    const [first] = (await peek(bob)).body.messages;
    expect((await peek(bob, `?before=${first.sent_at}`)).body.messages).toEqual([]);
    await peek(bob, '?before=demain').expect(400);
    await peek(carol).expect(403);
    await request(app).get(`/api/messages/${convAB}/peek`).expect(401);
    await request(app).get('/api/messages/pas-un-uuid/peek').set(as(bob)).expect(400);
  });
});

describe('pastille des notifications', () => {
  it('donne le total de toutes les conversations, message envoyé compris', async () => {
    const convCB = await converse(carol, '+32472222222');
    await request(app).post('/api/push/register').set(as(bob))
      .send({ token: 'ExponentPushToken[bob]', platform: 'ios' });

    await send(alice, convAB);
    await until(() => sendPushNotifications.mock.calls.length === 1);
    await send(carol, convCB);
    await until(() => sendPushNotifications.mock.calls.length === 2);

    const [tokens, content] = sendPushNotifications.mock.calls[1];
    expect(tokens).toEqual(['ExponentPushToken[bob]']);
    expect(content).toMatchObject({ badge: 2, data: { conversationId: convCB } });
  });

  it('rien pour un destinataire en ligne', async () => {
    await request(app).post('/api/push/register').set(as(bob))
      .send({ token: 'ExponentPushToken[bob]', platform: 'ios' });
    const socket = await connect(bob);
    await send(alice, convAB);
    socket.close();
    await until(() => !isOnline(bob.user.id));
    expect(sendPushNotifications).not.toHaveBeenCalled();
  });
});

describe('message:read', () => {
  const readAt = async (id) =>
    (await pool.query('SELECT read_at FROM messages WHERE id = $1', [id])).rows[0].read_at;
  const read = (messageId) => `42${JSON.stringify(['message:read', { messageId }])}`;

  it('marque un message reçu', async () => {
    const id = await send(alice, convAB);
    const socket = await connect(bob);
    socket.raw(read(id));
    await until(() => readAt(id));
    expect(await unread(bob)).toEqual({ [convAB]: 0 });
    socket.close();
  });

  it('ni l\'expéditeur ni un tiers ne peuvent le marquer, et une trame mal formée est ignorée', async () => {
    const [victim, control] = [await send(alice, convAB), await send(bob, convAB)];
    const third = await connect(carol);
    const sender = await connect(alice);
    third.raw(read(victim));
    sender.raw(read(victim));
    sender.raw('42["message:read"]');
    sender.raw('42["message:read",null]');
    sender.raw(read('pas-un-uuid'));
    sender.raw(read(control));               // légitime, traité après les autres
    await until(() => readAt(control));
    expect(await readAt(victim)).toBeNull();
    third.close();
    sender.close();
  });
});
