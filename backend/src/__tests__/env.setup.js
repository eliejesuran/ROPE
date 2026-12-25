// Runs before any module is loaded — sets env vars for the test DB
process.env.NODE_ENV = 'test';
// TEST_DB / TEST_REDIS_DB : base à part, pour ne pas vider celle du simulateur
process.env.DATABASE_URL = `postgresql://rope_user:devpassword_changeme@localhost:5432/${process.env.TEST_DB || 'rope_db'}`;
process.env.REDIS_URL = `redis://localhost:6379/${process.env.TEST_REDIS_DB || 0}`;
process.env.JWT_SECRET = 'test_jwt_secret_32chars_minimum_xxxxxxxxxxxxxxx';
process.env.JWT_EXPIRES_IN = '1h';
process.env.OTP_BYPASS_ENABLED = 'true';
process.env.OTP_BYPASS_CODE = '123456';
process.env.SERVER_PEPPER = 'test_pepper_change_for_prod_xxxxx';

// macOS laisse deux programmes écouter sur le même port, l'un sur 127.0.0.1,
// l'autre sur toutes les adresses. Une requête de test partait parfois vers un
// autre programme du Mac, et un test au hasard échouait. Par ::1, non.
if (process.platform === 'darwin') {
  const { Test } = require('supertest');
  const { serverAddress } = Test.prototype;
  Test.prototype.serverAddress = function (...args) {
    return serverAddress.apply(this, args).replace('127.0.0.1', '[::1]');
  };
}
