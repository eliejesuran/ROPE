// routes/messages.js
const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/auth');
const messagesController = require('../controllers/messagesController');
const { uuidParam } = require('../services/validate');

router.use(authenticate);
router.param('conversationId', uuidParam);
router.param('messageId', uuidParam);

router.get('/:conversationId', messagesController.getMessages);
router.get('/:conversationId/peek', messagesController.peekMessages);
router.post('/', messagesController.sendMessage);
router.delete('/:messageId', messagesController.deleteMessage);

module.exports = router;
