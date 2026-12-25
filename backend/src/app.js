const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const logger = require('./services/logger');
const { allowedOrigins, trustProxy } = require('./config/env');
const { sessionKey } = require('./services/clientKey');

const authRoutes = require('./routes/auth');
const messageRoutes = require('./routes/messages');
const contactRoutes = require('./routes/contacts');
const accountRoutes = require('./routes/account');
const keysRoutes = require('./routes/keys');
const pushRoutes = require('./routes/push');
const moderationRoutes = require('./routes/moderation');
const mediaRoutes = require('./routes/media');
const groupRoutes = require('./routes/groups');

function createApp() {
  const app = express();

  // Derrière Caddy : req.ip doit être l'IP du client, pas celle du proxy,
  // sinon tous les utilisateurs partagent les mêmes compteurs de rate-limit
  // (5 demandes d'OTP par 10 min pour toute la base). Voir config/env.js.
  const proxy = trustProxy();
  if (proxy !== undefined) app.set('trust proxy', proxy);

  app.use(helmet());
  app.use(cors({
    origin: allowedOrigins(),
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  }));

  if (process.env.NODE_ENV !== 'test') {
    // Plafond global, par session, ou par adresse sans session. 100 requêtes /
    // 15 min étaient épuisées en un peu plus d'une conversation ouverte (le
    // polling de secours ne doit pas bloquer l'app entière, envoi compris). Les
    // limites sensibles (OTP, vérification) restent dans routes/auth.js et Redis.
    app.use(rateLimit({
      windowMs: 15 * 60 * 1000,
      max: 1000,
      keyGenerator: sessionKey,
      standardHeaders: true,
      legacyHeaders: false,
      message: { error: 'Trop de demandes. Réessayez dans quelques minutes.' },
    }));
  }

  // Photos et messages vocaux : lit elle-même son corps, après l'authentification
  app.use('/api/media', mediaRoutes);

  // Un message chiffré dépasse vite 10 ko (base64, accents, emoji)
  app.use('/api/messages', express.json({ limit: '64kb' }));
  // Le même, avec une enveloppe par membre
  app.use('/api/groups', express.json({ limit: '128kb' }));
  app.use(express.json({ limit: '10kb' }));

  app.get('/health', (req, res) => {
    res.json({ status: 'ok', version: '0.1.0', region: 'EU' });
  });

  app.use('/api/auth', authRoutes);
  app.use('/api/messages', messageRoutes);
  app.use('/api/contacts', contactRoutes);
  app.use('/api/account', accountRoutes);
  app.use('/api/keys', keysRoutes);
  app.use('/api/push', pushRoutes);
  app.use('/api/moderation', moderationRoutes);
  app.use('/api/groups', groupRoutes);

  app.use((req, res) => res.status(404).json({ error: 'Not found' }));

  app.use((err, req, res, next) => {
    // Requête illisible ou trop grosse (body-parser) : c'est un refus, pas une
    // panne. L'app retente une erreur 500, jamais une 4xx
    if (err.status >= 400 && err.status < 500) {
      return res.status(err.status).json({
        error: err.status === 413 ? 'Message trop long' : 'Requête invalide',
      });
    }
    logger.error('Unhandled error', { error: err.message, stack: err.stack });
    res.status(500).json({ error: 'Le serveur a rencontré un problème. Réessayez dans un instant.' });
  });

  return app;
}

module.exports = { createApp };
