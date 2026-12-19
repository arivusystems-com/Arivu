const People = require('../../models/People');
const Deal = require('../../models/Deal');
const Task = require('../../models/Task');
const Organization = require('../../models/Organization');
const User = require('../../models/User');
const Case = require('../../models/Case');
const Item = require('../../models/Item');
const CatalogCategory = require('../../models/CatalogCategory');

const IMPORT_MODULE_MODELS = Object.freeze({
  contacts: People,
  deals: Deal,
  tasks: Task,
  organizations: Organization,
  cases: Case,
  items: Item,
});

/** Reference paths owned by the server; never resolved from CSV input. */
const NON_IMPORTABLE_REF_PATHS = new Set([
  'organizationId',
  'createdBy',
  'modifiedBy',
  'updatedBy',
  'resolvedBy',
  'deletedBy',
  'mergedInto',
  'mergedBy',
  'importHistoryId',
  'legacyContactId',
  'legacyOrganizationId',
  'defaultVariantId',
]);

const TARGET_LABELS = Object.freeze({
  User: 'User',
  Organization: 'Organization',
  People: 'Person',
  Deal: 'Deal',
  CatalogCategory: 'Category',
});

function isHexObjectId(value) {
  return typeof value === 'string' && /^[a-fA-F0-9]{24}$/.test(value);
}

