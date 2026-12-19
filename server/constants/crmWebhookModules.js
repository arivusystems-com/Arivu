'use strict';

const CRM_WEBHOOK_MODULES = Object.freeze([
  { moduleKey: 'people', entityType: 'people', label: 'People' },
  { moduleKey: 'organizations', entityType: 'organization', label: 'Organizations' },
  { moduleKey: 'deals', entityType: 'deal', label: 'Deals' },
  { moduleKey: 'tasks', entityType: 'task', label: 'Tasks' },
  { moduleKey: 'events', entityType: 'event', label: 'Events' },
  { moduleKey: 'cases', entityType: 'case', label: 'Cases' },
  { moduleKey: 'items', entityType: 'item', label: 'Items' }
]);

const MODULE_BY_KEY = Object.freeze(
  CRM_WEBHOOK_MODULES.reduce((acc, row) => {
    acc[row.moduleKey] = row;
    return acc;
  }, {})
);

const MODULE_BY_ENTITY = Object.freeze(
  CRM_WEBHOOK_MODULES.reduce((acc, row) => {
    acc[row.entityType] = row;
    acc[row.moduleKey] = row;
    return acc;
  }, {})
);

const INCOMING_ACTIONS = Object.freeze(['create', 'update', 'upsert', 'delete']);

function isSupportedModuleKey(moduleKey) {
  return Boolean(MODULE_BY_KEY[String(moduleKey || '').toLowerCase()]);
}

function entityTypeForModule(moduleKey) {
  return MODULE_BY_KEY[String(moduleKey || '').toLowerCase()]?.entityType || '';
}

function moduleKeyForEntity(entityType) {
  return MODULE_BY_ENTITY[String(entityType || '').toLowerCase()]?.moduleKey || '';
}

function defaultEventsForModule(moduleKey) {
  const entityType = entityTypeForModule(moduleKey);
  if (!entityType) return [];
  return [`${entityType}.created`, `${entityType}.updated`];
}

module.exports = {
  CRM_WEBHOOK_MODULES,
  INCOMING_ACTIONS,
  isSupportedModuleKey,
  entityTypeForModule,
  moduleKeyForEntity,
  defaultEventsForModule
};
