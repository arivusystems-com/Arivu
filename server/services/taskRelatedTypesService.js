const { TASK_RELATED_MODULES } = require('../constants/taskRelatedModules');
const { getEffectiveRelationships } = require('../utils/tenantMetadata');
const { findCustomModules } = require('./taskRelatedRegistry');

// Task definitions are registered under either app key.
const TASK_APP_KEYS = ['platform', 'sales'];

/** Module keys that have a user-linkable relationship with Tasks, in either direction. */
async function getLinkedModuleKeys(organizationId) {
  const linked = new Set();
  for (const appKey of TASK_APP_KEYS) {
    // eslint-disable-next-line no-await-in-loop
    const relationships = await getEffectiveRelationships(organizationId, appKey, 'tasks');
    for (const rel of relationships) {
      if (rel.userLinkable === false || rel.display?.linkRecord === false) continue;
      linked.add(rel.source.moduleKey === 'tasks' ? rel.target.moduleKey : rel.source.moduleKey);
    }
  }
  return linked;
}

/** Every known type, flagged with whether this tenant may pick it. */
async function getTaskRelatedTypes(organizationId) {
  const linked = await getLinkedModuleKeys(organizationId);
  const builtInKeys = new Set(TASK_RELATED_MODULES.map((entry) => entry.moduleKey));
  const custom = await findCustomModules(organizationId, [...linked].filter((key) => !builtInKeys.has(key)));
  return [...TASK_RELATED_MODULES, ...custom].map(({ type, moduleKey, label, endpoint, displayFields, builtIn }) => ({
    type,
    moduleKey,
    label,
    endpoint,
    displayField: displayFields[0] || 'name',
    builtIn: !!builtIn,
    allowed: !!builtIn || linked.has(moduleKey)
  }));
}

module.exports = { getTaskRelatedTypes };
