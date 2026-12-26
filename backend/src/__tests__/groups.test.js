/**
 * Groupes : qui peut quoi, qui reçoit quoi, et ce que le serveur oublie.
 */
const crypto = require('crypto');
const request = require('supertest');
const { createApp } = require('../app');
const { pool, initDB } = require('../models/db');
const { isOnline } = require('../services/websocket');
const { sendPushNotifications } = require('../services/push');
const { getRedis } = require('../services/redis');
const { countUnread } = require('../services/unread');
const media = require('../services/media');
const { purgeGroupMessages, repairGroups, GROUPS_MAX_PER_USER } = require('../services/groups');
const { signToken } = require('../services/session');

const mockEmitted = [];      // { to: identifiant, event, data }
jest.mock('../services/redis');
jest.mock('../services/push', () => ({ sendPushNotifications: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../services/websocket', () => ({
  getIO: () => ({ to: (room) => ({ emit: (event, data) => mockEmitted.push({ to: room.slice(5), event, data }) }) }),
  initWebSocket: jest.fn(),
  isOnline: jest.fn(),
  dropClosedSessions: jest.fn(),
}));

let app, ana, bob, cleo, dan;
const PHONE = { ana: '+32471000001', bob: '+32471000002', cleo: '+32471000003', dan: '+32471000004' };
const uuid = () => crypto.randomUUID();
const as = (u, method, path) => request(app)[method](path).set('Authorization', `Bearer ${u.token}`);
const count = async (table) => (await pool.query(`SELECT COUNT(*)::int AS n FROM ${table}`)).rows[0].n;
const settled = () => new Promise((r) => setTimeout(r, 30));      // ce qui part après la réponse

/** Compte avec des clés publiées et une app à jour. Sans code SMS : ce n'est pas l'objet ici. */
async function person(phone, { ready = true } = {}) {
  const { rows: [{ id }] } = await pool.query(
    `INSERT INTO users (phone_hash, phone_last4, public_key) VALUES ($1, $2, 'k') RETURNING id`, [phone, phone.slice(-4)]);
  const u = { id, phone, token: signToken(id, 0) };
  await publish(u, `ik-${phone.slice(-1)}`);
  if (ready) await as(u, 'get', '/api/groups');
  return u;
}
const publish = (u, ikPub) => as(u, 'put', '/api/keys/bundle')
  .send({ ikPub, ikSigningPub: 's', spkPub: 'p', spkSig: 'g', spkId: 1, oneTimePreKeys: [] });
const meet = async (u, other) => (await pool.query(
  'INSERT INTO conversations (participant_a, participant_b) VALUES ($1, $2) RETURNING id', [u.id, other.id].sort())).rows[0].id;

const between = async (a, b) => (await pool.query(
  'SELECT id FROM conversations WHERE $1 IN (participant_a, participant_b) AND $2 IN (participant_a, participant_b)', [a.id, b.id])).rows[0].id;

const create = (u, members, id = uuid()) => as(u, 'post', '/api/groups').send({ id, memberIds: members.map((m) => m.id) });
const read = async (u, g) => (await as(u, 'get', `/api/groups/${g}`)).body.group;
const names = (group) => group.members.map((m) => m.id).sort();
const ids = (...people) => people.map((p) => p.id).sort();

/** Enveloppes pour tous les autres membres, comme l'app les prépare. */
async function envelopes(u, g) {
  const { members } = await read(u, g);
  return members.filter((m) => m.id !== u.id).map((m) => ({ to: m.id, ik: m.ik_pub, data: `pour ${m.id}` }));
}
/** `version` : celle du groupe au moment de l'envoi, sauf si l'essai en donne une autre. */
const post = async (u, g, body) => as(u, 'post', `/api/groups/${g}/messages`)
  .send({ id: uuid(), version: await versionOf(g), ciphertext: 'c', iv: 'i', ...body });
const versionOf = async (g) => (await pool.query('SELECT version FROM groups WHERE id = $1', [g])).rows[0]?.version ?? 0;
const say = async (u, g, body = {}) => post(u, g, { envelopes: await envelopes(u, g), ...body });
const inbox = async (u, g, after) =>
  (await as(u, 'get', `/api/groups/${g}/messages${after ? `?after=${after}` : ''}`)).body.messages;
const ack = (u, g, list) => as(u, 'post', `/api/groups/${g}/messages/read`).send({ ids: list.map((m) => m.id) });
const upload = (u, g, id = uuid(), size = 50) => as(u, 'put', `/api/media/${id}?groupId=${g}`)
  .set('Content-Type', 'application/octet-stream').send(Buffer.alloc(size, 7)).then((res) => ({ res, id }));

/** Ana (administratrice), Bob et Cléo. Dan est un contact d'Ana, pas du groupe. */
async function trio() {
  const res = await create(ana, [bob, cleo]);
  expect(res.status).toBe(201);
  return res.body.group.id;
}

beforeAll(async () => { await initDB(); app = createApp(); });
beforeEach(async () => {
  for (const table of ['reports', 'groups', 'media', 'conversations', 'users']) await pool.query(`DELETE FROM ${table}`);
  isOnline.mockReturnValue(true);
  sendPushNotifications.mockClear();
  [ana, bob, cleo, dan] = await Promise.all(Object.values(PHONE).map((p) => person(p)));
  for (const other of [bob, cleo, dan]) await meet(ana, other);
  mockEmitted.length = 0;
});
afterAll(() => pool.end());

