/**
 * Writes activity log entries to RecordActivity for modules that use the generic
 * activity API (people, organizations, events, items, etc.). Used so the
 * ModuleRecordPage Activity panel shows "Updates" when records are edited.
 */
const RecordActivity = require('../models/RecordActivity');
const { getSalesParticipationValues } = require('./getSalesParticipationValues');
const mongoose = require('mongoose');

const SYSTEM_KEYS = new Set([
  '_id', '__v', 'organizationId', 'createdAt', 'updatedAt', 'createdBy', 'modifiedBy',
  'deletedAt', 'deletedBy', 'deletionReason', 'customFields', 'auditHistory'
]);

/** User-reference fields common on event (and similar) records */
const EVENT_USER_REF_FIELDS = new Set([
  'assignedTo',
  'auditorId',
  'reviewerId',
  'correctiveOwnerId'
]);
const EVENT_USER_ARRAY_FIELDS = new Set(['attendees']);
const EVENT_ORG_REF_FIELDS = new Set(['relatedToId']);

/**
 * Prefer a human name from a populated user/org-like document.
 * @param {*} value
 * @returns {string|null}
 */
function humanNameFromObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const person = [value.firstName, value.lastName].filter(Boolean).join(' ').trim();
  if (person) return person;
  if (typeof value.username === 'string' && value.username.trim()) return value.username.trim();
  if (typeof value.email === 'string' && value.email.trim()) return value.email.trim();
  if (typeof value.name === 'string' && value.name.trim()) return value.name.trim();
  const peopleName = [value.first_name, value.last_name].filter(Boolean).join(' ').trim();
  if (peopleName) return peopleName;
  return null;
}

/**
 * Format a value for display in an activity log (from/to).
 * @param {*} value
 * @param {number} maxLength
 * @returns {string}
 */
function formatValueForLog(value, maxLength = 200) {
  if (value === undefined || value === null) return 'Empty';
  if (typeof value === 'string') {
    const s = value.trim();
    if (!s) return 'Empty';
    // Multi-picklist sometimes arrives already JSON-stringified — join labels, not raw JSON.
    if (s.startsWith('[') && s.endsWith(']')) {
      try {
        const parsed = JSON.parse(s);
        if (Array.isArray(parsed)) {
          return formatValueForLog(parsed, maxLength);
        }
      } catch {
        // keep as plain string
      }
    }
    return s;
  }
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return String(value);
  if (value instanceof Date) return value.toISOString();
  if (mongoose.Types.ObjectId.isValid(value) && String(value).length === 24) return '[Reference]';
  if (typeof value === 'object') {
    if (Array.isArray(value)) {
      if (value.length === 0) return 'Empty';
      const parts = value.map((item) => formatValueForLog(item, maxLength));
      const joined = parts.join(', ');
      return joined.length <= maxLength ? joined : joined.slice(0, maxLength) + '…';
    }
    const human = humanNameFromObject(value);
    if (human) return human;
    const str = JSON.stringify(value);
    return str.length <= maxLength ? str : str.slice(0, maxLength) + '…';
  }
  return String(value);
}

/**
 * Short human summary of participations.* for activity logs (not raw JSON).
 * @param {*} participations
 * @returns {string}
 */
function summarizeParticipationsForLog(participations) {
  if (participations === undefined || participations === null) return 'Empty';
  if (typeof participations !== 'object' || Array.isArray(participations)) {
    return formatValueForLog(participations);
  }
  const parts = [];
  const sales = getSalesParticipationValues({ participations });
  if (sales.role || sales.lead_status || sales.contact_status) {
    const bits = [
      sales.role || null,
      sales.lead_status ? `Lead status: ${sales.lead_status}` : null,
      sales.contact_status ? `Contact status: ${sales.contact_status}` : null
    ].filter(Boolean);
    parts.push(bits.length ? `Sales — ${bits.join(', ')}` : 'Sales');
  }
  const hd = participations.HELPDESK;
  if (hd && String(hd.role || '').trim()) {
    parts.push(`Helpdesk — ${String(hd.role).trim()}`);
  }
  return parts.length > 0 ? parts.join('; ') : 'Empty';
}

/**
 * Get display label for a field key from module definition or humanize the key.
 * @param {string} fieldKey
 * @param {Array<{ key?: string, name?: string, label?: string }>} [fields]
 * @returns {string}
 */
