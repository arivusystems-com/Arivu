'use strict';

const NBA_QUEUE_NAME = 'astra:nba';
const NBA_DEBOUNCE_MS = Number(process.env.ASTRA_NBA_DEBOUNCE_MS || 30000);
const NBA_WORKER_CONCURRENCY = Number(process.env.ASTRA_NBA_WORKER_CONCURRENCY || 2);
const NBA_RETRY_PROFILE = Object.freeze({
  attempts: 2,
  backoff: { type: 'exponential', delay: 5000 },
  removeOnComplete: true,
  removeOnFail: 200,
});
const NBA_MODULES = new Set(['people', 'organizations', 'deals', 'quotes', 'tasks', 'events', 'cases']);

let nbaQueue = null;
/** Inline-mode debounce timers (no Redis). */
const inlineTimers = new Map();
const inlineRunning = new Set();

function getLegacyRedisUrl() {
  const host = process.env.REDIS_HOST || 'localhost';
  const port = process.env.REDIS_PORT || 6379;
  const pass = process.env.REDIS_PASSWORD;
  if (pass) {
    return `redis://:${encodeURIComponent(pass)}@${host}:${port}`;
  }
  return `redis://${host}:${port}`;
}

function isRedisConfigured() {
  return Boolean(
    String(process.env.REDIS_URL || '').trim() || String(process.env.REDIS_HOST || '').trim()
  );
}

function initQueue() {
  if (nbaQueue !== null) return nbaQueue;
  if (!isRedisConfigured()) {
    nbaQueue = false;
    return false;
  }

  try {
    const Bull = require('bull');
    const redisUrl = process.env.REDIS_URL || getLegacyRedisUrl();
    const redis = { maxRetriesPerRequest: null, enableReadyCheck: false };
    if (redisUrl.startsWith('rediss://')) redis.tls = { rejectUnauthorized: true };
    nbaQueue = new Bull(NBA_QUEUE_NAME, redisUrl, { defaultJobOptions: { ...NBA_RETRY_PROFILE }, redis });
    nbaQueue.on('error', (err) => console.error('[nbaQueue] Redis error:', err.message));
    return nbaQueue;
  } catch (error) {
    console.error('[nbaQueue] Failed to init:', error.message);
    nbaQueue = false;
    return false;
  }
}

function runCompute(payload) {
  const { computeRecordNba } = require('./nbaService');
  return computeRecordNba(payload).catch((error) => {
    console.error('[nbaQueue] Compute failed:', error.message);
  });
}

function runInline(jobId, payload, delayMs) {
  if (inlineRunning.has(jobId)) return;
  clearTimeout(inlineTimers.get(jobId));
  const timer = setTimeout(async () => {
    inlineTimers.delete(jobId);
    if (inlineRunning.has(jobId)) return;
    inlineRunning.add(jobId);
    try {
      await runCompute(payload);
    } finally {
      inlineRunning.delete(jobId);
    }
  }, delayMs);
  if (typeof timer.unref === 'function') timer.unref();
  inlineTimers.set(jobId, timer);
}

/**
 * Debounced, de-duplicated refresh for one record. Safe to call from the Astra
 * open path: never throws, never blocks.
 */
function enqueueRecordNba({ organizationId, moduleKey, recordId, delayMs = NBA_DEBOUNCE_MS }) {
  const mk = String(moduleKey || '').trim().toLowerCase();
  const rid = String(recordId || '').trim();
  if (!organizationId || !rid || !NBA_MODULES.has(mk)) return { mode: 'skipped' };

  const payload = { organizationId: String(organizationId), moduleKey: mk, recordId: rid };
  const jobId = `nba-${payload.organizationId}-${mk}-${rid}`;
  const queue = initQueue();
  if (!queue) {
    runInline(jobId, payload, delayMs);
    return { mode: 'inline' };
  }

  // Delayed job with fixed jobId = debounce: repeats within the window collapse into one.
  queue.getJob(jobId)
    .then(async (existing) => {
      if (existing) {
        const state = await existing.getState().catch(() => null);
        if (state === 'delayed' || state === 'waiting') return null;
        if (state === 'completed' || state === 'failed') await existing.remove().catch(() => {});
      }
      return queue.add(payload, { jobId, delay: Math.max(0, delayMs), ...NBA_RETRY_PROFILE });
    })
    .catch((error) => {
      console.error('[nbaQueue] Enqueue failed, falling back to inline:', error.message);
      runInline(jobId, payload, delayMs);
    });
  return { mode: 'queued' };
}

function startWorker() {
  const queue = initQueue();
  if (!queue) {
    console.log('[nbaQueue] Redis unavailable — NBA refresh runs inline in API process');
    return false;
  }
  queue.process(NBA_WORKER_CONCURRENCY, async (job) => {
    const { organizationId, moduleKey, recordId } = job.data || {};
    if (!organizationId || !moduleKey || !recordId) throw new Error('organizationId, moduleKey, recordId are required');
    const lagMs = Date.now() - (job.timestamp + (job.opts?.delay || 0));
    if (lagMs > 60000) console.warn('[nbaQueue] lag', JSON.stringify({ jobId: job.id, lagMs }));
    const { computeRecordNba } = require('./nbaService');
    const { withWebhookTenantContext } = require('../../../utils/crmWebhookUtils');
    await withWebhookTenantContext(organizationId, () => computeRecordNba({ organizationId, moduleKey, recordId }));
  });
  console.log(`[nbaQueue] Worker started (${NBA_QUEUE_NAME}, concurrency=${NBA_WORKER_CONCURRENCY})`);
  return true;
}

async function closeQueue() {
  for (const timer of inlineTimers.values()) clearTimeout(timer);
  inlineTimers.clear();
  if (nbaQueue && nbaQueue !== false) {
    await nbaQueue.close();
    nbaQueue = null;
  }
}

module.exports = {
  NBA_QUEUE_NAME,
  NBA_MODULES,
  enqueueRecordNba,
  startWorker,
  closeQueue,
};