function normalizeLookupKey(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function fullNameKey(first, last) {
  return normalizeLookupKey(`${first || ''} ${last || ''}`);
}

async function getTenantUserIds(organizationId) {
  const users = await User.find({ organizationId }).select('_id').lean();
  return users.map((user) => user._id);
}

async function buildCrmOrganizationQuery(organizationId) {
  const tenantUserIds = await getTenantUserIds(organizationId);
  return {
    isTenant: false,
    deletedAt: null,
    createdBy: { $in: tenantUserIds },
  };
}

/**
 * Index records for name-based resolution. `tiers` are matched in priority
 * order; the first tier containing the key decides the result.
 * @param {Array<{ _id: unknown }>} records
 * @param {Array<(record: object) => unknown>} keyExtractors
 */
function buildLookupIndex(records, keyExtractors) {
  const byId = new Map();
  const tiers = keyExtractors.map(() => new Map());

  for (const record of records) {
    byId.set(String(record._id), record._id);
    keyExtractors.forEach((extract, tierIndex) => {
      const key = normalizeLookupKey(extract(record));
      if (!key) return;
      const ids = tiers[tierIndex].get(key) || [];
      ids.push(record._id);
      tiers[tierIndex].set(key, ids);
    });
  }

  return { byId, tiers };
}

/** Models with no name index. Ids are accepted only when the row exists in the tenant. */
const ID_ONLY_MODEL_LOADERS = Object.freeze({
  Item: () => require('../../models/Item'),
  Case: () => require('../../models/Case'),
  ItemVariant: () => require('../../models/ItemVariant'),
  Invoice: () => require('../../models/Invoice'),
  Form: () => require('../../models/Form'),
  BusinessHourSet: () => require('../../models/BusinessHourSet'),
});

async function loadTenantIdIndex(Model, organizationId) {
  if (!Model?.schema?.path('organizationId')) return buildLookupIndex([], []);
  const query = { organizationId };
  if (Model.schema.path('deletedAt')) query.deletedAt = null;
  const records = await Model.find(query).select('_id').lean();
  return buildLookupIndex(records, []);
}

const INDEX_LOADERS = Object.freeze({
  async User(organizationId) {
    const users = await User.find({ organizationId })
      .select('_id firstName lastName email username')
      .lean();
    return buildLookupIndex(users, [
      (user) => user.email,
      (user) => user.username,
      (user) => fullNameKey(user.firstName, user.lastName),
    ]);
  },
  async Organization(organizationId) {
    const crmQuery = await buildCrmOrganizationQuery(organizationId);
    const organizations = await Organization.find({ ...crmQuery, mergedInto: null })
      .select('_id name')
      .lean();
    return buildLookupIndex(organizations, [(organization) => organization.name]);
  },
  async People(organizationId) {
    const people = await People.find({ organizationId, deletedAt: null, mergedInto: null })
      .select('_id first_name last_name email')
      .lean();
    return buildLookupIndex(people, [
      (person) => person.email,
      (person) => fullNameKey(person.first_name, person.last_name),
    ]);
  },
  async Deal(organizationId) {
    const deals = await Deal.find({ organizationId, deletedAt: null })
      .select('_id name')
      .lean();
    return buildLookupIndex(deals, [(deal) => deal.name]);
  },
  async CatalogCategory(organizationId) {
    const categories = await CatalogCategory.find({ organizationId, isActive: true })
      .select('_id name path')
      .lean();
    return buildLookupIndex(categories, [
      (category) => category.path,
      (category) => String(category.path || '').replace(/^\//, ''),
      (category) => category.name,
    ]);
  },
});

/**
 * Mapped reference fields of the import model, with their target model.
 * `multiple` marks arrays of references (comma-separated in the CSV cell).
 * @returns {Array<{ field: string, target: string, multiple: boolean }>}
 */
function getMappedLookupFields(Model, fieldMapping) {
  const mappedFields = new Set(Object.values(fieldMapping || {}).filter(Boolean));
  const lookups = [];
  for (const field of mappedFields) {
    if (NON_IMPORTABLE_REF_PATHS.has(field)) continue;
    const schemaType = Model.schema.path(field);
    if (schemaType?.instance === 'ObjectId' && typeof schemaType.options?.ref === 'string') {
      lookups.push({ field, target: schemaType.options.ref, multiple: false });
    } else if (schemaType?.instance === 'Array' && schemaType.caster?.instance === 'ObjectId'
      && typeof schemaType.caster.options?.ref === 'string') {
      lookups.push({ field, target: schemaType.caster.options.ref, multiple: true });
    }
  }
  return lookups;
}

/**
 * Load tenant-scoped indexes once per import job, only for targets that are mapped.
 */
async function buildImportLookupContext({ module, organizationId, fieldMapping }) {
  const Model = IMPORT_MODULE_MODELS[module];
  if (!Model) throw new Error(`Unsupported import module: ${module}`);

  const fields = getMappedLookupFields(Model, fieldMapping);
  const indexes = new Map();
  for (const { target } of fields) {
    if (indexes.has(target)) continue;
    if (INDEX_LOADERS[target]) {
      indexes.set(target, await INDEX_LOADERS[target](organizationId));
      continue;
    }
    const loadModel = ID_ONLY_MODEL_LOADERS[target];
    indexes.set(target, loadModel
      ? await loadTenantIdIndex(loadModel(), organizationId)
      : buildLookupIndex([], []));
  }
  return { fields, indexes };
}

/**
 * @returns {{ id?: unknown, error?: string }} empty object when the cell is blank
 */
function resolveLookupValue(rawValue, index, label) {
  const value = String(rawValue ?? '').trim();
  if (!value) return {};

  const byId = index?.byId;
  if (isHexObjectId(value) && byId?.has(value)) {
    return { id: byId.get(value) };
  }

  const tiers = index?.tiers || [];
  if (!tiers.length) {
    if (!isHexObjectId(value)) return { error: `expected a record ID, got "${value}"` };
    return { error: `${label} not found: "${value}"` };
  }

  const key = normalizeLookupKey(value);
  for (const tier of tiers) {
    const ids = tier.get(key);
    if (!ids) continue;
    if (ids.length === 1) return { id: ids[0] };
    return { error: `Multiple ${label} records match "${value}"` };
  }

  return { error: `${label} not found: "${value}"` };
}

/**
 * Replace mapped lookup values in `payload` with tenant record ids, in place.
 * Blank cells are removed so server defaults apply.
 * @returns {string|null} combined row error, or null when every lookup resolved
 */
function applyImportLookups(payload, lookupContext) {
  if (!lookupContext?.fields.length) return null;

  const errors = [];
  for (const { field, target, multiple } of lookupContext.fields) {
    if (!(field in payload)) continue;

    const index = lookupContext.indexes.get(target);
    const label = TARGET_LABELS[target] || target;
    const values = multiple ? splitMultiLookupValue(payload[field]) : [payload[field]];
    const ids = [];
    for (const value of values) {
      const result = resolveLookupValue(value, index, label);
      if (result.error) errors.push(`${field}: ${result.error}`);
      else if (result.id) ids.push(result.id);
    }

    if (!ids.length) delete payload[field];
    else payload[field] = multiple ? ids : ids[0];
  }

  return errors.length ? errors.join('; ') : null;
}

function splitMultiLookupValue(value) {
  const parts = Array.isArray(value) ? value : String(value ?? '').split(',');
  return parts.map((part) => String(part ?? '').trim()).filter(Boolean);
}

module.exports = {
  buildCrmOrganizationQuery,
  buildImportLookupContext,
  buildLookupIndex,
  applyImportLookups,
  resolveLookupValue,
  normalizeLookupKey,
  fullNameKey,
};
