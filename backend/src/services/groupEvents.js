// Prévient les téléphones ouverts : à eux d'aller chercher ce qui a changé.
const { getIO } = require('./websocket');
const { memberIds } = require('./groups');
const logger = require('./logger');

/** Membres, administrateurs ou clés d'un membre ont changé. `also` : ceux qui viennent d'en sortir. */
async function announceChange(groupIds, also = []) {
  try {
    const io = getIO();
    for (const groupId of groupIds) {
      for (const id of new Set([...await memberIds(groupId), ...also])) {
        io.to(`user:${id}`).emit('group:changed', { groupId });
      }
    }
  } catch (err) {
    logger.error('groups: announce failed', { error: err.message });
  }
}

/** Un message attend `userId`. Il le demande, et tout ce qu'il a manqué avec, dans l'ordre. */
function announceMessage(userId, groupId) {
  getIO().to(`user:${userId}`).emit('group:message', { groupId });
}

module.exports = { announceChange, announceMessage };
