const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const logger = require('./logger');
const { allowedOrigins } = require('../config/env');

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
    pingTimeout: 60000,
    pingInterval: 25000,
  });

  // JWT authentication for WebSocket
  io.use((socket, next) => {
    const token = socket.handshake.auth?.token;
    if (!token) return next(new Error('Authentication required'));

    try {
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      socket.userId = decoded.sub;
      next();
    } catch {
      next(new Error('Invalid token'));
    }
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
