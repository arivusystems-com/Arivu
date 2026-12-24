const ModuleDefinition = require('../models/ModuleDefinition');
const { getBaseFieldsForKey } = require('../controllers/moduleController');
const { normalizePeopleModuleFields } = require('../utils/normalizePeopleModuleConfig');
const {
  mergeSavedFieldsWithBase,
  resolvePlatformAppKey,
} = require('./import/importImportableFieldsService');

const EXPORT_EXCLUDED_KEYS = new Set([
  'participations',
  'activitylogs',
  'descriptionversions',
  'legacycontactid',
  'organizationid',
  'deletedat',
  'deletedby',
  'deletionreason',
  '__v',
]);

function normalizeFieldKey(fieldKey) {
  return String(fieldKey || '')
    .toLowerCase()
    .trim()
    .replace(/[\s._-]+/g, '')
    .replace(/[^a-z0-9]/g, '');
}

function isExportableField(field) {
  const key = typeof field?.key === 'string' ? field.key.trim() : '';
  if (!key) return false;
  if (field.isTenantField === true) return false;
  const norm = normalizeFieldKey(key);
  if (EXPORT_EXCLUDED_KEYS.has(norm)) return false;
  return true;
}

/**
 * Load all exportable fields (system + custom) defined for a module.
 */
function getSchemaFields(model) {
  const keys = new Set();
  model?.schema?.eachPath((path) => {
    const key = path.split('.')[0];
    if (key !== '_id' && key !== 'customFields') keys.add(key);
  });
  return [...keys].map((key) => ({ key }));
}

async function loadExportableModuleFields(organizationId, moduleKey, model) {
  const moduleLower = String(moduleKey || '').toLowerCase().trim();
  if (!moduleLower) return [];

  let baseFields = getBaseFieldsForKey(moduleLower) || [];
  if (baseFields.length === 0) baseFields = getSchemaFields(model);
  let savedFields = [];

  const tenant = await ModuleDefinition.findOne({
    organizationId,
    $or: [{ key: moduleLower }, { moduleKey: moduleLower }],
  })
    .select('fields')
    .lean();

  if (Array.isArray(tenant?.fields) && tenant.fields.length > 0) {
    savedFields = tenant.fields;
  } else {
    const platform = await ModuleDefinition.findOne({
      appKey: resolvePlatformAppKey(moduleLower),
      moduleKey: moduleLower,
      $or: [{ organizationId: null }, { organizationId: { $exists: false } }],
    })
      .select('fields')
      .lean();
    if (Array.isArray(platform?.fields) && platform.fields.length > 0) {
      savedFields = platform.fields;
    }
  }

  let fields = mergeSavedFieldsWithBase(baseFields, savedFields);

  if (moduleLower === 'people') {
    fields = normalizePeopleModuleFields(fields);
  }

  const seen = new Set();
  const result = [];
  for (const field of fields) {
    if (!isExportableField(field)) continue;
    const key = field.key.trim();
    const norm = key.toLowerCase();
    if (seen.has(norm)) continue;
    seen.add(norm);
    result.push({ ...field, key });
  }

  return result;
}

function formatCsvValue(value) {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? '' : value.toISOString();
  }
  if (Array.isArray(value)) {
    return value
      .map((item) => formatCsvValue(item))
      .filter((v) => v !== '')
      .join(', ');
  }
  if (typeof value === 'object') {
    if (value._bsontype === 'ObjectId' || value._bsontype === 'ObjectID') {
      return String(value);
    }
    if (value.firstName || value.lastName) {
      return `${value.firstName || ''} ${value.lastName || ''}`.trim();
    }
    if (value.first_name || value.last_name) {
      return `${value.first_name || ''} ${value.last_name || ''}`.trim();
    }
    if (typeof value.name === 'string' && value.name.trim()) return value.name.trim();
    if (typeof value.title === 'string' && value.title.trim()) return value.title.trim();
    if (typeof value.label === 'string' && value.label.trim()) return value.label.trim();
    if (typeof value.email === 'string' && value.email.trim()) return value.email.trim();
    if (typeof value.username === 'string' && value.username.trim()) return value.username.trim();
    if (value._id) return String(value._id);
    try {
      return JSON.stringify(value);
    } catch {
      return '';
    }
  }
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return String(value);
}

