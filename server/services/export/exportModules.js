const mongoose = require('mongoose');

const USER_REF = 'firstName lastName email';
const REF_DISPLAY_FIELDS = 'firstName lastName first_name last_name name title label email username';
const AUDIT_POPULATE = [
  { path: 'createdBy', select: USER_REF },
  { path: 'modifiedBy', select: USER_REF },
];

function peopleSalesResolver(contact, key) {
  if (key !== 'sales_type' && key !== 'role' && key !== 'contact_status' && key !== 'lead_status') {
    return undefined;
  }
  const { getSalesParticipationValues } = require('../../utils/getSalesParticipationValues');
  const sales = getSalesParticipationValues(contact);
  if (key === 'contact_status') return sales.contact_status || '';
  if (key === 'lead_status') return sales.lead_status || '';
  return sales.role || '';
}

async function buildCrmOrganizationQuery(organizationId) {
  const User = require('../../models/User');
  const users = await User.find({ organizationId }).select('_id').lean();
  return {
    isTenant: false,
    deletedAt: null,
    createdBy: { $in: users.map((user) => user._id) },
  };
}

const inventoryModel = (key) => () =>
  require('../../constants/inventoryWorkbenchModules').resolveInventoryModuleModel(key);

const learningExportModules = (modelsByKey) =>
  Object.fromEntries(
    Object.entries(modelsByKey).map(([key, modelName]) => [
      key,
      { moduleKey: key, model: () => require(`../../models/learning/${modelName}`) },
    ])
  );

/**
 * Export definitions keyed by export module name. `moduleKey` is the ModuleDefinition key
 * that drives the CSV columns (system + custom fields). Definitions without `populate`
 * populate every registered top-level ref automatically.
 */
const EXPORT_MODULES = Object.freeze({
  contacts: {
    moduleKey: 'people',
    model: () => require('../../models/People'),
    populate: [
      { path: 'assignedTo', select: USER_REF },
      { path: 'organization', select: 'name' },
      ...AUDIT_POPULATE,
    ],
    extraValueResolver: peopleSalesResolver,
  },
  deals: {
    moduleKey: 'deals',
    model: () => require('../../models/Deal'),
    populate: [
      { path: 'assignedTo', select: USER_REF },
      { path: 'ownerId', select: USER_REF },
      { path: 'contactId', select: 'first_name last_name email' },
      { path: 'accountId', select: 'name' },
      ...AUDIT_POPULATE,
    ],
  },
  organizations: {
    moduleKey: 'organizations',
    model: () => require('../../models/Organization'),
    populate: [{ path: 'assignedTo', select: USER_REF }, ...AUDIT_POPULATE],
    baseQuery: buildCrmOrganizationQuery,
  },
  tasks: {
    moduleKey: 'tasks',
    model: () => require('../../models/Task'),
    populate: [{ path: 'assignedTo', select: USER_REF }, ...AUDIT_POPULATE],
  },
  items: {
    moduleKey: 'items',
    model: () => require('../../models/Item'),
    populate: AUDIT_POPULATE,
  },
  events: {
    moduleKey: 'events',
    model: () => require('../../models/Event'),
    populate: [{ path: 'eventOwnerId', select: USER_REF }, ...AUDIT_POPULATE],
  },
  cases: {
    moduleKey: 'cases',
    model: () => require('../../models/Case'),
    sort: { createdAt: -1 },
    populate: [
      { path: 'assignedTo', select: `${USER_REF} username` },
      { path: 'contactId', select: 'first_name last_name name email' },
      { path: 'organizationRefId', select: 'name' },
      { path: 'createdBy', select: `${USER_REF} username` },
      { path: 'modifiedBy', select: `${USER_REF} username` },
    ],
  },
  forms: { moduleKey: 'forms', model: () => require('../../models/Form') },
  responses: { moduleKey: 'responses', model: () => require('../../models/FormResponse') },
  quotes: { moduleKey: 'quotes', model: () => require('../../models/Quote') },
  sales_orders: { moduleKey: 'sales_orders', model: () => require('../../models/SalesOrder') },
  invoices: { moduleKey: 'invoices', model: () => require('../../models/Invoice') },
  payments: { moduleKey: 'payments', model: () => require('../../models/Payment') },
  documents: { moduleKey: 'documents', model: () => require('../../models/Document') },
  templates: { moduleKey: 'templates', model: () => require('../../models/ContentTemplate') },
  imports: { moduleKey: 'imports', model: () => require('../../models/ImportHistory') },
  articles: {
    moduleKey: 'articles',
    model: () => require('../../models/ContentDocument'),
    filter: { addonKey: 'articles' },
  },
  blog: {
    moduleKey: 'blog',
    model: () => require('../../models/ContentDocument'),
    filter: { addonKey: 'blog' },
  },
  campaigns: { moduleKey: 'campaigns', model: () => require('../../models/Campaign') },
  audiences: { moduleKey: 'audiences', model: () => require('../../models/MarketingAudience') },
  segments: { moduleKey: 'segments', model: () => require('../../models/MarketingSegment') },
  assets: { moduleKey: 'assets', model: () => require('../../models/MarketingAsset') },
  assignments: {
    moduleKey: 'assignments',
    model: () => require('../../models/AuditAssignment'),
    baseQuery: (organizationId, user) => ({ organizationId, auditorId: user._id }),
  },
  purchase_orders: { moduleKey: 'purchase_orders', model: inventoryModel('purchase_orders') },
  receipt_notes: { moduleKey: 'receipt_notes', model: inventoryModel('receipt_notes') },
  purchase_returns: { moduleKey: 'purchase_returns', model: inventoryModel('purchase_returns') },
  delivery_notes: { moduleKey: 'delivery_notes', model: inventoryModel('delivery_notes') },
  delivery_returns: { moduleKey: 'delivery_returns', model: inventoryModel('delivery_returns') },
  sales_returns: { moduleKey: 'sales_returns', model: inventoryModel('sales_returns') },
  stockrooms: { moduleKey: 'stockrooms', model: inventoryModel('stockrooms') },
  stock_adjustments: { moduleKey: 'stock_adjustments', model: inventoryModel('stock_adjustments') },
  stock_transfers: { moduleKey: 'stock_transfers', model: inventoryModel('stock_transfers') },
  ...learningExportModules({
    learning_courses: 'LearningCourse',
    learning_paths: 'LearningPath',
    learning_programs: 'LearningProgram',
    learning_live_sessions: 'LearningLiveSession',
    learning_assessments: 'LearningAssessment',
    learning_skills: 'LearningSkill',
    learning_certificates: 'LearningCertificate',
    learning_enrollments: 'LearningEnrollment',
  }),
});

