'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const { handleIncomingWebhook } = require('../controllers/crmWebhookController');
const {
  createRateLimitStore,
  shouldPassOnRateLimitStoreError
} = require('../middleware/rateLimitRedisStore');

const router = express.Router();
const WINDOW_MS = 60 * 1000;

const limiter = rateLimit({
  windowMs: WINDOW_MS,
  max: parseInt(process.env.INCOMING_WEBHOOK_RATE_LIMIT_MAX || '120', 10),
  standardHeaders: true,
  legacyHeaders: false,
  store: createRateLimitStore({
    prefix: 'arivu:incoming-webhook:',
    windowMs: WINDOW_MS
  }),
  passOnStoreError: shouldPassOnRateLimitStoreError(process.env.RATE_LIMIT_REDIS_FAILURE_MODE),
  keyGenerator: (req) => `incoming-webhook:${req.params.webhookKey || req.ip}`,
  message: { success: false, message: 'Too many webhook requests' },
  skip: () => process.env.NODE_ENV !== 'production' && process.env.SECURITY_DISABLED === 'true'
});

const captureRawBody = express.json({
  limit: '256kb',
  verify: (req, res, buf) => {
    req.rawBody = buf;
  }
});

router.post('/:webhookKey', limiter, captureRawBody, handleIncomingWebhook);

module.exports = router;
