'use strict';

/**
 * Mongoose plugin: mark cached NBA stale when a CRM record (or anything linked
 * to it) changes. AI ranking waits until someone opens Astra on that record.
 * Bulk imports (insertMany) stay lazy. Never throws and never blocks the write.
 */

const TASK_RELATED_MODULE = Object.freeze({ contact: 'people', deal: 'deals', organization: 'organizations' });

const PARENT_REFS = Object.freeze({
  tasks: (d) => {
    const mk = TASK_RELATED_MODULE[d?.relatedTo?.type];
    return mk && d.relatedTo.id ? [[mk, d.relatedTo.id]] : [];
  },
  quotes: (d) => [
    ['people', d.contactId], ['deals', d.dealId], ['cases', d.caseId], ['organizations', d.organizationRefId],
  ],
  cases: (d) => [['people', d.contactId], ['organizations', d.organizationRefId]],
  events: (d) => [['organizations', d.relatedToId]],
  deals: (d) => [
    ['people', d.contactId],
    ['organizations', d.accountId],
    ...(Array.isArray(d.dealPeople) ? d.dealPeople.map((p) => ['people', p?.personId]) : []),
    ...(Array.isArray(d.dealOrganizations) ? d.dealOrganizations.map((o) => ['organizations', o?.organizationId]) : []),
  ],
});

/** Which record(s) a changed document affects: itself (or its owner) + parents. */
function targetsFor(doc, moduleKey) {
  if (!doc) return [];
  if (moduleKey === 'communications') {
    return doc.relatedTo?.moduleKey && doc.relatedTo?.recordId
      ? [[String(doc.relatedTo.moduleKey).toLowerCase(), doc.relatedTo.recordId]]
      : [];
  }
  if (moduleKey === 'record_activity') {
    return doc.moduleKey && doc.recordId ? [[String(doc.moduleKey).toLowerCase(), doc.recordId]] : [];
  }
  const parents = PARENT_REFS[moduleKey] ? PARENT_REFS[moduleKey](doc) : [];
  return [[moduleKey, doc._id], ...parents].filter(([, id]) => id);
}

function notifyChanged(doc, moduleKey) {
  const organizationId = doc?.organizationId;
  if (!organizationId) return;
  const targets = targetsFor(doc, moduleKey);
  if (!targets.length) return;
  setImmediate(async () => {
    try {
      const AstraRecordNba = require('../../../models/AstraRecordNba');
      const seen = new Set();
      const or = [];
      for (const [mk, id] of targets) {
        const key = `${mk}:${id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        or.push({ moduleKey: mk, recordId: String(id) });
      }
      if (!or.length) return;
      await AstraRecordNba.updateMany(
        { organizationId, $or: or },
        { $set: { expiresAt: new Date(0) } },
      );
    } catch (err) {
      console.warn('[nbaRefresh] notify failed:', err?.message || err);
    }
  });
}

/** Bulk writes: mark cached NBA stale instead of recomputing every record. */
function invalidateMany(model, filter, moduleKey) {
  setImmediate(async () => {
    try {
      if (moduleKey === 'communications' || moduleKey === 'record_activity') return;
      const rows = await model.find(filter).select('_id organizationId').limit(2000).lean();
      if (!rows.length) return;
      const AstraRecordNba = require('../../../models/AstraRecordNba');
      await AstraRecordNba.updateMany(
        {
          organizationId: { $in: [...new Set(rows.map((r) => String(r.organizationId)).filter(Boolean))] },
          moduleKey,
          recordId: { $in: rows.map((r) => String(r._id)) },
        },
        { $set: { expiresAt: new Date(0) } },
      );
    } catch (err) {
      console.warn('[nbaRefresh] invalidate failed:', err?.message || err);
    }
  });
}

/**
 * @param {import('mongoose').Schema} schema
 * @param {{ moduleKey: string }} options moduleKey: CRM module, 'communications' or 'record_activity'
 */
function nbaRefreshPlugin(schema, { moduleKey }) {
  schema.post('save', (doc) => notifyChanged(doc, moduleKey));
  schema.post('findOneAndUpdate', (doc) => notifyChanged(doc, moduleKey));
  schema.post('updateOne', { document: false, query: true }, function onUpdateOne() {
    const filter = this.getFilter();
    const model = this.model;
    setImmediate(async () => {
      try {
        const doc = await model.findOne(filter).lean();
        notifyChanged(doc, moduleKey);
      } catch {
        /* ignore */
      }
    });
  });
  schema.post('updateMany', function onUpdateMany() {
    invalidateMany(this.model, this.getFilter(), moduleKey);
  });
}

module.exports = { nbaRefreshPlugin, targetsFor };