describe('créer un groupe', () => {
  it('celui qui le crée en est l\'administrateur, et chacun le voit dans sa liste', async () => {
    const g = await trio();
    for (const u of [ana, bob, cleo]) {
      const { groups } = (await as(u, 'get', '/api/groups')).body;
      expect(groups).toHaveLength(1);
      expect(groups[0]).toMatchObject({ id: g, is_admin: u === ana, muted: false, unread_count: 0, waiting_count: 0 });
      expect(names(groups[0])).toEqual(ids(ana, bob, cleo));
      expect(groups[0].members.filter((m) => m.is_admin).map((m) => m.id)).toEqual([ana.id]);
    }
    await settled();
    expect(mockEmitted.filter((e) => e.event === 'group:changed').map((e) => e.to).sort()).toEqual(ids(ana, bob, cleo));
  });

  it('absent de la liste des conversations : les apps d\'avant ne le voient pas', async () => {
    await trio();
    const { conversations } = (await as(ana, 'get', '/api/contacts/conversations')).body;
    expect(conversations).toHaveLength(3);
    expect(conversations.every((c) => c.contact_id)).toBe(true);
  });

  it('redemandé après une réponse perdue : le même groupe, une seule fois', async () => {
    const id = uuid();
    expect((await create(ana, [bob], id)).status).toBe(201);
    const again = await create(ana, [bob], id);
    expect(again.status).toBe(200);
    expect(again.body.group.id).toBe(id);
    expect(await count('groups')).toBe(1);
  });

  it('l\'identifiant du groupe d\'un autre ne donne pas accès à ce groupe', async () => {
    const g = await trio();
    await meet(dan, bob);
    expect((await create(dan, [bob], g)).status).toBe(403);
    expect(names(await read(ana, g))).toEqual(ids(ana, bob, cleo));
  });

  it('seulement ses contacts', async () => {
    const res = await create(bob, [cleo]);
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('Une de ces personnes n\'est pas dans vos contacts ROPE.');
    expect((await create(ana, [{ id: uuid() }])).status).toBe(403);
    expect(await count('groups')).toBe(0);
  });

  it('jamais quelqu\'un qui a bloqué, ou qui est bloqué, ni un compte suspendu : même réponse', async () => {
    await pool.query('UPDATE users SET display_name = $2 WHERE id = $1', [bob.id, 'Bob']);
    const refusal = 'Impossible d\'ajouter Bob à un groupe.';
    await as(bob, 'post', '/api/moderation/blocks').send({ userId: ana.id });
    expect((await create(ana, [bob, cleo])).body.error).toBe(refusal);
    await pool.query('DELETE FROM blocks');
    await as(ana, 'post', '/api/moderation/blocks').send({ userId: bob.id });
    expect((await create(ana, [bob, cleo])).body.error).toBe(refusal);
    await pool.query('DELETE FROM blocks');
    await pool.query('UPDATE users SET suspended_at = NOW() WHERE id = $1', [bob.id]);
    expect((await create(ana, [bob, cleo])).body.error).toBe(refusal);
  });

  it('app pas à jour : ajoutée quand même, et le groupe vit sans elle', async () => {
    const eve = await person('+32471000005', { ready: false });
    await meet(ana, eve);
    const res = await create(ana, [bob, eve]);
    expect(res.status).toBe(201);
    const g = res.body.group.id;
    expect(names(res.body.group)).toEqual(ids(ana, bob, eve));
    expect((await say(ana, g)).status).toBe(201);
    expect(await inbox(bob, g)).toHaveLength(1);
    // Une fois à jour : le groupe est là, avec ce qui s'y est écrit
    const [group] = (await as(eve, 'get', '/api/groups')).body.groups;
    expect(group).toMatchObject({ id: g, unread_count: 1 });
    expect(await inbox(eve, g)).toHaveLength(1);
  });

  it('app pas à jour : jamais administratrice si quelqu\'un d\'autre peut l\'être', async () => {
    const eve = await person('+32471000005', { ready: false });
    await meet(ana, eve);
    const g = (await create(ana, [eve])).body.group.id;
    await as(ana, 'post', `/api/groups/${g}/members`).send({ memberIds: [bob.id] });
    await as(ana, 'delete', `/api/groups/${g}/members/${ana.id}`);
    const { members } = await read(bob, g);
    expect(members.filter((m) => m.is_admin).map((m) => m.id)).toEqual([bob.id]);
  });

  it('entrées mal formées : 400, jamais 500', async () => {
    for (const body of [
      {}, { id: 'x', memberIds: [bob.id] }, { id: uuid() }, { id: uuid(), memberIds: [] },
      { id: uuid(), memberIds: ['x'] }, { id: uuid(), memberIds: { length: 1 } },
      { id: uuid(), memberIds: Array.from({ length: 30 }, uuid) },
    ]) expect((await as(ana, 'post', '/api/groups').send(body)).status).toBe(400);
    const g = await trio();
    const cases = [
      ['get', '/api/groups/x'], ['put', `/api/groups/${g}/muted`, { muted: 'oui' }],
      ['put', `/api/groups/${g}/members/${bob.id}/admin`, { admin: 1 }],
      ['post', `/api/groups/${g}/members`, { memberIds: null }], ['post', `/api/groups/${g}/bundles`, {}],
      ['delete', `/api/groups/${g}/members/x`], ['get', `/api/groups/${g}/messages?after=x`],
      ['get', `/api/groups/${g}/messages?after=${uuid()}&after=${uuid()}`],
      ['post', `/api/groups/${g}/messages/read`, { ids: ['x'] }], ['post', `/api/groups/${g}/messages/read`, {}],
      ['post', '/api/moderation/reports', { groupId: 'x', reason: 'spam' }],
      ['put', `/api/media/${uuid()}?groupId=x`],
    ];
    for (const [method, path, body] of cases) {
      expect([path, (await as(ana, method, path).send(body)).status]).toEqual([path, 400]);
    }
  });
});

