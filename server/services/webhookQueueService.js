'use strict';

const { createLogger } = require('./automationLogger');

const log = createLogger('webhookQueue');
const QUEUE_NAME = 'crm:webhook:deliver';

let queue = null;

function isRedisConfigured() {
  return Boolean(String(process.env.REDIS_URL || '').trim() || String(process.env.REDIS_HOST || '').trim());
}

function getRedisUrl() {
  if (process.env.REDIS_URL) return process.env.REDIS_URL;
  const host = process.env.REDIS_HOST || 'localhost';
  const port = process.env.REDIS_PORT || 6379;
  const pass = process.env.REDIS_PASSWORD;
  if (pass) return `redis://:${encodeURIComponent(pass)}@${host}:${port}`;
  return `redis://${host}:${port}`;
}

function initQueue() {
  if (queue !== null) return queue;
  if (!isRedisConfigured()) {
    queue = false;
    return false;
  }
  try {
    const Bull = require('bull');
    queue = new Bull(QUEUE_NAME, getRedisUrl());
    return queue;
  } catch (err) {
    log.error('queue_init_failed', { error: err.message });
    queue = false;
    return false;
  }
}

async function enqueueDelivery(job) {
  const q = initQueue();
  if (!q) {
    const { deliverOutgoingWebhook } = require('./outgoingWebhookDispatcher');
    return deliverOutgoingWebhook(job);
  }
  await q.add(job, {
    attempts: 3,
    backoff: { type: 'exponential', delay: 60000 },
    removeOnComplete: 100,
    removeOnFail: 200
  });
  return { queued: true };
}

function startWorker() {
  const q = initQueue();
  if (!q) {
    log.info('queue_worker_skipped', { reason: 'redis_unavailable' });
    return;
  }
  q.process(async (job) => {
    const { deliverOutgoingWebhook } = require('./outgoingWebhookDispatcher');
    const result = await deliverOutgoingWebhook(job.data || {});
    if (!result?.ok) {
      throw new Error(result?.error || 'Outgoing webhook failed');
    }
    return result;
  });
}

module.exports = {
  QUEUE_NAME,
  enqueueDelivery,
  startWorker
};
