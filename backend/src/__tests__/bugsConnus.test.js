/**
 * BUGS CONNUS — comportements attendus qui NE PASSENT PAS aujourd'hui.
 *
 * Chaque cas est écrit tel qu'il devrait passer une fois le défaut corrigé, et
 * marqué `test.failing` : Jest le considère vert TANT QUE le bug est là, et le
 * fait virer au rouge dès qu'il est corrigé — signal pour remplacer
 * `test.failing` par `test` et faire entrer le cas dans la suite normale.
 *
 * Audit du 26/08/2026. CRIT-1, HAUT-1 à HAUT-4 : corrigés, leurs tests sont
 * passés dans les suites normales (auth.test.js et src/__tests__ côté mobile).
 */
const request = require('supertest');
const { createApp } = require('../app');
const { pool } = require('../models/db');
const { initRedis } = require('../services/redis');
const { createUserAndLogin, TEST_PUBLIC_KEY } = require('./helpers/auth');

let app;
const uniquePhone = () => `+3247${Math.floor(Math.random() * 9000000 + 1000000)}`;

beforeAll(async () => {
  app = createApp();
  try { await initRedis(); } catch { /* le rate-limit échoue en mode ouvert */ }
});

afterAll(async () => { await pool.end(); });

// ────────────────────────────────────────────────────────────────────────────
describe('🟠 entrées malformées : 500 au lieu de 400', () => {
  /**
   * Aucune validation de format avant la requête SQL : PostgreSQL lève
   * (uuid invalide, NaN dans LIMIT, timestamp illisible, entier attendu) et
   * l'erreur ressort en 500. Un 500 est un défaut serveur ; ici l'entrée est
   * fautive, la réponse doit être 400. Effets de bord : bruit dans les
   * alertes, et un client ne peut pas distinguer « ma requête est mauvaise »
   * de « le serveur est cassé ».
   */
  let token, convId, autreToken;

  beforeAll(async () => {
    const a = await createUserAndLogin(app, uniquePhone());
    const phoneB = uniquePhone();
    const b = await createUserAndLogin(app, phoneB);
    token = a.token;
    autreToken = b.token;
    const res = await request(app)
      .post('/api/contacts/find')
      .set('Authorization', `Bearer ${token}`)
      .send({ phone: phoneB });
    convId = res.body.conversationId;
  });

  test.failing('GET /api/messages/:id?limit=abc → 400', async () => {
    const res = await request(app)
      .get(`/api/messages/${convId}?limit=abc`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(400);
  });

  test.failing('GET /api/messages/:id?before=pas-une-date → 400', async () => {
    const res = await request(app)
      .get(`/api/messages/${convId}?before=pas-une-date`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(400);
  });

  test.failing('GET /api/messages/:id avec un id non-UUID → 400', async () => {
    const res = await request(app)
      .get('/api/messages/pas-un-uuid')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(400);
  });

  test.failing('DELETE /api/messages/:id avec un id non-UUID → 400', async () => {
    const res = await request(app)
      .delete('/api/messages/pas-un-uuid')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(400);
  });

  test.failing('GET /api/keys/bundle/:userId non-UUID → 400', async () => {
    const res = await request(app)
      .get('/api/keys/bundle/pas-un-uuid')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(400);
  });

  test.failing('GET /api/keys/identity/:userId non-UUID → 400', async () => {
    const res = await request(app)
      .get('/api/keys/identity/pas-un-uuid')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(400);
  });

  test.failing('PUT /api/keys/bundle avec spkId non entier → 400', async () => {
    const res = await request(app)
      .put('/api/keys/bundle')
      .set('Authorization', `Bearer ${token}`)
      .send({ ikPub: 'ik', ikSigningPub: 'iks', spkPub: 'spk', spkSig: 'sig', spkId: 'abc' });
    expect(res.status).toBe(400);
  });

  test.failing('PUT /api/keys/bundle avec une OPK sans champ pub → 400', async () => {
    const res = await request(app)
      .put('/api/keys/bundle')
      .set('Authorization', `Bearer ${token}`)
      .send({
        ikPub: 'ik', ikSigningPub: 'iks', spkPub: 'spk', spkSig: 'sig', spkId: 1,
        oneTimePreKeys: [{ id: 9 }],
      });
    expect(res.status).toBe(400);
  });

  test.failing('POST /api/messages avec un expiresIn démesuré → 400', async () => {
    const res = await request(app)
      .post('/api/messages')
      .set('Authorization', `Bearer ${token}`)
      .send({ conversationId: convId, ciphertext: 'AAAA', iv: 'BBBB', expiresIn: 1e12 });
    expect(res.status).toBe(400);
  });

  // Ce cas passe déjà — il borne le comportement correct des deux voisins.
  test('POST /api/messages avec un expiresIn négatif → 400', async () => {
    const res = await request(app)
      .post('/api/messages')
      .set('Authorization', `Bearer ${token}`)
      .send({ conversationId: convId, ciphertext: 'AAAA', iv: 'BBBB', expiresIn: -1 });
    expect(res.status).toBe(400);
  });
});

// ────────────────────────────────────────────────────────────────────────────
describe('🟠 suppression de compte : données résiduelles (RGPD art. 17)', () => {
  /**
   * DELETE /api/account efface le contenu des messages et anonymise la ligne
   * `users`, mais ne touche pas à device_tokens, device_keys ni
   * one_time_prekeys. Les CASCADE ne jouent pas : c'est une suppression
   * logique, pas un DELETE de la ligne users.
   *
   * Le jeton de push est le plus gênant : identifiant rattaché à un appareil
   * physique, conservé après l'exercice du droit à l'effacement — et l'appareil
   * continue de recevoir les notifications adressées au compte supprimé.
   */
  let userId, token;

  beforeAll(async () => {
    const u = await createUserAndLogin(app, uniquePhone());
    userId = u.user.id;
    token = u.token;

    await request(app).put('/api/keys/bundle').set('Authorization', `Bearer ${token}`)
      .send({
        ikPub: 'ik', ikSigningPub: 'iks', spkPub: 'spk', spkSig: 'sig', spkId: 1,
        oneTimePreKeys: [{ id: 1, pub: 'p1' }],
      });
    await request(app).post('/api/push/register').set('Authorization', `Bearer ${token}`)
      .send({ token: `ExponentPushToken[${userId.slice(0, 22)}]`, platform: 'ios' });

    await request(app).delete('/api/account').set('Authorization', `Bearer ${token}`);
  });

  const compte = async (table) =>
    parseInt((await pool.query(`SELECT COUNT(*) FROM ${table} WHERE user_id = $1`, [userId])).rows[0].count);

  test.failing('le jeton de push est supprimé', async () => {
    expect(await compte('device_tokens')).toBe(0);
  });

  test.failing('les clés d\'appareil sont supprimées', async () => {
    expect(await compte('device_keys')).toBe(0);
  });

  test.failing('les prékeys à usage unique sont supprimées', async () => {
    expect(await compte('one_time_prekeys')).toBe(0);
  });

  // Ce qui fonctionne déjà — à ne pas casser en corrigeant ce qui précède.
  test('le numéro est anonymisé et le compte marqué supprimé', async () => {
    const { rows } = await pool.query(
      'SELECT phone_hash, phone_last4, deleted_at FROM users WHERE id = $1', [userId]);
    expect(rows[0].phone_hash).toBe(`DELETED_${userId}`);
    expect(rows[0].phone_last4).toBe('****');
    expect(rows[0].deleted_at).not.toBeNull();
  });
});

// ────────────────────────────────────────────────────────────────────────────
describe('🟡 les OPKs d\'un inconnu sont épuisables à distance', () => {
  /**
   * GET /api/keys/bundle/:userId consomme une prékey à chaque appel, sans
   * vérifier que l'appelant a une conversation avec la cible ni limiter la
   * cadence. N'importe quel compte authentifié peut vider le stock de
   * n'importe qui : les X3DH suivants se font alors sans OPK, ce qui affaiblit
   * la forward secrecy de l'établissement de session.
   *
   * Correctif : limiter la consommation par (appelant, cible) et exiger une
   * conversation existante.
   */
  test.failing('un tiers sans conversation ne peut pas consommer les OPKs', async () => {
    const cible = await createUserAndLogin(app, uniquePhone());
    const tiers = await createUserAndLogin(app, uniquePhone());

    await request(app).put('/api/keys/bundle').set('Authorization', `Bearer ${cible.token}`)
      .send({
        ikPub: 'ik', ikSigningPub: 'iks', spkPub: 'spk', spkSig: 'sig', spkId: 1,
        oneTimePreKeys: [{ id: 1, pub: 'p1' }, { id: 2, pub: 'p2' }, { id: 3, pub: 'p3' }],
      });

    for (let i = 0; i < 3; i++) {
      await request(app).get(`/api/keys/bundle/${cible.user.id}`)
        .set('Authorization', `Bearer ${tiers.token}`);
    }

    const { rows } = await pool.query(
      'SELECT COUNT(*) FROM one_time_prekeys WHERE user_id = $1', [cible.user.id]);
    expect(parseInt(rows[0].count)).toBe(3);
  });
});

// ────────────────────────────────────────────────────────────────────────────
describe('🟡 rétention des codes OTP', () => {
  /**
   * Rien ne purge `otp_codes` : la table grossit indéfiniment avec des hashs
   * de numéros et des empreintes bcrypt. Un cron existe déjà pour les messages
   * expirés (services/cron.js) — il devrait couvrir les OTP consommés ou
   * périmés (politique de rétention annoncée dans CLAUDE.md : 30 jours max).
   */
  test.failing('aucun code expiré depuis plus d\'une heure ne subsiste', async () => {
    await pool.query(
      `INSERT INTO otp_codes (phone_hash, code_hash, expires_at, created_at)
       VALUES ('hash-de-test-retention', 'bcrypt-de-test', NOW() - INTERVAL '2 hours', NOW() - INTERVAL '2 hours')`,
    );
    const { rows } = await pool.query(
      "SELECT COUNT(*) FROM otp_codes WHERE expires_at < NOW() - INTERVAL '1 hour'");
    expect(parseInt(rows[0].count)).toBe(0);
  });
});
