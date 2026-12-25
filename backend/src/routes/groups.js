// routes/groups.js — groupes : membres, réglages, messages (services/groups.js)
const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/auth');
const { isOnline } = require('../services/websocket');
const { announceChange, announceMessage } = require('../services/groupEvents');
const { notify } = require('../services/notify');
const { consume } = require('../services/quota');
const { takeBundle } = require('../services/keyBundles');
const { isUuid, isText, uuidParam, UserError } = require('../services/validate');
const { BYTES_MAX_PER_DAY, ROW_BYTES, isTtl } = require('../services/messageLimits');
const groups = require('../services/groups');
const logger = require('../services/logger');

const CREATED_MAX_PER_DAY = 20;     // par compte
const INVITED_MAX_PER_DAY = 200;    // par compte, tous groupes confondus
const ENVELOPE_MAX = 2048;
const READ_MAX = 100;               // messages marqués lus en une fois

router.use(authenticate);
router.param('groupId', uuidParam);
router.param('userId', uuidParam);

/** Erreur écrite pour l'utilisateur : telle quelle. Toute autre : journal, et texte générique. */
const route = (label, handler) => async (req, res) => {
  try {
    await handler(req, res);
  } catch (err) {
    if (err instanceof UserError) return res.status(err.status).json({ error: err.message });
    logger.error(`groups: ${label} failed`, { error: err.message });
    res.status(500).json({ error: 'Le serveur a rencontré un problème. Réessayez dans un instant.' });
  }
};

/** Identifiants d'autres personnes, sans doublon ni soi-même. */
function people(req, value, max) {
  if (!Array.isArray(value) || value.length === 0 || value.length > max || !value.every(isUuid)) {
    throw new UserError(`Choisissez de 1 à ${max} personnes.`);
  }
  return [...new Set(value.map((id) => id.toLowerCase()))].filter((id) => id !== req.userId);
}

/** Redis en panne : on n'ajoute personne, plutôt que sans limite. */
async function limit(key, n, max, message) {
  let used;
  try {
    used = await consume(key, n);
  } catch (err) {
    logger.warn('groups : quota indisponible', { error: err.message });
    throw new UserError('Groupes momentanément indisponibles.', 503);
  }
  if (used > max) throw new UserError(message, 429);
}

// ── Groupes ─────────────────────────────────────────────────────────────────

router.get('/', route('list', async (req, res) => {
  await groups.markReady(req.userId);
  res.json({ groups: await groups.listGroups(req.userId) });
}));

/** Body : { id, memberIds }. L'identifiant vient de l'app : un renvoi ne crée pas deux groupes. */
router.post('/', route('create', async (req, res) => {
  const { id, memberIds } = req.body || {};
  if (!isUuid(id)) throw new UserError('Identifiant invalide');
  const invited = people(req, memberIds, groups.GROUP_MAX_MEMBERS - 1);
  if (!(await groups.isMember(id, req.userId))) {
    await limit(`groups:create:${req.userId}`, 1, CREATED_MAX_PER_DAY, 'Trop de groupes créés aujourd\'hui. Réessayez demain.');
    await limit(`groups:invite:${req.userId}`, invited.length, INVITED_MAX_PER_DAY, 'Trop de personnes ajoutées aujourd\'hui. Réessayez demain.');
  }
  const { created } = await groups.createGroup(req.userId, id, invited);
  if (created) {
    logger.info('Group created', { groupId: id });
    announceChange([id]);
  }
  res.status(created ? 201 : 200).json({ group: await groups.getGroup(req.userId, id) });
}));

router.get('/:groupId', route('read', async (req, res) => {
  res.json({ group: await groups.getGroup(req.userId, req.params.groupId) });
}));

/** Réglage personnel : en silencieux, ni notification ni pastille. */
router.put('/:groupId/muted', route('mute', async (req, res) => {
  const { muted } = req.body || {};
  if (typeof muted !== 'boolean') throw new UserError('Réglage invalide');
  await groups.setMuted(req.userId, req.params.groupId, muted);
  res.json({ success: true });
}));

// ── Membres ─────────────────────────────────────────────────────────────────

router.post('/:groupId/members', route('add', async (req, res) => {
  const { groupId } = req.params;
  const invited = people(req, req.body?.memberIds, groups.GROUP_MAX_MEMBERS - 1);
  await limit(`groups:invite:${req.userId}`, invited.length, INVITED_MAX_PER_DAY, 'Trop de personnes ajoutées aujourd\'hui. Réessayez demain.');
  const added = await groups.addMembers(req.userId, groupId, invited);
  if (added.length) announceChange([groupId]);
  res.json({ group: await groups.getGroup(req.userId, groupId) });
}));

