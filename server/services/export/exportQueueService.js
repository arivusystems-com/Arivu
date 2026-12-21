const EXPORT_QUEUE_NAME = 'exports:csv:process';
const EXPORT_WORKER_CONCURRENCY = parseInt(process.env.EXPORT_WORKER_CONCURRENCY || '2', 10);
const JOB_OPTIONS = Object.freeze({ attempts: 1, removeOnComplete: 200, removeOnFail: 500 });

let exportQueue = null;

function getRedisUrl() {
  if (process.env.REDIS_URL) return process.env.REDIS_URL;
  const host = process.env.REDIS_HOST || 'localhost';
  const port = process.env.REDIS_PORT || 6379;
  const pass = process.env.REDIS_PASSWORD;
  return pass ? `redis://:${encodeURIComponent(pass)}@${host}:${port}` : `redis://${host}:${port}`;
}

function initQueue() {
  if (exportQueue !== null) return exportQueue;
  if (!String(process.env.REDIS_URL || '').trim() && !String(process.env.REDIS_HOST || '').trim()) {
    exportQueue = false;
    return false;
  }
  try {
    const Bull = require('bull');
    const redisUrl = getRedisUrl();
    const redis = { maxRetriesPerRequest: null, enableReadyCheck: false };
    if (redisUrl.startsWith('rediss://')) redis.tls = { rejectUnauthorized: true };
    exportQueue = new Bull(EXPORT_QUEUE_NAME, redisUrl, { redis, defaultJobOptions: JOB_OPTIONS });
    exportQueue.on('error', (err) => console.error('[exportQueue] Redis error:', err.message));
    return exportQueue;
  } catch (error) {
    console.error('[exportQueue] Failed to init:', error.message);
    exportQueue = false;
    return false;
  }
}

function runInline(type, exportJobId, organizationId, delayMs = 0) {
  const run = () => {
    const service = require('./exportJobService');
    const fn = type === 'expire' ? service.expireExportJob : service.runExportJob;
    fn(exportJobId, organizationId).catch((error) => {
      console.error(`[exportQueue] Inline ${type} failed:`, exportJobId, error.message);
    });
  };
  if (delayMs > 0) {
    setTimeout(run, delayMs).unref();
  } else {
    setImmediate(run);
  }
}

async function addJob(type, exportJobId, organizationId, delayMs = 0) {
  const queue = initQueue();
  const id = String(exportJobId);
  const org = String(organizationId);
  if (!queue) {
    runInline(type, id, org, delayMs);
    return;
  }
  try {
    await queue.add(
      { type, exportJobId: id, organizationId: org },
      { ...JOB_OPTIONS, jobId: `export-${type}-${id}`, delay: delayMs }
    );
  } catch (error) {
    console.error('[exportQueue] Enqueue failed, running inline:', error.message);
    runInline(type, id, org, delayMs);
  }
}

function enqueueExportJob(exportJobId, organizationId) {
  return addJob('run', exportJobId, organizationId);
}

function scheduleExportExpiry(exportJobId, organizationId, delayMs) {
  return addJob('expire', exportJobId, organizationId, delayMs);
}

function startWorker() {
  const queue = initQueue();
  if (!queue) {
    console.log('[exportQueue] Redis unavailable — exports run inline in API process');
    return false;
  }
  queue.process(EXPORT_WORKER_CONCURRENCY, async (job) => {
    const { type, exportJobId, organizationId } = job.data || {};
    if (!exportJobId || !organizationId) throw new Error('exportJobId/organizationId missing from job payload');
    const service = require('./exportJobService');
    if (type === 'expire') {
      await service.expireExportJob(exportJobId, organizationId);
    } else {
      await service.runExportJob(exportJobId, organizationId);
    }
  });
  console.log(`[exportQueue] Worker started (${EXPORT_QUEUE_NAME}, concurrency=${EXPORT_WORKER_CONCURRENCY})`);
  return true;
}

async function closeQueue() {
  if (exportQueue) {
    await exportQueue.close();
    exportQueue = null;
  }
}

module.exports = {
  EXPORT_QUEUE_NAME,
  enqueueExportJob,
  scheduleExportExpiry,
  startWorker,
  closeQueue,
};
