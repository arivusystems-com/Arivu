/**
 * Turns Task "Related To" values into record names for API responses and activity entries.
 */
const { flattenCustomFieldsForResponse } = require('../utils/customFieldsExtractor');
const { TASK_RELATED_MODULES, customModuleKeyOf } = require('../constants/taskRelatedModules');
const { populateTaskRelatedNames } = require('./taskRelatedNames');

const idString = (value) => String((value && typeof value === 'object' && value._id) || value || '');

/** A detached copy: the live nested value changes when the task is assigned to. */
const snapshotRelatedTo = (value) => ({ type: value?.type || 'none', id: idString(value?.id) || null });

const typeLabel = (type) => TASK_RELATED_MODULES.find((entry) => entry.type === type)?.label
  || String(customModuleKeyOf(type) || type).replace(/^./, (c) => c.toUpperCase());

async function toTaskResponse(task, organizationId) {
  const data = flattenCustomFieldsForResponse(task);
  if (data) await populateTaskRelatedNames([data], organizationId);
  return data;
}

/** "Case: Broken printer", or "None". Never includes an ID. */
async function formatRelatedToLabel(value, organizationId) {
  const relatedTo = snapshotRelatedTo(value);
  if (relatedTo.type === 'none' || !relatedTo.id) return 'None';
  const rows = [{ relatedTo }];
  await populateTaskRelatedNames(rows, organizationId);
  const { name } = rows[0].relatedTo;
  return name ? `${typeLabel(relatedTo.type)}: ${name}` : typeLabel(relatedTo.type);
}

/** Older entries stored raw JSON or "type (id)". Returns null for anything already readable. */
function parseStoredRelatedTo(stored) {
  if (typeof stored !== 'string') return null;
  if (stored.startsWith('{')) {
    try {
      return JSON.parse(stored);
    } catch {
      return null;
    }
  }
  const match = /^(.+?) \(([0-9a-f]{24})\)$/i.exec(stored);
  return match ? { type: match[1], id: match[2] } : null;
}

/** Rewrites stored values at read time; the database is left as it is. */
async function presentRelatedToLogs(logs, organizationId) {
  for (const log of logs) {
    if (String(log.details?.field || '').replace(/^customFields\./, '') !== 'relatedTo') continue;
    const details = { ...log.details, field: 'relatedTo', fieldLabel: 'Related To' };
    for (const side of ['from', 'to']) {
      const parsed = parseStoredRelatedTo(details[side]);
      // eslint-disable-next-line no-await-in-loop
      if (parsed) details[side] = await formatRelatedToLabel(parsed, organizationId);
    }
    log.details = details;
  }
  return logs;
}

module.exports = { toTaskResponse, snapshotRelatedTo, formatRelatedToLabel, presentRelatedToLogs };