function getFieldLabel(fieldKey, fields) {
  if (Array.isArray(fields)) {
    const f = fields.find((x) => (x.key || x.name || '').toString() === fieldKey);
    if (f && (f.label || f.name || f.key)) return String(f.label || f.name || f.key).trim();
  }
  return fieldKey
    .replace(/_/g, ' ')
    .replace(/([A-Z])/g, ' $1')
    .replace(/^\w/, (c) => c.toUpperCase())
    .trim();
}

/**
 * @param {*} value
 * @returns {mongoose.Types.ObjectId|null}
 */
function extractObjectIdRef(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'object' && !Array.isArray(value) && value._id != null) {
    const id = value._id;
    if (mongoose.Types.ObjectId.isValid(id) && String(id).length === 24) {
      return new mongoose.Types.ObjectId(id);
    }
    return null;
  }
  if (mongoose.Types.ObjectId.isValid(value) && String(value).length === 24) {
    return new mongoose.Types.ObjectId(value);
  }
  return null;
}

/**
 * Resolve CRM organization (isTenant: false) names visible to this tenant.
 * Matches organization list scoping (createdBy ∈ tenant users).
 * @param {Set<string>|string[]} idStrings
 * @param {mongoose.Types.ObjectId} tenantOrganizationId
 * @returns {Promise<Map<string, string>>}
 */
async function resolveCrmOrganizationNames(idStrings, tenantOrganizationId) {
  const map = new Map();
  if (!tenantOrganizationId || !idStrings || (idStrings.size !== undefined && idStrings.size === 0)) {
    return map;
  }
  const arr = idStrings instanceof Set ? [...idStrings] : idStrings;
  const ids = arr.filter((id) => mongoose.Types.ObjectId.isValid(id)).map((id) => new mongoose.Types.ObjectId(id));
  if (ids.length === 0) return map;

  const User = require('../models/User');
  const Organization = require('../models/Organization');
  const tenantUserIds = await User.find({ organizationId: tenantOrganizationId }).select('_id').lean();
  const userIds = tenantUserIds.map((u) => u._id);
  if (userIds.length === 0) return map;

  const orgs = await Organization.find({
    _id: { $in: ids },
    isTenant: false,
    createdBy: { $in: userIds }
  })
    .select('name')
    .lean();

  for (const o of orgs) {
    map.set(o._id.toString(), (o.name && String(o.name).trim()) || '—');
  }
  return map;
}

/**
 * Resolve tenant user names for user-reference fields in activity logs.
 * @param {Set<string>|string[]} idStrings
 * @param {mongoose.Types.ObjectId} tenantOrganizationId
 * @returns {Promise<Map<string, string>>}
 */
async function resolveTenantUserNames(idStrings, tenantOrganizationId) {
  const map = new Map();
  if (!tenantOrganizationId || !idStrings || (idStrings.size !== undefined && idStrings.size === 0)) {
    return map;
  }
  const arr = idStrings instanceof Set ? [...idStrings] : idStrings;
  const ids = arr.filter((id) => mongoose.Types.ObjectId.isValid(id)).map((id) => new mongoose.Types.ObjectId(id));
  if (ids.length === 0) return map;

  const User = require('../models/User');
  const users = await User.find({ _id: { $in: ids }, organizationId: tenantOrganizationId })
    .select('firstName lastName username email')
    .lean();
  for (const u of users) {
    const name =
      [u.firstName, u.lastName].filter(Boolean).join(' ').trim() ||
      u.username ||
      u.email ||
      u._id.toString();
    map.set(u._id.toString(), name);
  }
  return map;
}

/**
 * @param {*} value
 * @param {Map<string, string>} nameMap
 * @returns {string}
 */
function formatPeopleOrganizationForLog(value, nameMap) {
  if (value === undefined || value === null || value === '') return 'Empty';
  if (typeof value === 'object' && !Array.isArray(value) && value !== null) {
    const n = value.name;
    if (typeof n === 'string' && n.trim()) return n.trim();
  }
  const id = extractObjectIdRef(value);
  if (!id) return formatValueForLog(value);
  const key = id.toString();
  if (nameMap && nameMap.has(key)) return nameMap.get(key);
  return formatValueForLog(id);
}

