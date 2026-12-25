// routes/media.js — photos et messages vocaux, déjà chiffrés par l'app (services/media.js)
const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/auth');
const { canReach, otherParticipant } = require('../services/delivery');
const { consume } = require('../services/quota');
const { isUuid, uuidParam } = require('../services/validate');
const { isMember, NOT_MEMBER } = require('../services/groups');
const media = require('../services/media');
const logger = require('../services/logger');

router.use(authenticate);
router.param('mediaId', uuidParam);

const failed = (res, what, err) => {
  logger.error(`media: ${what} failed`, { error: err.message });
  res.status(500).json({ error: 'Le serveur a rencontré un problème. Réessayez dans un instant.' });
};

/** Droit d'envoyer dans cette conversation ou ce groupe, vérifié avant de lire le fichier. */
async function mayUpload(req, res, next) {
  try {
    const { conversationId, groupId } = req.query;
    if (groupId !== undefined) {
      if (!isUuid(groupId) || conversationId !== undefined) return res.status(400).json({ error: 'Groupe invalide' });
      if (!(await isMember(groupId, req.userId))) return res.status(403).json({ error: NOT_MEMBER });
      req.place = { groupId };
      return next();
    }
    if (!isUuid(conversationId)) return res.status(400).json({ error: 'Conversation invalide' });
    const recipientId = await otherParticipant(conversationId, req.userId);
    if (!recipientId) return res.status(403).json({ error: 'Forbidden' });
    if (!(await canReach(req.userId, recipientId))) {
      return res.status(403).json({ error: 'Ce contact ne peut pas recevoir ce message.' });
    }
    req.place = { conversationId };
    next();
  } catch (err) {
    failed(res, 'access check', err);
  }
}

/** Peu de fichiers à la fois en mémoire. 503 : l'app réessaie d'elle-même. */
function oneAtATime(req, res, next) {
  const release = media.startUpload(req.userId);
  if (!release) return res.status(503).json({ error: 'Envoi de fichiers momentanément indisponible.' });
  res.on('close', release);
  next();
}

/** PUT /api/media/:mediaId?conversationId=… (ou groupId=…) — corps : les octets chiffrés */
router.put(
  '/:mediaId',
  mayUpload,
  oneAtATime,
  express.raw({ type: 'application/octet-stream', limit: media.MEDIA_MAX_BYTES }),
  async (req, res) => {
    try {
      const { mediaId } = req.params;
      const data = req.body;
      if (!Buffer.isBuffer(data) || data.length === 0) {
        return res.status(400).json({ error: 'Fichier vide' });
      }
      // Déjà reçu, réponse perdue en route : ni quota ni deuxième copie
      if (await media.belongsTo(mediaId, req.userId, req.place.conversationId ?? req.place.groupId)) {
        return res.status(200).json({ success: true });
      }

      // Avant le quota : l'app réessaie toute seule, sans que ses essais comptent
      if (await media.isFull(req.userId, data.length)) {
        logger.error('media : espace plein, envoi refusé');
        return res.status(507).json({ error: 'Envoi de fichiers momentanément indisponible.' });
      }

      let used;
      try {
        used = await consume(`media:bytes:${req.userId}`, data.length);
      } catch (err) {
        logger.warn('media : quota indisponible', { error: err.message });
        return res.status(503).json({ error: 'Envoi de fichiers momentanément indisponible.' });
      }
      if (used > media.MEDIA_MAX_PER_DAY) {
        // Pas 429 : l'app renverrait tout le fichier en boucle jusqu'au lendemain
        return res.status(403).json({ error: 'Vous avez envoyé beaucoup de fichiers aujourd\'hui. Réessayez demain.' });
      }

      if (!(await media.store({ id: mediaId, ownerId: req.userId, ...req.place, data }))) {
        return res.status(400).json({ error: 'Identifiant invalide' });
      }
      logger.info('Media stored', { mediaId, ...req.place });
      res.status(201).json({ success: true });
    } catch (err) {
      failed(res, 'upload', err);
    }
  }
);

router.get('/:mediaId', async (req, res) => {
  try {
    const data = await media.read(req.params.mediaId, req.userId);
    if (!data) return res.status(404).json({ error: 'Ce fichier n\'est plus disponible.' });
    res.set({ 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.send(data);
  } catch (err) {
    failed(res, 'download', err);
  }
});

router.delete('/:mediaId', async (req, res) => {
  try {
    await media.remove(req.params.mediaId, req.userId);
    res.json({ success: true });
  } catch (err) {
    failed(res, 'delete', err);
  }
});

module.exports = router;
