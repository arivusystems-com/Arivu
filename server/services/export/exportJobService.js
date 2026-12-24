const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const ExportJob = require('../../models/ExportJob');
const domainEvents = require('../../constants/domainEvents');
const { runWithOrganizationTenantContext } = require('../../utils/runWithOrganizationTenant');
const { writeModuleCsv, streamModuleCsv } = require('../csvExportService');
const { getExportModule } = require('./exportModules');
const { openExportWriter, openExportReadStream, deleteExportFile } = require('./exportStorage');

const EXPORT_SYNC_MAX_ROWS = parseInt(process.env.EXPORT_SYNC_MAX_ROWS || '5000', 10);
const EXPORT_MAX_ROWS = parseInt(process.env.EXPORT_MAX_ROWS || '1000000', 10);
const EXPORT_FILE_TTL_MS = parseInt(process.env.EXPORT_FILE_TTL_MS || String(24 * 60 * 60 * 1000), 10);
const DOWNLOAD_TOKEN_TTL = '5m';
const DOWNLOAD_TOKEN_PURPOSE = 'export-download';
const ACTIVE_STATUSES = ['queued', 'processing'];
/** Active jobs with no progress for this long were interrupted (e.g. API restart during inline run). */
const EXPORT_STALE_MS = parseInt(process.env.EXPORT_STALE_MS || String(30 * 60 * 1000), 10);

const { EJSON } = mongoose.mongo.BSON;

function serializeQuery(query) {
  return EJSON.stringify(query, { relaxed: false });
}

function reviveRegex(value) {
  if (Array.isArray(value)) return value.map(reviveRegex);
  if (!value || typeof value !== 'object') return value;
  if (value._bsontype === 'BSONRegExp') {
    return new RegExp(value.pattern, String(value.options || '').replace(/[^gimsuy]/g, ''));
  }
  if (value._bsontype) return value;
  if (value instanceof Date) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, reviveRegex(v)]));
}

function deserializeQuery(serialized) {
  return reviveRegex(EJSON.parse(serialized, { relaxed: false }));
}

function buildFileName(label) {
  return `${label}_${new Date().toISOString().split('T')[0]}_${Date.now()}.csv`;
}

function serializeJob(job) {
  return {
    jobId: String(job._id),
    module: job.module,
    status: job.status,
    total: job.stats?.total || 0,
    processed: job.stats?.processed || 0,
    fileName: job.fileName,
    fileSize: job.fileSize || 0,
    error: job.error || null,
    expiresAt: job.expiresAt || null,
    createdAt: job.createdAt,
  };
}

/**
 * Small exports stream straight to the response; large ones become a background job (202).
 * `query` must already include tenant scope and the requester's visibility filters.
 */
async function respondWithExport(req, res, { module, query, label }) {
  const def = getExportModule(module);
  const total = Math.min(await def.model.countDocuments(query), EXPORT_MAX_ROWS);
  if (total === 0) {
    res.json({ success: true, data: { total: 0 } });
    return;
  }

  if (total <= EXPORT_SYNC_MAX_ROWS) {
    await streamModuleCsv(res, {
      organizationId: req.user.organizationId,
      moduleKey: def.moduleKey,
      model: def.model,
      query,
      populate: def.populate,
      sort: def.sort,
      limit: EXPORT_MAX_ROWS,
      extraValueResolver: def.extraValueResolver,
      definitionFieldsOnly: def.definitionFieldsOnly,
      filename: buildFileName(label),
    });
    return;
  }

  const serializedQuery = serializeQuery(query);
  const ownJobs = {
    organizationId: req.user.organizationId,
    requestedBy: req.user._id,
    module,
    status: { $in: ACTIVE_STATUSES },
  };
  const staleBefore = new Date(Date.now() - EXPORT_STALE_MS);
  await ExportJob.updateMany(
    { ...ownJobs, updatedAt: { $lt: staleBefore } },
    { $set: { status: 'failed', error: 'Export was interrupted. Please try again.' } }
  );
  const existing = await ExportJob.findOne({ ...ownJobs, query: serializedQuery }).lean();
  if (existing) {
    res.status(202).json({ success: true, data: serializeJob(existing) });
    return;
  }

  const job = await ExportJob.create({
    organizationId: req.user.organizationId,
    requestedBy: req.user._id,
    module,
    query: serializedQuery,
    stats: { total, processed: 0 },
    fileName: buildFileName(label),
  });

  const { enqueueExportJob } = require('./exportQueueService');
  await enqueueExportJob(job._id, req.user.organizationId);
  res.status(202).json({ success: true, data: serializeJob(job) });
}

async function notifyRequester(job, eventType, rows) {
  const { emitNotification } = require('../notificationEngine');
  await emitNotification({
    eventType,
    organizationId: job.organizationId,
    sourceAppKey: 'PLATFORM',
    entity: {
      type: 'ExportJob',
      id: String(job._id),
      title: job.fileName,
      requestedBy: String(job.requestedBy),
      rows,
      error: job.error,
    },
  });
}