/**
 * @param {*} value
 * @param {Map<string, string>} nameMap
 * @returns {string}
 */
function formatCaseUserRefForLog(value, nameMap) {
  if (value === undefined || value === null || value === '') return 'Empty';
  if (typeof value === 'object' && !Array.isArray(value) && value !== null) {
    const fn = value.firstName;
    const ln = value.lastName;
    const combined = [fn, ln].filter(Boolean).join(' ').trim();
    if (combined) return combined;
  }
  const id = extractObjectIdRef(value);
  if (!id) return formatValueForLog(value);
  const key = id.toString();
  if (nameMap && nameMap.has(key)) return nameMap.get(key);
  return '[Reference]';
}

/**
 * @param {*} value
 * @param {Map<string, string>} nameMap
 * @returns {string}
 */
function formatUserRefForLog(value, nameMap) {
  if (value === undefined || value === null || value === '') return 'Empty';
  if (typeof value === 'object' && !Array.isArray(value) && value !== null) {
    const fn = value.firstName;
    const ln = value.lastName;
    const combined = [fn, ln].filter(Boolean).join(' ').trim();
    if (combined) return combined;
    if (typeof value.username === 'string' && value.username.trim()) return value.username.trim();
    if (typeof value.email === 'string' && value.email.trim()) return value.email.trim();
  }
  const id = extractObjectIdRef(value);
  if (!id) return formatValueForLog(value);
  const key = id.toString();
  if (nameMap && nameMap.has(key)) return nameMap.get(key);
  return '[Reference]';
}

/**
 * @param {*} value
 * @param {Map<string, string>} nameMap
 * @returns {string}
 */
function formatCaseContactRefForLog(value, nameMap) {
  if (value === undefined || value === null || value === '') return 'Empty';
  if (typeof value === 'object' && !Array.isArray(value) && value !== null) {
    if (typeof value.name === 'string' && value.name.trim()) return value.name.trim();
    const parts = [value.first_name, value.last_name].filter(Boolean);
    if (parts.length) return parts.join(' ').trim();
  }
  const id = extractObjectIdRef(value);
  if (!id) return formatValueForLog(value);
  const key = id.toString();
  if (nameMap && nameMap.has(key)) return nameMap.get(key);
  return '[Reference]';
}

/**
 * Append a single activity log entry to RecordActivity.
 * @param {{
 *   organizationId: mongoose.Types.ObjectId,
 *   moduleKey: string,
 *   recordId: string | mongoose.Types.ObjectId,
 *   authorId: mongoose.Types.ObjectId,
 *   action: string,
 *   message?: string,
 *   details?: Record<string, any>
 * }} params
 * @returns {Promise<import('../models/RecordActivity')>}
 */
async function appendRecordActivityLog({ organizationId, moduleKey, recordId, authorId, action, message = '', details = {} }) {
  const doc = await RecordActivity.create({
    organizationId,
    moduleKey: String(moduleKey).trim().toLowerCase(),
    recordId: String(recordId),
    type: 'activity',
    action: String(action || 'updated').trim(),
    message: String(message).trim(),
    details: details && typeof details === 'object' ? details : {},
    author: authorId
  });
  return doc;
}

function buildActivityDoc({ organizationId, moduleKey, recordId, actorId = null, actorName = '', action, message = '', details = {}, timestamp }) {
  const safeDetails = details && typeof details === 'object' ? { ...details } : {};
  if (actorName && !safeDetails.actorName) safeDetails.actorName = String(actorName);
  const doc = {
    organizationId,
    moduleKey: String(moduleKey).trim().toLowerCase(),
    recordId: String(recordId),
    type: 'activity',
    action: String(action || 'updated').trim(),
    message: String(message || '').trim(),
    details: safeDetails,
    author: actorId && mongoose.Types.ObjectId.isValid(actorId) ? actorId : null
  };
  if (timestamp) doc.createdAt = new Date(timestamp);
  return doc;
}

/**
 * Single write path for record activity across all modules. Never throws.
 * @param {{
 *   organizationId: mongoose.Types.ObjectId|string,
 *   moduleKey: string,
 *   recordId: mongoose.Types.ObjectId|string,
 *   actorId?: mongoose.Types.ObjectId|string|null,
 *   actorName?: string,
 *   action: string,
 *   message?: string,
 *   details?: Record<string, any>,
 *   timestamp?: Date
 * }} entry
 */
