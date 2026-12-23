const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const logger = require('./logger');
const { allowedOrigins } = require('../config/env');
const { isSuspended } = require('./suspension');

let io;
const onlineUsers = new Map(); // userId → Set of socketIds

function isOnline(userId) {
  const sockets = onlineUsers.get(userId);
  return sockets ? sockets.size > 0 : false;
}

function initWebSocket(server) {
  io = new Server(server, {
    // Même liste que l'API REST (ALLOWED_ORIGINS). L'app mobile n'envoie pas
    // d'Origin : seuls les navigateurs sont concernés.
    cors: { origin: allowedOrigins(), methods: ['GET', 'POST'] },
    // Un téléphone qui perd le réseau sans fermer sa connexion passe pour « en
    // ligne » pendant pingInterval + pingTimeout, et ne reçoit alors AUCUNE
    // notification push (messagesController). 45 s au pire, au lieu de 85.
    pingTimeout: 20000,
    pingInterval: 25000,
  });

  // JWT authentication for WebSocket
  io.use((socket, next) => {
    const token = socket.handshake.auth?.token;
    if (!token) return next(new Error('Authentication required'));

    let decoded;
    try {
      decoded = jwt.verify(token, process.env.JWT_SECRET);
    } catch {
      return next(new Error('Invalid token'));
    }

    // Compte suspendu : même réponse qu'un jeton invalide, pour que l'app
    // ferme la session (authContext.tsx) ; à la reconnexion, l'écran de
    // connexion affiche le motif renvoyé par verify-otp.
    isSuspended(decoded.sub)
      .then((suspended) => {
        if (suspended) return next(new Error('Invalid token'));
        socket.userId = decoded.sub;
        next();
      })
      .catch((err) => {
        logger.error('WebSocket: suspension check failed', { error: err.message });
        next(new Error('Server error'));
      });
  });

  io.on('connection', (socket) => {
    socket.join(`user:${socket.userId}`);
    if (!onlineUsers.has(socket.userId)) onlineUsers.set(socket.userId, new Set());
    onlineUsers.get(socket.userId).add(socket.id);
    logger.info('Client connected', { userId: socket.userId });

    socket.on('message:read', async ({ messageId, conversationId }) => {
      // Notify sender that message was read
      const { pool } = require('../models/db');
      try {
        await pool.query(
          'UPDATE messages SET read_at = NOW() WHERE id = $1',
          [messageId]
        );
        // Could emit read receipt to sender here
      } catch (err) {
        logger.error('message:read error', { error: err.message });
      }
    });

    socket.on('disconnect', () => {
      const sockets = onlineUsers.get(socket.userId);
      if (sockets) {
        sockets.delete(socket.id);
        if (sockets.size === 0) onlineUsers.delete(socket.userId);
      }
      logger.info('Client disconnected', { userId: socket.userId });
    });
  });

  return io;
}

function getIO() {
  if (!io) throw new Error('WebSocket not initialised');
  return io;
}

module.exports = { initWebSocket, getIO, isOnline };
