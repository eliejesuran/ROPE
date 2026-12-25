const { Server } = require('socket.io');
const logger = require('./logger');
const { allowedOrigins } = require('../config/env');
const { readToken, sessionState, closedAmong, OPEN } = require('./session');
const { markRead } = require('./unread');

let io;
const onlineUsers = new Map(); // userId → Set of socketIds, du plus ancien au plus récent

// L'app en ouvre une ; un réseau instable en laisse quelques-unes derrière lui
const MAX_SOCKETS_PER_USER = 5;
// L'app envoie un message:read par message reçu à l'écran
const EVENTS_MAX = 300;
const EVENTS_WINDOW_MS = 10 * 1000;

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
    transports: ['websocket'],       // le seul que l'app utilise
    maxHttpBufferSize: 16 * 1024,    // les messages passent par l'API, pas par ici
    connectTimeout: 10000,           // connecté sans s'authentifier : fermé
  });

  // JWT authentication for WebSocket
  io.use((socket, next) => {
    const token = socket.handshake.auth?.token;
    if (!token) return next(new Error('Authentication required'));

    let session;
    try {
      session = readToken(token);
    } catch {
      return next(new Error('Invalid token'));
    }

    // Compte suspendu, supprimé ou session fermée : même réponse qu'un jeton
    // invalide, pour que l'app ferme la session (authContext.tsx) ; à la
    // reconnexion, l'écran de connexion affiche le motif renvoyé par verify-otp.
    sessionState(session)
      .then((state) => {
        if (state !== OPEN) return next(new Error('Invalid token'));
        socket.userId = session.userId;
        socket.session = session;
        next();
      })
      .catch((err) => {
        logger.error('WebSocket: session check failed', { error: err.message });
        next(new Error('Server error'));
      });
  });

  io.on('connection', (socket) => {
    socket.join(`user:${socket.userId}`);
    if (!onlineUsers.has(socket.userId)) onlineUsers.set(socket.userId, new Set());
    const mine = onlineUsers.get(socket.userId);
    mine.add(socket.id);
    if (mine.size > MAX_SOCKETS_PER_USER) io.sockets.sockets.get([...mine][0])?.disconnect(true);
    logger.info('Client connected', { userId: socket.userId });

    let windowStart = Date.now();
    let events = 0;
    socket.use((_event, next) => {
      const now = Date.now();
      if (now - windowStart > EVENTS_WINDOW_MS) { windowStart = now; events = 0; }
      if (++events <= EVENTS_MAX) return next();
      if (events === EVENTS_MAX + 1) {
        logger.warn('WebSocket: too many events, disconnected', { userId: socket.userId });
        socket.disconnect(true);
      }
    });

    // Ce que le client envoie n'est jamais garanti : lire `payload` dans la
    // signature lèverait hors de tout try, et arrêterait le serveur
    socket.on('message:read', (payload) => {
      markRead(socket.userId, payload?.messageId)
        .catch((err) => logger.error('message:read error', { error: err.message }));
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

/**
 * Coupe les connexions dont la session n'est plus ouverte. Appelé dès qu'une
 * session se ferme, et chaque minute (cron.js) : une suspension est posée
 * directement dans la base.
 */
async function dropClosedSessions() {
  if (!io) return 0;
  const sockets = [...io.sockets.sockets.values()].filter((s) => s.session);
  const closed = new Set(await closedAmong(sockets.map((s) => s.session)));
  const gone = sockets.filter((s) => closed.has(s.session));
  for (const s of gone) s.disconnect(true);
  return gone.length;
}

function getIO() {
  if (!io) throw new Error('WebSocket not initialised');
  return io;
}

module.exports = { initWebSocket, getIO, isOnline, dropClosedSessions };