async function logRecordActivity(entry) {
  try {
    if (!entry?.organizationId || !entry?.moduleKey || !entry?.recordId || !entry?.action) return null;
    return await RecordActivity.create(buildActivityDoc(entry));
  } catch (err) {
    console.warn('[recordActivity] write failed:', err?.message || err);
    return null;
  }
}

/** Batch variant of logRecordActivity. Never throws. */
async function logRecordActivities(entries) {
  try {
    const docs = (Array.isArray(entries) ? entries : [])
      .filter((e) => e?.organizationId && e?.moduleKey && e?.recordId && e?.action)
      .map(buildActivityDoc);
    if (docs.length === 0) return 0;
    await RecordActivity.insertMany(docs);
    return docs.length;
  } catch (err) {
    console.warn('[recordActivity] batch write failed:', err?.message || err);
    return 0;
  }
}

/**
 * Latest activity entries for a record, oldest first, in the legacy embedded-log shape
 * ({ _id, user, userId, action, message, details, timestamp }).
 */
async function getRecordActivityLogs({ organizationId, moduleKey, recordId, limit = 0, actions = null }) {
  const query = {
    organizationId,
    moduleKey: String(moduleKey).trim().toLowerCase(),
    recordId: String(recordId),
    type: 'activity'
  };
  if (Array.isArray(actions) && actions.length > 0) query.action = { $in: actions };
  let q = RecordActivity.find(query)
    .populate('author', 'firstName lastName username email')
    .sort({ createdAt: limit > 0 ? -1 : 1 });
  if (limit > 0) q = q.limit(limit);
  const rows = await q.lean();
  const ordered = limit > 0 ? rows.reverse() : rows;
  return ordered.map((row) => ({
    _id: row._id,
    user: resolveActivityActorName(row),
    userId: row.author?._id || null,
    action: row.action,
    message: row.message || '',
    details: row.details || {},
    timestamp: row.createdAt
  }));
}

function resolveActivityActorName(row) {
  if (row?.details?.actorLabel === 'customer') return 'Customer';
  const author = row?.author;
  if (author && typeof author === 'object') {
    const name = [author.firstName, author.lastName].filter(Boolean).join(' ').trim();
    if (name || author.username || author.email) return name || author.username || author.email;
  }
  return row?.details?.actorName || 'System';
}

/**
 * Build field-change log entries and append them to RecordActivity.
 * Skips system keys and fields where from === to.
 * @param {{
 *   organizationId: mongoose.Types.ObjectId,
 *   moduleKey: string,
 *   recordId: string | mongoose.Types.ObjectId,
 *   authorId: mongoose.Types.ObjectId,
 *   previous: Record<string, any>,
 *   updated: Record<string, any>,
 *   updateDataKeys?: string[],
 *   fieldLabels?: Array<{ key?: string, name?: string, label?: string }>,
 *   detailsExtras?: Record<string, any>
 * }} params
 * @returns {Promise<number>} Number of entries created
 */
function readRecordFieldValue(record, fieldKey) {
  if (!record || typeof record !== 'object') return undefined;
  if (Object.prototype.hasOwnProperty.call(record, fieldKey) && record[fieldKey] !== undefined) {
    return record[fieldKey];
  }
  const cf = record.customFields;
  if (cf && typeof cf === 'object') {
    if (cf instanceof Map) {
      return cf.get(fieldKey);
    }
    if (Object.prototype.hasOwnProperty.call(cf, fieldKey)) {
      return cf[fieldKey];
    }
  }
  return undefined;
}

function collectCustomFieldKeys(record) {
  const cf = record && typeof record === 'object' ? record.customFields : null;
  if (!cf || typeof cf !== 'object') return [];
  if (cf instanceof Map) return Array.from(cf.keys());
  return Object.keys(cf);
}

