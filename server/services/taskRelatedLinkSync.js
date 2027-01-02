/**
 * Keeps Task.relatedTo (the primary parent) and record links in step.
 * Types with no configured Task relationship have nothing to sync.
 */
const mongoose = require('mongoose');
const RelationshipInstance = require('../models/RelationshipInstance');
const { findByType, findByModuleKey } = require('./taskRelatedRegistry');
const { getEffectiveRelationships } = require('../utils/tenantMetadata');

// Task definitions are registered under either app key.
const TASK_APP_KEYS = ['platform', 'sales'];

const idString = (value) => String((value && typeof value === 'object' && value._id) || value || '');

/** { type, id } when the value points at a record, else null. */
function normalizeRelatedTo(relatedTo) {
  const id = idString(relatedTo?.id);
  if (!relatedTo?.type || relatedTo.type === 'none' || !mongoose.isValidObjectId(id)) return null;
  return { type: relatedTo.type, id };
}

/** Parent → task definitions win over task → parent, so deals and people use their own tabs. */
async function findDefinition(organizationId, moduleKey) {
  const found = [];
  for (const appKey of TASK_APP_KEYS) {
    // eslint-disable-next-line no-await-in-loop
    found.push(...await getEffectiveRelationships(organizationId, appKey, 'tasks'));
  }
  const usable = found.filter((rel) => rel.userLinkable !== false && rel.display?.linkRecord !== false);
  return usable.find((rel) => rel.source.moduleKey === moduleKey && rel.target.moduleKey === 'tasks')
    || usable.find((rel) => rel.source.moduleKey === 'tasks' && rel.target.moduleKey === moduleKey)
    || null;
}

/** Links between one task and one record, under any key and in either direction. */
function pairFilter(organizationId, taskId, moduleKey, recordId) {
  return {
    organizationId,
    $or: [
      { 'source.moduleKey': 'tasks', 'source.recordId': taskId, 'target.moduleKey': moduleKey, 'target.recordId': recordId },
      { 'target.moduleKey': 'tasks', 'target.recordId': taskId, 'source.moduleKey': moduleKey, 'source.recordId': recordId }
    ]
  };
}

/** @returns {Promise<'created'|'exists'|'not_configured'|'record_not_found'|'none'>} */
async function ensureLink({ organizationId, taskId, relatedTo, userId, dryRun = false }) {
  const parent = normalizeRelatedTo(relatedTo);
  if (!parent || !organizationId || !userId) return 'none';
  const entry = await findByType(organizationId, parent.type);
  const definition = entry && await findDefinition(organizationId, entry.moduleKey);
  if (!definition) return 'not_configured';

  // Never link to a record outside this tenant.
  if (entry.model) {
    const Model = require(`../models/${entry.model}`);
    const query = { _id: parent.id, organizationId, ...(entry.custom ? { moduleKey: entry.moduleKey } : {}) };
    if (!await Model.exists(query)) return 'record_not_found';
  }

  if (await RelationshipInstance.exists(pairFilter(organizationId, taskId, entry.moduleKey, parent.id))) return 'exists';
  if (dryRun) return 'created';

  const taskIsSource = definition.source.moduleKey === 'tasks';
  const end = (side, recordId) => ({ appKey: side.appKey.toLowerCase(), moduleKey: side.moduleKey, recordId });
  await RelationshipInstance.create({
    organizationId,
    relationshipKey: definition.relationshipKey,
    source: end(definition.source, taskIsSource ? taskId : parent.id),
    target: end(definition.target, taskIsSource ? parent.id : taskId),
    createdBy: userId
  });
  return 'created';
}

/** Task saved: drop the old parent's link and add the new one. */
async function syncTaskRelatedLink({ task, previous }) {
  const before = normalizeRelatedTo(previous);
  const after = normalizeRelatedTo(task.relatedTo);
  if (before?.type === after?.type && before?.id === after?.id) return;

  const organizationId = task.organizationId;
  const entry = before && await findByType(organizationId, before.type);
  if (entry && organizationId) {
    await RelationshipInstance.deleteMany(pairFilter(organizationId, task._id, entry.moduleKey, before.id));
  }
  await ensureLink({
    organizationId,
    taskId: task._id,
    relatedTo: after,
    userId: idString(task.modifiedBy || task.createdBy || task.assignedBy || task.assignedTo)
  });
}

/** The task side and the other side of a link, or null when it is not a task-to-record link. */
async function taskAndParent(organizationId, source, target) {
  const [task, other] = source?.moduleKey === 'tasks' ? [source, target] : [target, source];
  if (task?.moduleKey !== 'tasks' || !other || other.moduleKey === 'tasks') return null;
  const entry = await findByModuleKey(organizationId, other.moduleKey);
  return entry ? { taskId: task.recordId, type: entry.type, recordId: other.recordId } : null;
}

/** Linked from a record page: fill "Related To" only if the task has none. */
async function applyLinkToTask({ organizationId, source, target }) {
  const pair = await taskAndParent(organizationId, source, target);
  if (!pair) return;
  const Task = require('../models/Task');
  await Task.updateOne(
    { _id: pair.taskId, organizationId, 'relatedTo.type': { $in: [null, 'none'] } },
    { $set: { relatedTo: { type: pair.type, id: pair.recordId } } }
  );
}

/** Unlinked: clear "Related To" if it pointed there and no other link joins the two. */
async function applyUnlinkToTask({ organizationId, source, target }) {
  const pair = await taskAndParent(organizationId, source, target);
  if (!pair) return;
  const moduleKey = source.moduleKey === 'tasks' ? target.moduleKey : source.moduleKey;
  if (await RelationshipInstance.exists(pairFilter(organizationId, pair.taskId, moduleKey, pair.recordId))) return;
  const Task = require('../models/Task');
  await Task.updateOne(
    { _id: pair.taskId, organizationId, 'relatedTo.type': pair.type, 'relatedTo.id': pair.recordId },
    { $set: { relatedTo: { type: 'none', id: null } } }
  );
}

module.exports = { ensureLink, syncTaskRelatedLink, applyLinkToTask, applyUnlinkToTask, normalizeRelatedTo };
