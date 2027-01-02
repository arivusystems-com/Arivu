/**
 * Resolves a "Related To" type or module key to its module: built-in, or one of the tenant's custom modules.
 */
const ModuleDefinition = require('../models/ModuleDefinition');
const { TASK_RELATED_MODULES, customRelatedType, customModuleKeyOf } = require('../constants/taskRelatedModules');

const keyOf = (field) => String(field?.key || field?.name || '').trim();

/** The field a custom record is named by: name/title, else its first text field. */
function displayFieldOf(definition) {
  const fields = Array.isArray(definition.fields) ? definition.fields : [];
  const named = fields.find((field) => /^(name|title)$/i.test(keyOf(field)));
  const text = fields.find((field) => String(field.type || '').toLowerCase() === 'text' && !field.system);
  return keyOf(named || text) || 'recordNumber';
}

const toCustomEntry = (definition) => ({
  type: customRelatedType(definition.key),
  moduleKey: definition.key,
  label: definition.label || definition.name || definition.key,
  endpoint: `/${definition.key}`,
  model: 'CustomModuleRecord',
  displayFields: [displayFieldOf(definition)],
  custom: true
});

async function findCustomModules(organizationId, moduleKeys) {
  if (!organizationId || !moduleKeys.length) return [];
  const definitions = await ModuleDefinition.find({ organizationId, type: 'custom', key: { $in: moduleKeys } })
    .select('key label name fields')
    .lean();
  return definitions.map(toCustomEntry);
}

async function findByType(organizationId, type) {
  const customKey = customModuleKeyOf(type);
  if (!customKey) return TASK_RELATED_MODULES.find((entry) => entry.type === type) || null;
  return (await findCustomModules(organizationId, [customKey]))[0] || null;
}

async function findByModuleKey(organizationId, moduleKey) {
  return TASK_RELATED_MODULES.find((entry) => entry.moduleKey === moduleKey)
    || (await findCustomModules(organizationId, [moduleKey]))[0]
    || null;
}

module.exports = { findCustomModules, findByType, findByModuleKey };