describe('membres', () => {
  it('un administrateur ajoute et retire ; les autres ne peuvent pas', async () => {
    const g = await trio();
    await meet(bob, dan);
    expect((await as(bob, 'post', `/api/groups/${g}/members`).send({ memberIds: [dan.id] })).status).toBe(403);
    expect((await as(bob, 'delete', `/api/groups/${g}/members/${cleo.id}`)).status).toBe(403);
    expect((await as(bob, 'put', `/api/groups/${g}/members/${bob.id}/admin`).send({ admin: true })).status).toBe(403);

    const added = await as(ana, 'post', `/api/groups/${g}/members`).send({ memberIds: [dan.id, bob.id] });
    expect(names(added.body.group)).toEqual(ids(ana, bob, cleo, dan));
    mockEmitted.length = 0;
    expect((await as(ana, 'delete', `/api/groups/${g}/members/${bob.id}`)).status).toBe(200);
    expect(names(await read(ana, g))).toEqual(ids(ana, cleo, dan));
    await settled();
    expect(mockEmitted.map((e) => e.to)).toContain(bob.id);       // prévenu aussi
  });

  it('retiré : plus rien du groupe n\'est accessible', async () => {
    const g = await trio();
    const sent = (await say(ana, g)).body.id;
    const { id: file } = await upload(ana, g);
    await say(ana, g, { mediaId: file });
    await as(ana, 'delete', `/api/groups/${g}/members/${bob.id}`);
    expect((await as(bob, 'get', '/api/groups')).body.groups).toEqual([]);
    for (const [method, path] of [
      ['get', `/api/groups/${g}`], ['get', `/api/groups/${g}/messages`], ['put', `/api/groups/${g}/muted`],
      ['post', `/api/groups/${g}/bundles`], ['put', `/api/media/${uuid()}?groupId=${g}`],
    ]) {
      const res = await as(bob, method, path).send({ muted: true, userIds: [ana.id] });
      expect([path, res.status, res.body.error]).toEqual([path, 403, 'Vous ne faites plus partie de ce groupe.']);
    }
    expect((await as(bob, 'get', `/api/media/${file}`)).status).toBe(404);
    expect((await post(bob, g, { envelopes: [] })).status).toBe(403);
    expect((await inbox(cleo, g)).map((m) => m.id)).toContain(sent);
  });

  it('30 personnes au plus', async () => {
    const g = await trio();
    await pool.query(
      `WITH u AS (INSERT INTO users (phone_hash, phone_last4, public_key)
                  SELECT 'h' || n, '0000', 'k' FROM generate_series(1, 26) n RETURNING id)
       INSERT INTO group_members (group_id, user_id) SELECT $1, id FROM u`, [g]);
    const eve = await person('+32471000005');
    await meet(ana, eve);
    const both = await as(ana, 'post', `/api/groups/${g}/members`).send({ memberIds: [dan.id, eve.id] });
    expect(both.status).toBe(409);
    expect(both.body.error).toBe('Un groupe compte 30 personnes au plus.');
    expect((await as(ana, 'post', `/api/groups/${g}/members`).send({ memberIds: [dan.id] })).status).toBe(200);
  });

  it('plusieurs administrateurs, mais jamais aucun', async () => {
    const g = await trio();
    const admin = (u, who, on) => as(u, 'put', `/api/groups/${g}/members/${who.id}/admin`).send({ admin: on });
    const last = await admin(ana, ana, false);
    expect([last.status, last.body.error]).toEqual([409, 'Nommez d\'abord un autre administrateur.']);
    expect((await admin(ana, bob, true)).status).toBe(200);
    expect((await admin(bob, ana, false)).status).toBe(200);
    expect((await admin(ana, cleo, true)).status).toBe(403);
    expect((await admin(bob, dan, true)).status).toBe(404);        // pas du groupe
  });

  it('quitter : ouvert à tous ; le dernier administrateur laisse sa place au plus ancien', async () => {
    const g = await trio();
    await as(ana, 'post', `/api/groups/${g}/members`).send({ memberIds: [dan.id] });
    await pool.query(`UPDATE group_members SET joined_at = NOW() - INTERVAL '1 day' WHERE user_id = $1`, [cleo.id]);
    expect((await as(ana, 'delete', `/api/groups/${g}/members/${ana.id}`)).status).toBe(200);
    const group = await read(bob, g);
    expect(group.members.filter((m) => m.is_admin).map((m) => m.id)).toEqual([cleo.id]);
    expect((await as(ana, 'delete', `/api/groups/${g}/members/${ana.id}`)).status).toBe(403);
  });

  it('le dernier parti emporte le groupe', async () => {
    const g = await trio();
    await say(ana, g);
    for (const u of [bob, ana, cleo]) await as(u, 'delete', `/api/groups/${g}/members/${u.id}`);
    for (const table of ['groups', 'group_members', 'group_messages', 'group_envelopes']) expect(await count(table)).toBe(0);
  });

  it('seul administrateur suspendu : un autre prend sa place, et il disparaît des membres', async () => {
    const g = await trio();
    await pool.query('UPDATE users SET suspended_at = NOW() WHERE id = $1', [ana.id]);
    await repairGroups();
    const group = await read(bob, g);
    expect(names(group)).toEqual(ids(bob, cleo));
    expect(group.members.filter((m) => m.is_admin)).toHaveLength(1);
  });

  it('nouveau venu : il ne reçoit rien de ce qui a été écrit avant lui', async () => {
    const g = await trio();
    await say(ana, g);
    await as(ana, 'post', `/api/groups/${g}/members`).send({ memberIds: [dan.id] });
    expect(await inbox(dan, g)).toEqual([]);
    await say(ana, g);
    expect(await inbox(dan, g)).toHaveLength(1);
  });

  it('chaque changement de membre augmente la version, les messages non', async () => {
    const g = await trio();
    const version = async () => (await read(ana, g)).version;
    const seen = [await version()];
    await say(ana, g);
    expect(await version()).toBe(seen[0]);
    await as(ana, 'post', `/api/groups/${g}/members`).send({ memberIds: [dan.id] });
    seen.push(await version());
    await as(ana, 'put', `/api/groups/${g}/members/${bob.id}/admin`).send({ admin: true });
    seen.push(await version());
    await as(cleo, 'delete', `/api/groups/${g}/members/${cleo.id}`);
    seen.push(await version());
    expect(seen).toEqual([...new Set(seen)].sort((a, b) => a - b));
  });

  it('deux ajouts en même temps : personne n\'est perdu', async () => {
    const g = (await create(ana, [bob])).body.group.id;
    const add = (u) => as(ana, 'post', `/api/groups/${g}/members`).send({ memberIds: [u.id] });
    const res = await Promise.all([add(cleo), add(dan), add(cleo)]);
    expect(res.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(names(await read(ana, g))).toEqual(ids(ana, bob, cleo, dan));
  });
});

describe('messages', () => {
  it('chacun reçoit le contenu, et l\'enveloppe qui lui est destinée', async () => {
    const g = await trio();
    const res = await say(ana, g, { ciphertext: 'contenu' });
    expect(res.status).toBe(201);
    for (const u of [bob, cleo]) {
      const [m] = await inbox(u, g);
      expect(m).toMatchObject({ id: res.body.id, sender_id: ana.id, ciphertext: 'contenu', envelope: `pour ${u.id}`, silent: false });
      expect(mockEmitted.filter((e) => e.event === 'group:message' && e.to === u.id).map((e) => e.data)).toEqual([{ groupId: g }]);
    }
    expect(await inbox(ana, g)).toEqual([]);
    expect(mockEmitted.some((e) => e.event === 'group:message' && e.to === ana.id)).toBe(false);
  });

  it('renvoyé après une réponse perdue : une seule fois, même s\'il a été lu, ou si l\'on a quitté le groupe', async () => {
    const g = await trio();
    const body = { id: uuid(), envelopes: await envelopes(ana, g) };
    const first = await post(ana, g, body);
    mockEmitted.length = 0;
    const second = await post(ana, g, body);
    expect([second.status, second.body]).toEqual([200, first.body]);
    expect(mockEmitted).toEqual([]);
    for (const u of [bob, cleo]) await ack(u, g, await inbox(u, g));
    expect((await post(ana, g, body)).body).toEqual(first.body);
    await as(ana, 'delete', `/api/groups/${g}/members/${ana.id}`);
    expect((await post(ana, g, body)).body).toEqual(first.body);
    expect(await inbox(bob, g)).toEqual([]);
  });

  it('l\'identifiant d\'un message d\'un autre est refusé', async () => {
    const g = await trio();
    const { id } = (await say(ana, g)).body;
    expect((await say(bob, g, { id })).status).toBe(400);
  });

  it('un membre sans enveloppe, ou avec une ancienne identité : 409, rien n\'est enregistré', async () => {
    const g = await trio();
    const all = await envelopes(ana, g);
    expect((await post(ana, g, { envelopes: all.slice(1) })).status).toBe(409);
    await publish(bob, 'ik-nouveau-telephone');
    expect((await post(ana, g, { envelopes: all })).status).toBe(409);
    expect(await count('group_messages')).toBe(0);
    expect((await say(ana, g)).status).toBe(201);
  });

  it('exclu puis réinvité, avec la même identité : un message préparé avant est refusé', async () => {
    const g = await trio();
    const version = await versionOf(g);
    const all = await envelopes(ana, g);
    await as(ana, 'delete', `/api/groups/${g}/members/${bob.id}`);
    await as(ana, 'post', `/api/groups/${g}/members`).send({ memberIds: [bob.id] });
    expect((await post(ana, g, { version, envelopes: all })).status).toBe(409);
    expect((await post(ana, g, { envelopes: all })).status).toBe(201);
  });

  it('une enveloppe pour quelqu\'un qui n\'est plus du groupe est oubliée', async () => {
    const g = await trio();
    const all = await envelopes(ana, g);
    await as(ana, 'delete', `/api/groups/${g}/members/${bob.id}`);
    expect((await post(ana, g, { envelopes: [...all, { to: dan.id, ik: 'x', data: 'x' }] })).status).toBe(201);
    expect((await pool.query('SELECT recipient_id FROM group_envelopes')).rows).toEqual([{ recipient_id: cleo.id }]);
  });

  it('lu par tous : le contenu quitte le serveur', async () => {
    const g = await trio();
    await say(ana, g, { ciphertext: 'secret' });
    await ack(bob, g, await inbox(bob, g));
    expect(await inbox(bob, g)).toEqual([]);
    expect((await inbox(cleo, g))[0].ciphertext).toBe('secret');
    await ack(cleo, g, await inbox(cleo, g));
    const { rows } = await pool.query('SELECT ciphertext, iv FROM group_messages');
    expect(rows).toEqual([{ ciphertext: '', iv: '' }]);
    expect(await count('group_envelopes')).toBe(0);
  });

  it('marquer lu ne touche que ses propres messages, dans ce groupe', async () => {
    const g = await trio();
    const other = (await create(ana, [bob])).body.group.id;
    await say(ana, g);
    const mine = await inbox(bob, g);
    await ack(ana, g, mine);
    await ack(bob, other, mine);
    expect(await inbox(bob, g)).toHaveLength(1);
    expect(await inbox(cleo, g)).toHaveLength(1);
  });

  it('non lus : comptés, sauf les réglages du groupe (silencieux)', async () => {
    const g = await trio();
    await say(ana, g);
    await say(ana, g, { silent: true });
    const [group] = (await as(bob, 'get', '/api/groups')).body.groups;
    expect(group).toMatchObject({ unread_count: 1, waiting_count: 2 });
    expect(await countUnread(bob.id)).toBe(1);
  });

  it('120 messages en retard : dans l\'ordre, page par page, sans en manquer', async () => {
    const g = await trio();
    const sent = [];
    const all = await envelopes(ana, g);
    for (let i = 0; i < 120; i++) sent.push((await post(ana, g, { envelopes: all })).body.id);
    const got = [];
    for (let page = await inbox(bob, g); page.length; page = await inbox(bob, g, got[got.length - 1])) got.push(...page.map((m) => m.id));
    expect(got).toEqual(sent);
  });

  it('envois simultanés de tous : aucun ne se perd ni ne se bloque', async () => {
    const g = await trio();
    const every = await Promise.all([ana, bob, cleo].map(async (u) => [u, await envelopes(u, g)]));
    const res = await Promise.all(every.flatMap(([u, e]) => Array.from({ length: 5 }, () => post(u, g, { envelopes: e }))));
    expect(res.every((r) => r.status === 201)).toBe(true);
    expect(await inbox(ana, g)).toHaveLength(10);
  });

  it('éphémère : expiré, il n\'est plus rendu ni compté, puis il est effacé', async () => {
    const g = await trio();
    const res = await say(ana, g, { expiresIn: 3600 });
    expect(new Date(res.body.expiresAt) - new Date(res.body.sentAt)).toBe(3600_000);
    await pool.query(`UPDATE group_messages SET expires_at = NOW() - INTERVAL '1 second'`);
    expect(await inbox(bob, g)).toEqual([]);
    expect(await countUnread(bob.id)).toBe(0);
    await purgeGroupMessages();
    expect(await count('group_envelopes')).toBe(0);
    expect((await pool.query('SELECT ciphertext FROM group_messages')).rows[0].ciphertext).toBe('');
  });

  it('jamais réclamé : 90 jours. Lu par tous : sa trace disparaît après 30 jours', async () => {
    const g = await trio();
    const [read1, waiting] = [(await say(ana, g)).body.id, (await say(ana, g)).body.id];
    for (const u of [bob, cleo]) await ack(u, g, [{ id: read1 }]);
    const left = async () => (await pool.query('SELECT id FROM group_messages')).rows.map((r) => r.id);
    await pool.query(`UPDATE group_messages SET sent_at = NOW() - INTERVAL '31 days'`);
    await purgeGroupMessages();
    expect(await left()).toEqual([waiting]);
    await pool.query(`UPDATE group_messages SET sent_at = NOW() - INTERVAL '91 days'`);
    await purgeGroupMessages();
    expect(await left()).toEqual([]);
  });

  it('lu et retiré au même instant : l\'entretien efface ce que plus personne n\'attend', async () => {
    const g = await trio();
    const [read2, waiting] = [(await say(ana, g)).body.id, (await say(ana, g)).body.id];
    // Chacun a vu l'enveloppe de l'autre encore là : aucun n'a effacé le contenu
    await pool.query('DELETE FROM group_envelopes WHERE message_id = $1', [read2]);
    await purgeGroupMessages();
    const { rows } = await pool.query(`SELECT id FROM group_messages WHERE ciphertext <> ''`);
    expect(rows.map((r) => r.id)).toEqual([waiting]);
  });

  it('messages mal formés : 400', async () => {
    const g = await trio();
    const e = await envelopes(ana, g);
    for (const bad of [
      { envelopes: null }, { envelopes: [{ ...e[0], to: 'x' }] }, { envelopes: [{ ...e[0], data: 'x'.repeat(3000) }] },
      { envelopes: Array(31).fill(e[0]) }, { envelopes: e, ciphertext: 'a\u0000b' }, { envelopes: e, ciphertext: 7 },
      { envelopes: e, expiresIn: 0 }, { envelopes: e, expiresIn: '60' }, { envelopes: e, silent: 'non' },
      { envelopes: e, mediaId: 'x' }, { envelopes: e, id: 'x' }, { envelopes: e, version: null }, { envelopes: e, version: '1' },
    ]) expect((await post(ana, g, bad)).status).toBe(400);
  });

  it('message de 10 000 caractères à 29 personnes : la requête passe', async () => {
    const g = await trio();
    const e = await envelopes(ana, g);
    const heavy = [...e, ...Array.from({ length: 27 }, () => ({ to: uuid(), ik: 'k'.repeat(44), data: 'x'.repeat(600) }))];
    expect((await post(ana, g, { ciphertext: 'x'.repeat(56_000), envelopes: heavy })).status).toBe(201);
  });
});

describe('blocage dans un groupe', () => {
  it('celui qui bloque ne reçoit plus l\'autre, les membres restants si, et rien ne le trahit', async () => {
    const g = await trio();
    expect((await as(bob, 'post', '/api/moderation/blocks').send({ userId: cleo.id })).status).toBe(201);   // sans conversation à deux
    const res = await say(cleo, g);
    expect(res.status).toBe(201);
    expect(Object.keys(res.body).sort()).toEqual(['expiresAt', 'id', 'sentAt']);
    expect(await inbox(bob, g)).toEqual([]);
    expect(await inbox(ana, g)).toHaveLength(1);
    await say(bob, g);
    expect(await inbox(cleo, g)).toHaveLength(1);
  });

  it('seul destinataire qui bloque : message et photo ne restent pas sur le serveur', async () => {
    const g = (await create(ana, [bob])).body.group.id;
    await as(bob, 'post', '/api/moderation/blocks').send({ userId: ana.id });
    const { id } = await upload(ana, g);
    expect((await say(ana, g, { mediaId: id })).status).toBe(201);
    expect(await count('media')).toBe(0);
    expect((await pool.query('SELECT ciphertext FROM group_messages')).rows[0].ciphertext).toBe('');
  });
});

describe('notifications', () => {
  beforeEach(async () => {
    isOnline.mockReturnValue(false);
    for (const u of [bob, cleo]) await as(u, 'post', '/api/push/register').send({ token: `ExponentPushToken[${u.phone}]`, platform: 'ios' });
  });

  it('à chacun, sans le nom du groupe, avec sa pastille', async () => {
    const g = await trio();
    await say(ana, g);
    await settled();
    expect(sendPushNotifications).toHaveBeenCalledTimes(2);
    expect(sendPushNotifications.mock.calls[0][1]).toEqual({
      title: 'Nouveau message', body: 'Vous avez reçu un message chiffré dans un groupe.',
      badge: 1, data: { conversationId: g },
    });
  });

  it('groupe en silencieux : ni notification, ni pastille, pour cette personne seulement', async () => {
    const g = await trio();
    expect((await as(bob, 'put', `/api/groups/${g}/muted`).send({ muted: true })).status).toBe(200);
    await say(ana, g);
    await settled();
    expect(sendPushNotifications.mock.calls.map((c) => c[0])).toEqual([[`ExponentPushToken[${cleo.phone}]`]]);
    expect(await countUnread(bob.id)).toBe(0);
    expect((await as(bob, 'get', '/api/groups')).body.groups[0]).toMatchObject({ muted: true, unread_count: 1 });
    expect((await as(cleo, 'get', '/api/groups')).body.groups[0].muted).toBe(false);
    await as(bob, 'put', `/api/groups/${g}/muted`).send({ muted: false });
    expect(await countUnread(bob.id)).toBe(1);
  });

  it('app pas à jour : ni notification, ni pastille, jusqu\'à sa mise à jour', async () => {
    const g = await trio();
    await pool.query('UPDATE users SET groups_ready = FALSE WHERE id = $1', [bob.id]);
    await say(ana, g);
    await settled();
    expect(sendPushNotifications.mock.calls.map((c) => c[0])).toEqual([[`ExponentPushToken[${cleo.phone}]`]]);
    expect(await countUnread(bob.id)).toBe(0);
    await as(bob, 'get', '/api/groups');
    expect(await countUnread(bob.id)).toBe(1);
    sendPushNotifications.mockClear();
    await say(ana, g);
    await settled();
    expect(sendPushNotifications).toHaveBeenCalledTimes(2);
  });

  it('nom ou description changés : aucune notification', async () => {
    const g = await trio();
    await say(ana, g, { silent: true });
    await settled();
    expect(sendPushNotifications).not.toHaveBeenCalled();
  });
});

describe('photos et vocaux', () => {
  it('gardés jusqu\'à ce que chaque membre les ait reçus', async () => {
    const g = await trio();
    const { res, id } = await upload(ana, g);
    expect(res.status).toBe(201);
    expect((await as(bob, 'get', `/api/media/${id}`)).status).toBe(404);       // message pas encore parti
    expect((await say(ana, g, { mediaId: id })).status).toBe(201);
    expect((await as(dan, 'get', `/api/media/${id}`)).status).toBe(404);
    expect((await as(bob, 'get', `/api/media/${id}`)).status).toBe(200);
    await as(bob, 'delete', `/api/media/${id}`);
    expect((await as(bob, 'get', `/api/media/${id}`)).status).toBe(404);
    expect((await as(cleo, 'get', `/api/media/${id}`)).status).toBe(200);
    await as(dan, 'delete', `/api/media/${id}`);                               // sans effet
    expect(await count('media')).toBe(1);
    await as(cleo, 'delete', `/api/media/${id}`);
    expect(await count('media')).toBe(0);
  });

  it('lire le message n\'efface pas la photo : on peut la demander plus tard', async () => {
    const g = await trio();
    const { id } = await upload(ana, g);
    await say(ana, g, { mediaId: id });
    for (const u of [bob, cleo]) await ack(u, g, await inbox(u, g));
    expect((await as(bob, 'get', `/api/media/${id}`)).status).toBe(200);
  });

  it('gardés 14 jours au plus, et jamais plus que le message', async () => {
    const g = await trio();
    const left = async (id) => {
      const { rows: [f] } = await pool.query('SELECT expires_at FROM media WHERE id = $1', [id]);
      return Math.round((f.expires_at - Date.now()) / 3600_000);
    };
    const [a, b] = [await upload(ana, g), await upload(ana, g)];
    await say(ana, g, { mediaId: a.id });
    await say(ana, g, { mediaId: b.id, expiresIn: 3600 });
    expect(await left(a.id)).toBe(14 * 24);
    expect(await left(b.id)).toBe(1);
  });

  it('le membre qui manquait part, ou est retiré : la photo aussi', async () => {
    const g = await trio();
    const { id } = await upload(ana, g);
    await say(ana, g, { mediaId: id });
    await as(bob, 'delete', `/api/media/${id}`);
    await as(cleo, 'delete', `/api/groups/${g}/members/${cleo.id}`);
    expect(await count('media')).toBe(0);
  });

  it('fichier d\'une autre conversation, d\'un autre groupe ou purgé : 410, l\'app le renvoie', async () => {
    const g = await trio();
    const other = (await create(ana, [bob])).body.group.id;
    const { id } = await upload(ana, other);
    expect((await say(ana, g, { mediaId: id })).status).toBe(410);
    expect((await say(ana, g, { mediaId: uuid() })).status).toBe(410);
    const conv = await between(ana, bob);
    expect((await as(ana, 'post', '/api/messages').send({ conversationId: conv, ciphertext: 'c', iv: 'i', mediaId: id })).status).toBe(410);
  });

  it('un membre absent ne bloque pas l\'expéditeur : ses plus anciennes photos cèdent la place', async () => {
    const g = await trio();
    const [old, recent] = [await upload(ana, g), await upload(ana, g)];
    await say(ana, g, { mediaId: old.id });
    await say(ana, g, { mediaId: recent.id });
    await pool.query('UPDATE media SET size = $1', [50 * 1024 * 1024]);
    const { res } = await upload(ana, g);
    expect(res.status).toBe(201);
    const { rows } = await pool.query('SELECT id FROM media WHERE id = ANY($1)', [[old.id, recent.id]]);
    expect(rows.map((r) => r.id)).toEqual([recent.id]);
  });

  it('une photo à deux n\'est jamais sacrifiée pour un groupe', async () => {
    const conv = await between(ana, bob);
    await media.store({ id: uuid(), ownerId: ana.id, conversationId: conv, data: Buffer.from('x') });
    await pool.query('UPDATE media SET size = $1', [100 * 1024 * 1024]);
    const g = await trio();
    expect((await upload(ana, g)).res.status).toBe(507);
    expect(await count('media')).toBe(1);
  });
});

describe('clés', () => {
  it('celles des membres seulement, et quelques-unes restent pour les conversations à deux', async () => {
    const g = await trio();
    await as(cleo, 'put', '/api/keys/bundle').send({
      ikPub: 'ik-3', ikSigningPub: 's', spkPub: 'p', spkSig: 'g', spkId: 1,
      oneTimePreKeys: Array.from({ length: 4 }, (_, i) => ({ id: i, pub: 'o' })),
    });
    const ask = (u) => as(u, 'post', `/api/groups/${g}/bundles`).send({ userIds: [cleo.id, dan.id, u.id] });
    const first = await ask(bob);
    expect(first.body.bundles.map((b) => [b.userId, b.ikPub, b.opk?.id])).toEqual([[cleo.id, 'ik-3', 0]]);
    expect((await ask(ana)).body.bundles[0].opk).toBeNull();
    expect((await as(cleo, 'get', '/api/keys/status')).body.opkCount).toBe(3);
    // Sans conversation à deux, la route des contacts reste fermée
    expect((await as(bob, 'get', `/api/keys/bundle/${cleo.id}`)).status).toBe(403);
    expect((await ask(dan)).status).toBe(403);
  });

  it('nouveau téléphone : ce qui était chiffré pour l\'ancien est oublié, le reste non', async () => {
    const g = await trio();
    const { id } = await upload(ana, g);
    await say(ana, g, { mediaId: id });
    await publish(bob, 'ik-2');                             // mêmes clés : rien ne change
    expect(await inbox(bob, g)).toHaveLength(1);
    await publish(bob, 'ik-neuf');
    expect(await inbox(bob, g)).toEqual([]);
    expect(await inbox(cleo, g)).toHaveLength(1);
    expect((await as(bob, 'get', `/api/media/${id}`)).status).toBe(404);
    expect((await read(ana, g)).members.find((m) => m.id === bob.id).ik_pub).toBe('ik-neuf');
    await settled();       // les autres le savent aussitôt : un administrateur lui redonne le nom du groupe
    expect(mockEmitted.filter((e) => e.event === 'group:changed').map((e) => e.to)).toEqual(expect.arrayContaining(ids(ana, cleo)));
  });
});

describe('signalements', () => {
  it('un membre, ou tout le groupe ; jamais quelqu\'un d\'extérieur', async () => {
    const g = await trio();
    const report = (u, body) => as(u, 'post', '/api/moderation/reports').send({ groupId: g, reason: 'spam', ...body });
    expect((await report(bob, { userId: cleo.id })).status).toBe(201);
    expect((await report(bob, {})).status).toBe(201);
    expect((await report(bob, { userId: dan.id })).status).toBe(403);
    expect((await report(dan, {})).status).toBe(403);
    const { rows } = await pool.query('SELECT reported_id, group_id, conversation_id FROM reports ORDER BY created_at');
    expect(rows).toEqual([
      { reported_id: cleo.id, group_id: g, conversation_id: null }, { reported_id: null, group_id: g, conversation_id: null },
    ]);
  });

  it('parti juste après avoir écrit : on peut encore le signaler', async () => {
    const g = await trio();
    await say(cleo, g);
    await as(cleo, 'delete', `/api/groups/${g}/members/${cleo.id}`);
    expect((await as(bob, 'post', '/api/moderation/reports').send({ groupId: g, userId: cleo.id, reason: 'harassment' })).status).toBe(201);
  });
});

describe('compte supprimé', () => {
  it('ses messages et fichiers sont effacés, il quitte ses groupes, un autre les administre', async () => {
    const g = await trio();
    const { id } = await upload(ana, g);
    await say(ana, g, { mediaId: id });
    await say(bob, g);
    mockEmitted.length = 0;
    expect((await as(ana, 'delete', '/api/account')).status).toBe(200);
    await settled();
    const group = await read(bob, g);
    expect(names(group)).toEqual(ids(bob, cleo));
    expect(group.members.some((m) => m.is_admin)).toBe(true);
    expect(await count('media')).toBe(0);
    expect((await inbox(cleo, g)).map((m) => m.sender_id)).toEqual([bob.id]);
    expect(mockEmitted.map((e) => e.to).sort()).toEqual(ids(bob, cleo));
    expect((await pool.query('SELECT 1 FROM group_envelopes WHERE recipient_id = $1', [ana.id])).rowCount).toBe(0);
  });

  it('export : ses groupes, sans nom puisque le serveur l\'ignore', async () => {
    const g = await trio();
    await say(bob, g);
    const { groups } = (await as(bob, 'get', '/api/account/export')).body;
    expect(groups).toEqual([{
      id: g, joinedAt: expect.any(String), admin: false, muted: false, memberCount: 3, messagesSentLast30Days: 1,
    }]);
  });
});

describe('plafonds', () => {
  it('20 groupes créés et 200 personnes ajoutées par jour', async () => {
    await getRedis().incrBy(`groups:create:${ana.id}`, 19);
    expect((await create(ana, [bob])).status).toBe(201);
    expect((await create(ana, [bob])).status).toBe(429);
    const g = (await read(ana, (await as(ana, 'get', '/api/groups')).body.groups[0].id)).id;
    await getRedis().incrBy(`groups:invite:${ana.id}`, 199);
    expect((await as(ana, 'post', `/api/groups/${g}/members`).send({ memberIds: [cleo.id] })).status).toBe(429);
  });

  it('compteurs indisponibles : personne n\'est ajouté', async () => {
    const spy = jest.spyOn(getRedis(), 'incrBy').mockRejectedValue(new Error('panne'));
    expect((await create(ana, [bob])).status).toBe(503);
    spy.mockRestore();
  });

  it(`${GROUPS_MAX_PER_USER} groupes par personne`, async () => {
    await pool.query(
      `WITH g AS (INSERT INTO groups (id) SELECT gen_random_uuid() FROM generate_series(1, $2) RETURNING id)
       INSERT INTO group_members (group_id, user_id) SELECT id, $1 FROM g`, [bob.id, GROUPS_MAX_PER_USER]);
    await meet(bob, cleo);
    expect((await create(bob, [cleo])).status).toBe(403);
    expect((await create(ana, [bob])).status).toBe(403);
  });

  it('messages : le même total de 20 Mo par jour, enveloppes comprises', async () => {
    const g = await trio();
    await getRedis().incrBy(`messages:bytes:${ana.id}`, 20 * 1024 * 1024);
    expect((await say(ana, g)).status).toBe(429);
    expect((await say(bob, g)).status).toBe(201);
  });
});

it('tout passe par une session ouverte', async () => {
  const g = await trio();
  for (const [method, path] of [['get', '/api/groups'], ['post', '/api/groups'], ['get', `/api/groups/${g}/messages`]]) {
    expect((await request(app)[method](path)).status).toBe(401);
  }
});
