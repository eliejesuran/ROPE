const express = require('express');
const router = express.Router();
const rateLimit = require('express-rate-limit');
const authController = require('../controllers/authController');
const { authenticate } = require('../middleware/auth');
const { clientKey } = require('../services/clientKey');

const isDev = process.env.NODE_ENV !== 'production';

// En dev : limites très souples pour les tests
// En prod : limites strictes anti-abus
const otpLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: isDev ? 100 : 5,
  keyGenerator: clientKey,
  message: { error: 'Trop de codes demandés. Réessayez dans 10 minutes.' },
  skip: () => isDev, // en dev : pas de limite du tout
});

const verifyLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: isDev ? 200 : 10,
  keyGenerator: clientKey,
  message: { error: 'Trop d\'essais. Réessayez dans 10 minutes.' },
  skip: () => isDev, // en dev : pas de limite du tout
});

router.post('/request-otp', otpLimiter, authController.requestOtp);
router.post('/verify-otp', verifyLimiter, authController.verifyOtp);
router.post('/refresh', authController.refresh);
router.post('/logout', authenticate, authController.logout);

module.exports = router;
