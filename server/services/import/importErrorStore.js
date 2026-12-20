'use strict';

const mongoose = require('mongoose');
const ImportError = require('../../models/ImportError');
const ImportHistory = require('../../models/ImportHistory');

const FLUSH_CHUNK = 500;

/**
 * Persist buffered row errors out-of-document (upsert by import + row).
 * Preview rows remain on ImportHistory.importErrors via the accumulator.
 */
async function flushPendingImportErrors({ importHistoryId, organizationId, results }) {
  const buffer = results?.errorBuffer;
  if (!organizationId || !importHistoryId || !Array.isArray(buffer) || buffer.length === 0) {
    return 0;
  }

  const orgId = new mongoose.Types.ObjectId(organizationId);
  const historyId = new mongoose.Types.ObjectId(importHistoryId);
  let written = 0;

  for (let i = 0; i < buffer.length; i += FLUSH_CHUNK) {
    const chunk = buffer.slice(i, i + FLUSH_CHUNK);
    const ops = chunk.map((entry) => ({
      updateOne: {
        filter: {
          organizationId: orgId,
          importHistoryId: historyId,
          row: entry.row,
        },
        update: {
          $set: {
            error: String(entry.error || ''),
            organizationId: orgId,
            importHistoryId: historyId,
            row: entry.row,
          },
        },
        upsert: true,
      },
    }));
    const result = await ImportError.bulkWrite(ops, { ordered: false });
    written += (result.upsertedCount || 0) + (result.modifiedCount || 0);
  }

  results.errorBuffer = [];
  return written;
}

async function deleteImportErrors({ importHistoryId, organizationId }) {
  if (!importHistoryId || !organizationId) return;
  await ImportError.deleteMany({
    importHistoryId: new mongoose.Types.ObjectId(importHistoryId),
    organizationId: new mongoose.Types.ObjectId(organizationId),
  });
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function filterEmbeddedErrors(errors, q) {
  if (!q) return errors;
  const needle = q.toLowerCase();
  return errors.filter((entry) => {
    const rowMatch = String(entry.row ?? '').includes(needle);
    const errorMatch = String(entry.error || '').toLowerCase().includes(needle);
    return rowMatch || errorMatch;
  });
}

/**
 * Paginated import errors with search. Prefers ImportError collection;
 * falls back to embedded ImportHistory.importErrors for legacy jobs.
 */
async function getImportErrorsPaginated({
  importHistoryId,
  organizationId,
  page = 1,
  limit = 50,
  q = '',
}) {
  const safePage = Math.max(parseInt(page, 10) || 1, 1);
  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 100);
  const queryText = String(q || '').trim();

  const importRecord = await ImportHistory.findOne({
    _id: importHistoryId,
    organizationId,
  }).select('stats.failed importErrors').lean();

  if (!importRecord) {
    return { notFound: true };
  }

  const failedTotal = importRecord.stats?.failed || 0;
  const filter = {
    organizationId: new mongoose.Types.ObjectId(organizationId),
    importHistoryId: new mongoose.Types.ObjectId(importHistoryId),
  };

  if (queryText) {
    const regex = new RegExp(escapeRegex(queryText), 'i');
    const asNumber = Number(queryText);
    if (Number.isFinite(asNumber) && String(asNumber) === queryText) {
      filter.$or = [{ row: asNumber }, { error: regex }];
    } else {
      filter.error = regex;
    }
  }

  const storedCount = await ImportError.countDocuments({
    organizationId: filter.organizationId,
    importHistoryId: filter.importHistoryId,
  });

  if (storedCount > 0) {
    const total = await ImportError.countDocuments(filter);
    const errors = await ImportError.find(filter)
      .sort({ row: 1, createdAt: 1 })
      .skip((safePage - 1) * safeLimit)
      .limit(safeLimit)
      .select('row error')
      .lean();

    return {
      errors: errors.map((entry) => ({ row: entry.row, error: entry.error })),
      pagination: {
        currentPage: safePage,
        totalPages: Math.max(1, Math.ceil(total / safeLimit)),
        total,
        limit: safeLimit,
      },
      meta: {
        source: 'importErrors',
        failedTotal,
        storedTotal: storedCount,
        complete: storedCount >= failedTotal || failedTotal === 0,
      },
    };
  }

  const embedded = Array.isArray(importRecord.importErrors) ? importRecord.importErrors : [];
  const filtered = filterEmbeddedErrors(embedded, queryText);
  const total = filtered.length;
  const slice = filtered.slice((safePage - 1) * safeLimit, safePage * safeLimit);

  return {
    errors: slice.map((entry) => ({ row: entry.row, error: entry.error })),
    pagination: {
      currentPage: safePage,
      totalPages: Math.max(1, Math.ceil(total / safeLimit) || 1),
      total,
      limit: safeLimit,
    },
    meta: {
      source: 'embedded',
      failedTotal,
      storedTotal: embedded.length,
      complete: embedded.length >= failedTotal || failedTotal === 0,
    },
  };
}

module.exports = {
  flushPendingImportErrors,
  deleteImportErrors,
  getImportErrorsPaginated,
};
