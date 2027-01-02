/**
 * Modules a task's "Related To" can point at. `type` is what Task.relatedTo.type stores.
 * Built-ins are always offered; the rest need a Task relationship configured for the tenant.
 */
const TASK_RELATED_MODULES = Object.freeze([
  { type: 'contact', moduleKey: 'people', label: 'People', endpoint: '/people', model: 'People', displayFields: ['first_name', 'last_name'], builtIn: true },
  { type: 'deal', moduleKey: 'deals', label: 'Deal', endpoint: '/deals', model: 'Deal', displayFields: ['name'], builtIn: true },
  { type: 'organization', moduleKey: 'organizations', label: 'Organization', endpoint: '/v2/organization', model: 'Organization', displayFields: ['name'], builtIn: true },
  // No Project model, so names cannot be resolved server-side.
  { type: 'project', moduleKey: 'projects', label: 'Project', endpoint: '/projects', model: null, displayFields: [], builtIn: true },
  { type: 'case', moduleKey: 'cases', label: 'Case', endpoint: '/helpdesk/cases', model: 'Case', displayFields: ['title'] },
  { type: 'event', moduleKey: 'events', label: 'Event', endpoint: '/events', model: 'Event', displayFields: ['eventName'] },
  { type: 'form', moduleKey: 'forms', label: 'Form', endpoint: '/forms', model: 'Form', displayFields: ['name'] },
  { type: 'quote', moduleKey: 'quotes', label: 'Quote', endpoint: '/quotes', model: 'Quote', displayFields: ['quoteNumber'] },
  { type: 'item', moduleKey: 'items', label: 'Item', endpoint: '/items', model: 'Item', displayFields: ['item_name'] }
]);

const TASK_RELATED_TYPES = Object.freeze([...TASK_RELATED_MODULES.map((entry) => entry.type), 'none']);

// Custom modules are stored as `custom:<moduleKey>`, so they never collide with a built-in type.
const CUSTOM_TYPE_PATTERN = /^custom:([a-z0-9_-]{1,64})$/;

const customRelatedType = (moduleKey) => `custom:${moduleKey}`;
const customModuleKeyOf = (type) => CUSTOM_TYPE_PATTERN.exec(String(type || ''))?.[1] || null;
const isTaskRelatedType = (type) => TASK_RELATED_TYPES.includes(type) || !!customModuleKeyOf(type);

module.exports = {
  TASK_RELATED_MODULES,
  TASK_RELATED_TYPES,
  customRelatedType,
  customModuleKeyOf,
  isTaskRelatedType
};