function resolveChangeLogKeys(prev, updated, updateDataKeys) {
  const rawKeys = Array.isArray(updateDataKeys) && updateDataKeys.length > 0
    ? updateDataKeys
    : [
        ...Object.keys(updated || {}),
        ...collectCustomFieldKeys(prev),
        ...collectCustomFieldKeys(updated)
      ];
  const expanded = [];
  const seen = new Set();
  for (const key of rawKeys) {
    if (key === 'customFields') {
      for (const cfKey of [...collectCustomFieldKeys(prev), ...collectCustomFieldKeys(updated)]) {
        if (!SYSTEM_KEYS.has(cfKey) && !seen.has(cfKey)) {
          seen.add(cfKey);
          expanded.push(cfKey);
        }
      }
      continue;
    }
    if (!SYSTEM_KEYS.has(key) && !seen.has(key)) {
      seen.add(key);
      expanded.push(key);
    }
  }
  return expanded;
}

async function appendFieldChangeLogs({
  organizationId,
  moduleKey,
  recordId,
  authorId,
  previous,
  updated,
  updateDataKeys,
  fieldLabels,
  detailsExtras
}) {
  const prev = previous || {};
  const keys = resolveChangeLogKeys(prev, updated, updateDataKeys);
  const mod = String(moduleKey || '').toLowerCase();

  const orgIdsToResolve = new Set();
  if (mod === 'people') {
    for (const fieldKey of keys) {
      if (SYSTEM_KEYS.has(fieldKey) || fieldKey !== 'organization') continue;
      const fromId = extractObjectIdRef(prev[fieldKey]);
      const toId = extractObjectIdRef(updated[fieldKey]);
      if (fromId) orgIdsToResolve.add(fromId.toString());
      if (toId) orgIdsToResolve.add(toId.toString());
    }
  }
  const crmOrgNameMap =
    orgIdsToResolve.size > 0 ? await resolveCrmOrganizationNames(orgIdsToResolve, organizationId) : new Map();
  let peopleUserNameMap = new Map();
  if (mod === 'people') {
    const peopleUserIds = new Set();
    for (const fieldKey of keys) {
      if (SYSTEM_KEYS.has(fieldKey) || fieldKey !== 'assignedTo') continue;
      const fromId = extractObjectIdRef(prev[fieldKey]);
      const toId = extractObjectIdRef(updated[fieldKey]);
      if (fromId) peopleUserIds.add(fromId.toString());
      if (toId) peopleUserIds.add(toId.toString());
    }
    if (peopleUserIds.size > 0) {
      peopleUserNameMap = await resolveTenantUserNames(peopleUserIds, organizationId);
    }
  }

  let eventUserNameMap = new Map();
  let eventOrgNameMap = new Map();
  if (mod === 'events') {
    const eventUserIds = new Set();
    const eventOrgIds = new Set();
    for (const fieldKey of keys) {
      if (SYSTEM_KEYS.has(fieldKey)) continue;
      if (EVENT_USER_REF_FIELDS.has(fieldKey)) {
        for (const val of [prev[fieldKey], updated[fieldKey]]) {
          const id = extractObjectIdRef(val);
          if (id) eventUserIds.add(id.toString());
        }
      } else if (EVENT_USER_ARRAY_FIELDS.has(fieldKey)) {
        for (const val of [prev[fieldKey], updated[fieldKey]]) {
          const list = Array.isArray(val) ? val : val != null && val !== '' ? [val] : [];
          for (const item of list) {
            const id = extractObjectIdRef(item);
            if (id) eventUserIds.add(id.toString());
          }
        }
      } else if (EVENT_ORG_REF_FIELDS.has(fieldKey)) {
        for (const val of [prev[fieldKey], updated[fieldKey]]) {
          const id = extractObjectIdRef(val);
          if (id) eventOrgIds.add(id.toString());
        }
      }
    }
    if (eventUserIds.size > 0) {
      eventUserNameMap = await resolveTenantUserNames(eventUserIds, organizationId);
    }
    if (eventOrgIds.size > 0) {
      eventOrgNameMap = await resolveCrmOrganizationNames(eventOrgIds, organizationId);
    }
  }

  let caseUserNameMap = new Map();
  let caseContactNameMap = new Map();
  let caseCrmOrgNameMap = new Map();
  if (mod === 'cases') {
    const caseUserIds = new Set();
    const caseContactIds = new Set();
    const caseOrgIds = new Set();
    for (const fieldKey of keys) {
      if (SYSTEM_KEYS.has(fieldKey)) continue;
      if (fieldKey === 'assignedTo') {
        for (const val of [prev[fieldKey], updated[fieldKey]]) {
          const id = extractObjectIdRef(val);
          if (id) caseUserIds.add(id.toString());
        }
      } else if (fieldKey === 'contactId') {
        for (const val of [prev[fieldKey], updated[fieldKey]]) {
          const id = extractObjectIdRef(val);
          if (id) caseContactIds.add(id.toString());
        }
      } else if (fieldKey === 'organizationRefId') {
        for (const val of [prev[fieldKey], updated[fieldKey]]) {
          const id = extractObjectIdRef(val);
          if (id) caseOrgIds.add(id.toString());
        }
      }
    }
    if (caseUserIds.size > 0) {
      const User = require('../models/User');
      const uids = [...caseUserIds]
        .filter((id) => mongoose.Types.ObjectId.isValid(id))
        .map((id) => new mongoose.Types.ObjectId(id));
      const users = await User.find({ _id: { $in: uids }, organizationId })
        .select('firstName lastName username email')
        .lean();
      caseUserNameMap = new Map(
        users.map((u) => {
          const name =
            [u.firstName, u.lastName].filter(Boolean).join(' ').trim() || u.username || u.email || u._id.toString();
          return [u._id.toString(), name];
        })
      );
    }
    if (caseContactIds.size > 0) {
      const People = require('../models/People');
      const pids = [...caseContactIds]
        .filter((id) => mongoose.Types.ObjectId.isValid(id))
        .map((id) => new mongoose.Types.ObjectId(id));
      const people = await People.find({
        _id: { $in: pids },
        organizationId,
        deletedAt: null
      })
        .select('first_name last_name name')
        .lean();
      caseContactNameMap = new Map(
        people.map((p) => {
          const name =
            (p.name && String(p.name).trim()) ||
            [p.first_name, p.last_name].filter(Boolean).join(' ').trim() ||
            p._id.toString();
          return [p._id.toString(), name];
        })
      );
    }
    if (caseOrgIds.size > 0) {
      caseCrmOrgNameMap = await resolveCrmOrganizationNames(caseOrgIds, organizationId);
    }
  }

  const entries = [];

  for (const fieldKey of keys) {
    if (SYSTEM_KEYS.has(fieldKey)) continue;
    const fromVal = readRecordFieldValue(prev, fieldKey);
    const toVal = readRecordFieldValue(updated, fieldKey);
    let fromStr;
    let toStr;
    let fieldLabel;
    if (fieldKey === 'participations') {
      fromStr = summarizeParticipationsForLog(fromVal);
      toStr = summarizeParticipationsForLog(toVal);
      fieldLabel = 'App participation';
    } else if (mod === 'people' && fieldKey === 'assignedTo') {
      fromStr = formatUserRefForLog(fromVal, peopleUserNameMap);
      toStr = formatUserRefForLog(toVal, peopleUserNameMap);
      fieldLabel = getFieldLabel(fieldKey, fieldLabels);
    } else if (mod === 'people' && fieldKey === 'organization') {
      fromStr = formatPeopleOrganizationForLog(fromVal, crmOrgNameMap);
      toStr = formatPeopleOrganizationForLog(toVal, crmOrgNameMap);
      fieldLabel = getFieldLabel(fieldKey, fieldLabels);
    } else if (mod === 'cases' && fieldKey === 'assignedTo') {
      fromStr = formatCaseUserRefForLog(fromVal, caseUserNameMap);
      toStr = formatCaseUserRefForLog(toVal, caseUserNameMap);
      fieldLabel = getFieldLabel(fieldKey, fieldLabels);
    } else if (mod === 'cases' && fieldKey === 'contactId') {
      fromStr = formatCaseContactRefForLog(fromVal, caseContactNameMap);
      toStr = formatCaseContactRefForLog(toVal, caseContactNameMap);
      fieldLabel = getFieldLabel(fieldKey, fieldLabels);
    } else if (mod === 'cases' && fieldKey === 'organizationRefId') {
      fromStr = formatPeopleOrganizationForLog(fromVal, caseCrmOrgNameMap);
      toStr = formatPeopleOrganizationForLog(toVal, caseCrmOrgNameMap);
      fieldLabel = getFieldLabel(fieldKey, fieldLabels);
    } else if (mod === 'events' && EVENT_USER_REF_FIELDS.has(fieldKey)) {
      fromStr = formatUserRefForLog(fromVal, eventUserNameMap);
      toStr = formatUserRefForLog(toVal, eventUserNameMap);
      fieldLabel = getFieldLabel(fieldKey, fieldLabels);
    } else if (mod === 'events' && EVENT_USER_ARRAY_FIELDS.has(fieldKey)) {
      const formatList = (val) => {
        if (val === undefined || val === null || val === '') return 'Empty';
        const list = Array.isArray(val) ? val : [val];
        if (list.length === 0) return 'Empty';
        return list.map((item) => formatUserRefForLog(item, eventUserNameMap)).join(', ');
      };
      fromStr = formatList(fromVal);
      toStr = formatList(toVal);
      fieldLabel = getFieldLabel(fieldKey, fieldLabels);
    } else if (mod === 'events' && EVENT_ORG_REF_FIELDS.has(fieldKey)) {
      fromStr = formatPeopleOrganizationForLog(fromVal, eventOrgNameMap);
      toStr = formatPeopleOrganizationForLog(toVal, eventOrgNameMap);
      fieldLabel = getFieldLabel(fieldKey, fieldLabels);
    } else {
      fromStr = formatValueForLog(fromVal);
      toStr = formatValueForLog(toVal);
      fieldLabel = getFieldLabel(fieldKey, fieldLabels);
    }
    if (fromStr === toStr) continue;

    const action = fieldKey === 'status' || fieldKey === 'stage' || fieldKey === 'lead_status' || fieldKey === 'contact_status'
      ? 'status_changed'
      : fieldKey === 'participations'
        ? 'participation_changed'
        : 'field_changed';

    const details = {
      field: fieldKey,
      fieldLabel,
      from: fromStr,
      to: toStr
    };
    if (detailsExtras && typeof detailsExtras === 'object') {
      Object.assign(details, detailsExtras);
    }

    entries.push({
      organizationId,
      moduleKey: String(moduleKey).trim().toLowerCase(),
      recordId: mongoose.Types.ObjectId.isValid(recordId) ? new mongoose.Types.ObjectId(recordId) : recordId,
      type: 'activity',
      action,
      message: '',
      details,
      author: authorId
    });
  }

  if (entries.length === 0) return 0;
  await RecordActivity.insertMany(entries);
  return entries.length;
}