/** Soi-même : quitter le groupe. Quelqu'un d'autre : administrateurs seulement. */
router.delete('/:groupId/members/:userId', route('remove', async (req, res) => {
  const { groupId, userId } = req.params;
  await groups.removeMember(req.userId, groupId, userId.toLowerCase());
  announceChange([groupId], [userId.toLowerCase()]);
  res.json({ success: true });
}));

router.put('/:groupId/members/:userId/admin', route('admin', async (req, res) => {
  const { groupId, userId } = req.params;
  const { admin } = req.body || {};
  if (typeof admin !== 'boolean') throw new UserError('Réglage invalide');
  await groups.setAdmin(req.userId, groupId, userId, admin);
  announceChange([groupId]);
  res.json({ group: await groups.getGroup(req.userId, groupId) });
}));

/** Clés publiques des membres à qui l'app n'a encore rien envoyé. */
router.post('/:groupId/bundles', route('bundles', async (req, res) => {
  const { groupId } = req.params;
  const wanted = people(req, req.body?.userIds, groups.GROUP_MAX_MEMBERS);
  const { members } = await groups.getGroup(req.userId, groupId);
  const present = new Set(members.map((m) => m.id));
  const bundles = [];
  for (const id of wanted.filter((w) => present.has(w))) {
    const bundle = await takeBundle(req.userId, id, { forGroup: true });
    if (bundle) bundles.push(bundle);
  }
  res.json({ bundles });
}));

// ── Messages ────────────────────────────────────────────────────────────────

function readMessage(body) {
  const { id, version, ciphertext, iv, envelopes, expiresIn = null, mediaId = null, silent = false } = body || {};
  const wellFormed = isUuid(id) && Number.isInteger(version) && isText(ciphertext) && isText(iv) && typeof silent === 'boolean'
    && (mediaId === null || isUuid(mediaId)) && (expiresIn === null || isTtl(expiresIn))
    && Array.isArray(envelopes) && envelopes.length <= groups.GROUP_MAX_MEMBERS
    && envelopes.every((e) => isUuid(e?.to) && isText(e.ik) && isText(e.data) && e.data.length <= ENVELOPE_MAX);
  if (!wellFormed) throw new UserError('Message mal formé');
  return { id, version, ciphertext, iv, envelopes, expiresIn, mediaId, silent };
}

router.post('/:groupId/messages', route('send', async (req, res) => {
  const { groupId } = req.params;
  const senderId = req.userId;
  const input = readMessage(req.body);

  // Le disque est partagé par tous. Redis en panne : on laisse passer
  const size = input.envelopes.reduce((sum, e) => sum + e.data.length + 100, ROW_BYTES + input.ciphertext.length);
  const used = await consume(`messages:bytes:${senderId}`, size).catch((err) => {
    logger.warn('groups : quota indisponible', { error: err.message });
    return 0;
  });
  if (used > BYTES_MAX_PER_DAY) throw new UserError('Trop de messages envoyés aujourd\'hui. Réessayez demain.', 429);

  const { message, recipients, repeated } = await groups.storeMessage(senderId, groupId, input);
  for (const r of recipients) {
    announceMessage(r.id, groupId);
    // Enregistré : une notification qui échoue ne fait pas échouer l'envoi
    if (!input.silent && !r.muted && !isOnline(r.id)) {
      notify(r.id, groupId, 'Vous avez reçu un message chiffré dans un groupe.')
        .catch((err) => logger.error('Push notification failed', { error: err.message }));
    }
  }
  if (!repeated) logger.info('Group message stored', { messageId: message.id, groupId });
  res.status(repeated ? 200 : 201)
    .json({ id: message.id, sentAt: message.sent_at, expiresAt: message.expires_at });
}));

/** Ce qui attend d'être rangé sur ce téléphone. `after` : dernier message déjà vu dans cette passe. */
router.get('/:groupId/messages', route('pending', async (req, res) => {
  const { groupId } = req.params;
  const { after } = req.query;
  if (after !== undefined && !isUuid(after)) throw new UserError('Identifiant invalide');
  if (!(await groups.isMember(groupId, req.userId))) throw new UserError(groups.NOT_MEMBER, 403);
  res.json({ messages: await groups.pendingMessages(req.userId, groupId, after) });
}));

/** Body : { ids }. Rangés et lus : le serveur efface ce qui leur était destiné. */
router.post('/:groupId/messages/read', route('mark read', async (req, res) => {
  const { ids } = req.body || {};
  if (!Array.isArray(ids) || ids.length > READ_MAX || !ids.every(isUuid)) throw new UserError('Identifiants invalides');
  if (ids.length) await groups.markRead(req.userId, req.params.groupId, ids);
  res.json({ success: true });
}));

module.exports = router;