async function runExportJobInContext(jobId) {
  const job = await ExportJob.findById(jobId);
  if (!job || !ACTIVE_STATUSES.includes(job.status)) return;

  const def = getExportModule(job.module);
  job.status = 'processing';
  job.startedAt = new Date();
  job.stats.processed = 0;
  await job.save();

  let writer = null;
  try {
    writer = await openExportWriter({ organizationId: job.organizationId, jobId: job._id });
    const { rows, aborted } = await writeModuleCsv(writer.writable, {
      organizationId: job.organizationId,
      moduleKey: def.moduleKey,
      model: def.model,
      query: deserializeQuery(job.query),
      populate: def.populate,
      sort: def.sort,
      limit: EXPORT_MAX_ROWS,
      extraValueResolver: def.extraValueResolver,
      definitionFieldsOnly: def.definitionFieldsOnly,
      onProgress: (processed) => ExportJob.updateOne({ _id: job._id }, { 'stats.processed': processed }),
    });
    if (aborted) throw new Error('Export file stream closed unexpectedly');
    writer.writable.end();
    const { storageRef, fileSize } = await writer.finalize();

    job.status = 'completed';
    job.storageRef = storageRef;
    job.fileSize = fileSize;
    job.stats.processed = rows;
    job.completedAt = new Date();
    job.expiresAt = new Date(Date.now() + EXPORT_FILE_TTL_MS);
    await job.save();

    const { scheduleExportExpiry } = require('./exportQueueService');
    await scheduleExportExpiry(job._id, job.organizationId, EXPORT_FILE_TTL_MS);
    await notifyRequester(job, domainEvents.EXPORT_READY, rows);
  } catch (error) {
    console.error('[exportJob] failed', String(jobId), error);
    if (writer) {
      writer.writable.destroy();
      await deleteExportFile(writer.storageRef);
    }
    job.status = 'failed';
    job.error = String(error?.message || 'Export failed').slice(0, 500);
    job.completedAt = new Date();
    await job.save();
    await notifyRequester(job, domainEvents.EXPORT_FAILED, 0);
  }
}

function runExportJob(jobId, organizationId) {
  return runWithOrganizationTenantContext(organizationId, () => runExportJobInContext(jobId));
}

async function expireExportJob(jobId, organizationId) {
  await runWithOrganizationTenantContext(organizationId, async () => {
    const job = await ExportJob.findById(jobId);
    if (!job || job.status !== 'completed') return;
    await deleteExportFile(job.storageRef);
    job.status = 'expired';
    job.storageRef = null;
    await job.save();
  });
}

async function findRequesterJob(organizationId, userId, jobId) {
  if (!mongoose.Types.ObjectId.isValid(String(jobId))) return null;
  const job = await ExportJob.findOne({ _id: jobId, organizationId, requestedBy: userId });
  if (job && job.status === 'completed' && job.expiresAt && job.expiresAt < new Date()) {
    await deleteExportFile(job.storageRef);
    job.status = 'expired';
    job.storageRef = null;
    await job.save();
  }
  return job;
}

async function getExportJobStatus(req, res) {
  const job = await findRequesterJob(req.user.organizationId, req.user._id, req.params.id);
  if (!job) return res.status(404).json({ success: false, message: 'Export not found' });
  if (ACTIVE_STATUSES.includes(job.status) && Date.now() - new Date(job.updatedAt).getTime() > EXPORT_STALE_MS) {
    job.status = 'failed';
    job.error = 'Export was interrupted. Please try again.';
    await ExportJob.updateOne(
      { _id: job._id, status: { $in: ACTIVE_STATUSES } },
      { $set: { status: job.status, error: job.error } }
    );
  }
  return res.json({ success: true, data: serializeJob(job) });
}

async function createDownloadLink(req, res) {
  const job = await findRequesterJob(req.user.organizationId, req.user._id, req.params.id);
  if (!job) return res.status(404).json({ success: false, message: 'Export not found' });
  if (job.status !== 'completed') {
    return res.status(409).json({ success: false, message: `Export is ${job.status}`, data: serializeJob(job) });
  }
  const token = jwt.sign(
    {
      purpose: DOWNLOAD_TOKEN_PURPOSE,
      jobId: String(job._id),
      org: String(job.organizationId),
      sub: String(job.requestedBy),
    },
    process.env.JWT_SECRET,
    { expiresIn: DOWNLOAD_TOKEN_TTL }
  );
  return res.json({
    success: true,
    data: { url: `/api/export-jobs/download?token=${encodeURIComponent(token)}`, fileName: job.fileName },
  });
}

/** Token-authenticated so the browser can download natively (no blob held in page memory). */
async function downloadExportFile(req, res) {
  let claims;
  try {
    claims = jwt.verify(String(req.query.token || ''), process.env.JWT_SECRET);
  } catch {
    return res.status(401).json({ success: false, message: 'Download link is invalid or has expired' });
  }
  if (claims?.purpose !== DOWNLOAD_TOKEN_PURPOSE) {
    return res.status(401).json({ success: false, message: 'Download link is invalid' });
  }

  return runWithOrganizationTenantContext(claims.org, async () => {
    const job = await findRequesterJob(claims.org, claims.sub, claims.jobId);
    if (!job || job.status !== 'completed' || !job.storageRef) {
      return res.status(410).json({ success: false, message: 'Export file is no longer available' });
    }
    const stream = await openExportReadStream(job.storageRef);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${job.fileName}"`);
    res.setHeader('Cache-Control', 'no-store');
    if (job.fileSize) res.setHeader('Content-Length', String(job.fileSize));
    stream.on('error', (err) => {
      console.error('[exportJob] download stream error', err.message);
      res.destroy(err);
    });
    stream.pipe(res);
    return undefined;
  });
}

module.exports = {
  EXPORT_SYNC_MAX_ROWS,
  respondWithExport,
  runExportJob,
  expireExportJob,
  getExportJobStatus,
  createDownloadLink,
  downloadExportFile,
};