/** LMS entities: tenant-scoped catalog/records gated by learning roles (see learningRoutes). */
const LEARNING_EXPORT_MODULE_KEYS = Object.freeze(
  Object.keys(EXPORT_MODULES).filter((key) => key.startsWith('learning_'))
);

/** ModuleDefinition keys whose export definition is registered under a different name. */
const EXPORT_NAME_BY_MODULE_KEY = Object.freeze({ people: 'contacts', contacts: 'contacts' });

function buildRefPopulate(model) {
  const registered = new Set(mongoose.modelNames());
  const populate = [];
  model.schema.eachPath((path, schemaType) => {
    if (path.includes('.') || path === 'organizationId' || path === 'tenantId') return;
    const ref = schemaType.options?.ref || schemaType.caster?.options?.ref;
    if (typeof ref === 'string' && registered.has(ref)) {
      populate.push({ path, select: REF_DISPLAY_FIELDS });
    }
  });
  return populate;
}

const CUSTOM_EXPORT_PREFIX = 'custom:';

function getCustomModuleExportDef(name) {
  const moduleKey = name.slice(CUSTOM_EXPORT_PREFIX.length);
  return {
    moduleKey,
    model: () => require('../../models/CustomModuleRecord'),
    filter: { moduleKey },
    sort: { createdAt: -1 },
    populate: AUDIT_POPULATE,
    definitionFieldsOnly: true,
  };
}

/** Export name for a module key, including tenant-created custom modules. */
async function resolveExportName(moduleKey, organizationId) {
  const key = String(moduleKey || '').trim().toLowerCase();
  const name = EXPORT_NAME_BY_MODULE_KEY[key] || key;
  if (EXPORT_MODULES[name] || !organizationId) return name;
  const ModuleDefinition = require('../../models/ModuleDefinition');
  const isCustom = await ModuleDefinition.exists({ organizationId, key, type: 'custom' });
  return isCustom ? `${CUSTOM_EXPORT_PREFIX}${key}` : name;
}

function getExportModule(name) {
  const def = String(name || '').startsWith(CUSTOM_EXPORT_PREFIX)
    ? getCustomModuleExportDef(name)
    : EXPORT_MODULES[name];
  if (!def) {
    const err = new Error(`Export is not available for module: ${name}`);
    err.statusCode = 404;
    throw err;
  }
  const model = def.model();
  return {
    ...def,
    model,
    populate: def.populate || buildRefPopulate(model),
    sort: def.sort || { _id: 1 },
  };
}

/** Tenant-scoped base query for a module; soft-deleted records are always excluded. */
async function buildExportBaseQuery(def, user) {
  const { organizationId } = user;
  if (def.baseQuery) return def.baseQuery(organizationId, user);
  const query = { organizationId, ...(def.filter || {}) };
  if (def.model.schema.path('deletedAt')) query.deletedAt = null;
  return query;
}

module.exports = {
  EXPORT_MODULES,
  LEARNING_EXPORT_MODULE_KEYS,
  getExportModule,
  resolveExportName,
  buildExportBaseQuery,
};