function getRawFieldValue(doc, key) {
  if (!doc || !key) return undefined;
  if (doc[key] !== undefined) return doc[key];
  const cf = doc.customFields;
  if (cf) {
    if (typeof cf.get === 'function') {
      const v = cf.get(key);
      if (v !== undefined) return v;
    } else if (typeof cf === 'object' && cf[key] !== undefined) {
      return cf[key];
    }
  }
  return undefined;
}

const EXPORT_BATCH_SIZE = 500;

function escapeCsvValue(value) {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function stringifyCSV(rows, headers) {
  const headerRow = headers.map(escapeCsvValue).join(',');
  const dataRows = rows.map((row) => headers.map((h) => escapeCsvValue(row[h])).join(','));
  return [headerRow, ...dataRows].join('\n');
}

function buildCsvLine(doc, fields, extraValueResolver) {
  return fields
    .map((field) => {
      let raw = getRawFieldValue(doc, field.key);
      if ((raw === undefined || raw === null || raw === '') && typeof extraValueResolver === 'function') {
        raw = extraValueResolver(doc, field.key, field);
      }
      return escapeCsvValue(formatCsvValue(raw));
    })
    .join(',');
}

/**
 * Build CSV string for a module using all defined fields (system + custom).
 */
async function buildModuleCsv(organizationId, moduleKey, docs, { extraValueResolver } = {}) {
  const fields = await loadExportableModuleFields(organizationId, moduleKey);
  const header = fields.map((f) => escapeCsvValue(f.key)).join(',');
  const lines = (docs || []).map((doc) => buildCsvLine(doc, fields, extraValueResolver));
  return [header, ...lines].join('\n');
}

/**
 * Write a module CSV (all system + custom fields) to any writable stream in batches,
 * honoring backpressure so memory stays bounded.
 * @returns {Promise<{ rows: number, aborted: boolean }>}
 */
async function writeModuleCsv(writable, {
  organizationId,
  moduleKey,
  model,
  query,
  populate = [],
  sort = { _id: 1 },
  limit,
  extraValueResolver,
  onProgress,
  definitionFieldsOnly = false,
}) {
  const fields = await loadExportableModuleFields(
    organizationId,
    moduleKey,
    definitionFieldsOnly ? null : model
  );

  let findQuery = model.find(query).sort(sort).lean();
  if (limit) findQuery = findQuery.limit(limit);
  const cursor = findQuery.cursor({ batchSize: EXPORT_BATCH_SIZE });

  let aborted = false;
  const onClose = () => {
    if (!writable.writableEnded) {
      aborted = true;
      cursor.close().catch(() => {});
    }
  };
  writable.on('close', onClose);

  const write = async (chunk) => {
    if (writable.write(chunk)) return;
    await new Promise((resolve) => {
      writable.once('drain', resolve);
      writable.once('close', resolve);
    });
  };

  let rows = 0;
  const flush = async (batch) => {
    if (batch.length === 0) return;
    if (populate.length > 0) await model.populate(batch, populate);
    await write(`${batch.map((doc) => buildCsvLine(doc, fields, extraValueResolver)).join('\n')}\n`);
    rows += batch.length;
    if (typeof onProgress === 'function') await onProgress(rows);
  };

  await write(`\uFEFF${fields.map((f) => escapeCsvValue(f.key)).join(',')}\n`);

  let batch = [];
  for await (const doc of cursor) {
    if (aborted) break;
    batch.push(doc);
    if (batch.length >= EXPORT_BATCH_SIZE) {
      await flush(batch);
      batch = [];
    }
  }
  if (!aborted) await flush(batch);
  writable.removeListener('close', onClose);
  return { rows, aborted };
}

/**
 * Stream a module CSV directly to the HTTP response; the download starts immediately.
 */
async function streamModuleCsv(res, { filename, ...options }) {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Accel-Buffering', 'no');
  res.status(200);
  const { aborted } = await writeModuleCsv(res, options);
  if (!aborted) res.end();
}

module.exports = {
  loadExportableModuleFields,
  formatCsvValue,
  stringifyCSV,
  buildModuleCsv,
  writeModuleCsv,
  streamModuleCsv,
};