/**
 * Build plain field-change log rows for embedded activityLogs (deals/tasks)
 * or when callers need from/to without writing RecordActivity.
 * Skips system keys and fields where from === to.
 * @param {{
 *   previous: Record<string, any>,
 *   updated: Record<string, any>,
 *   updateDataKeys?: string[],
 *   fieldLabels?: Array<{ key?: string, name?: string, label?: string }>,
 *   detailsExtras?: Record<string, any>
 * }} params
 * @returns {Array<{ action: string, details: Record<string, any> }>}
 */
function buildFieldChangeLogDetails({
  previous,
  updated,
  updateDataKeys,
  fieldLabels,
  detailsExtras
}) {
  const prev = previous || {};
  const keys = resolveChangeLogKeys(prev, updated, updateDataKeys);
  const rows = [];

  for (const fieldKey of keys) {
    if (SYSTEM_KEYS.has(fieldKey)) continue;
    const fromStr = formatValueForLog(readRecordFieldValue(prev, fieldKey));
    const toStr = formatValueForLog(readRecordFieldValue(updated, fieldKey));
    if (fromStr === toStr) continue;

    const action = fieldKey === 'status' || fieldKey === 'stage' || fieldKey === 'lead_status' || fieldKey === 'contact_status'
      ? 'status_changed'
      : fieldKey === 'participations'
        ? 'participation_changed'
        : 'field_changed';

    const details = {
      field: fieldKey,
      fieldLabel: fieldKey === 'participations' ? 'App participation' : getFieldLabel(fieldKey, fieldLabels),
      from: fromStr,
      to: toStr
    };
    if (detailsExtras && typeof detailsExtras === 'object') {
      Object.assign(details, detailsExtras);
    }

    rows.push({ action, details });
  }

  return rows;
}

module.exports = {
  logRecordActivity,
  logRecordActivities,
  getRecordActivityLogs,
  resolveActivityActorName,
  appendRecordActivityLog,
  appendFieldChangeLogs,
  buildFieldChangeLogDetails,
  formatValueForLog,
  summarizeParticipationsForLog,
  getFieldLabel,
  SYSTEM_KEYS
};
