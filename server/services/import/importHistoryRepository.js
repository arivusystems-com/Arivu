const ImportHistory = require('../../models/ImportHistory');
const {
  IMPORT_PROGRESS_UPDATE_EVERY,
  IMPORT_MAX_STORED_ERRORS,
} = require('./importConstants');
const { pushError } = require('./importRowProcessors');
const { flushPendingImportErrors } = require('./importErrorStore');

function outcomeSum(results = {}) {
  return (results.created || 0)
    + (results.updated || 0)
    + (results.skipped || 0)
    + (results.failed || 0);
}

function resolveImportStatus({ total = 0, created = 0, updated = 0, skipped = 0, failed = 0 }) {
  if (total > 0 && failed === total) return 'failed';
  if (failed > 0) return 'partial';
  return 'completed';
}

/**
 * Ensure created+updated+skipped+failed === total before terminal write.
 * Unvisited rows (resume clamp, early EOF, truncated stream) become failed.
 */
function reconcileImportResults(results) {
  const total = results.total ?? 0;
  const accounted = outcomeSum(results);
  const unaccounted = total - accounted;
  if (unaccounted > 0) {
    results.failed = (results.failed || 0) + unaccounted;
    pushError(
      results,
      0,
      `${unaccounted} row(s) were not processed and were marked as failed`,
    );
  }
  return outcomeSum(results);
}

async function markImportHistoryFailed(importHistoryId, errorMessage, processingTime, { organizationId } = {}) {
  const results = {
    errors: [],
    errorBuffer: [],
  };
  pushError(results, 0, errorMessage);
  if (organizationId) {
    await flushPendingImportErrors({ importHistoryId, organizationId, results });
  }

  await ImportHistory.findByIdAndUpdate(importHistoryId, {
    status: 'failed',
    importErrors: results.errors.slice(0, IMPORT_MAX_STORED_ERRORS),
    processingTime,
    'jobState.completedAt': new Date(),
  });
}

async function finalizeImportHistory(importHistoryId, results, processingTime, { organizationId } = {}) {
  const processed = reconcileImportResults(results);
  const skipped = results.skipped ?? 0;
  const failed = results.failed ?? 0;
  const total = results.total ?? 0;

  if (organizationId) {
    await flushPendingImportErrors({ importHistoryId, organizationId, results });
  }

  await ImportHistory.findByIdAndUpdate(importHistoryId, {
    status: resolveImportStatus({
      total,
      created: results.created,
      updated: results.updated,
      skipped,
      failed,
    }),
    'stats.created': results.created,
    'stats.updated': results.updated,
    'stats.skipped': skipped,
    'stats.failed': failed,
    'stats.total': total,
    'stats.processed': processed,
    'recordIds.created': results.createdIds || [],
    'recordIds.updated': results.updatedIds || [],
    importErrors: (results.errors || []).slice(0, IMPORT_MAX_STORED_ERRORS),
    processingTime,
    'metadata.recordIdsTruncated': Boolean(results.recordIdsTruncated),
    'jobState.lastProcessedRow': processed,
    'jobState.completedAt': new Date(),
  });
}

async function flushImportCheckpoint(importHistoryId, results, lastProcessedRow, { organizationId } = {}) {
  if (organizationId) {
    await flushPendingImportErrors({ importHistoryId, organizationId, results });
  }

  const update = {
    'stats.created': results.created,
    'stats.updated': results.updated,
    'stats.skipped': results.skipped,
    'stats.failed': results.failed,
    'stats.processed': lastProcessedRow,
    'jobState.lastProcessedRow': lastProcessedRow,
    'recordIds.created': results.createdIds || [],
    'recordIds.updated': results.updatedIds || [],
    importErrors: (results.errors || []).slice(0, IMPORT_MAX_STORED_ERRORS),
    'metadata.recordIdsTruncated': Boolean(results.recordIdsTruncated),
  };

  await ImportHistory.findByIdAndUpdate(importHistoryId, update);
}

function shouldFlushProgress(processed, total) {
  return processed === 1
    || processed % IMPORT_PROGRESS_UPDATE_EVERY === 0
    || processed === total;
}

module.exports = {
  outcomeSum,
  reconcileImportResults,
  resolveImportStatus,
  markImportHistoryFailed,
  finalizeImportHistory,
  flushImportCheckpoint,
  shouldFlushProgress,
};
