const Deal = require('../../models/Deal');
const People = require('../../models/People');
const Task = require('../../models/Task');
const Quote = require('../../models/Quote');
const Case = require('../../models/Case');
const Event = require('../../models/Event');
const { AUDIT_EVENT_TYPES } = require('../../utils/eventUtils');
const Organization = require('../../models/Organization');
const Item = require('../../models/Item');
const FormResponse = require('../../models/FormResponse');
const SalesOrder = require('../../models/SalesOrder');
const Invoice = require('../../models/Invoice');
const Payment = require('../../models/Payment');
const Document = require('../../models/Document');
const Target = require('../../models/Target');
const RecordActivity = require('../../models/RecordActivity');

const DEFAULT_OWNERSHIP_FIELD = 'assignedTo';

function moduleConfigEntry({
  model,
  moduleKey,
  label,
  appKey,
  collection,
  defaultFields,
  ownershipField = DEFAULT_OWNERSHIP_FIELD,
  excludeTrash = false,
  tenantScopeMatch = null,
  permissionModule = moduleKey,
  preStages = null,
  catalogFields = null,
}) {
  return {
    model,
    moduleKey,
    label,
    appKey,
    collection: collection || model.collection.name,
    defaultFields,
    ownershipField,
    excludeTrash,
    tenantScopeMatch,
    permissionModule,
    preStages,
    catalogFields,
  };
}

const actionMatches = (regex) => ({ $regexMatch: { input: '$actionLower', regex } });

/** Runs after the tenant-scoped $match; derives the deal owner so ownership/FLS apply per rep. */
const DEAL_ACTIVITY_STAGES = Object.freeze([
  {
    $set: {
      dealId: { $convert: { input: '$recordId', to: 'objectId', onError: null, onNull: null } },
      actionLower: { $toLower: { $ifNull: ['$action', ''] } },
    },
  },
  {
    $lookup: {
      from: Deal.collection.name,
      localField: 'dealId',
      foreignField: '_id',
      pipeline: [{ $match: { deletedAt: null } }, { $project: { assignedTo: 1 } }],
      as: 'deal',
    },
  },
  { $unwind: '$deal' },
  {
    $set: {
      ownerId: '$deal.assignedTo',
      activityType: {
        $switch: {
          branches: [
            { case: actionMatches('call'), then: 'call' },
            { case: actionMatches('meeting|visit|demo'), then: 'meeting' },
            { case: actionMatches('email|mail'), then: 'email' },
          ],
          default: 'other',
        },
      },
    },
  },
  { $unset: ['deal', 'actionLower'] },
]);

const TARGET_STAGES = Object.freeze([
  {
    $set: {
      isCurrentPeriod: { $and: [{ $lte: ['$periodStart', '$$NOW'] }, { $gt: ['$periodEnd', '$$NOW'] }] },
    },
  },
]);

/**
 * Maps analytics primaryModule keys to Mongoose models and ownership fields.
 */
const ANALYTICS_MODULE_REGISTRY = Object.freeze({
  deals: moduleConfigEntry({
    model: Deal,
    moduleKey: 'deals',
    label: 'Deals',
    appKey: 'SALES',
    excludeTrash: true,
    defaultFields: ['name', 'stage', 'status', 'amount', 'assignedTo', 'expectedCloseDate'],
  }),
  people: moduleConfigEntry({
    model: People,
    moduleKey: 'people',
    label: 'People',
    appKey: 'SALES',
    excludeTrash: true,
    defaultFields: ['first_name', 'last_name', 'email', 'assignedTo'],
  }),
  tasks: moduleConfigEntry({
    model: Task,
    moduleKey: 'tasks',
    label: 'Tasks',
    appKey: 'PLATFORM',
    excludeTrash: true,
    defaultFields: ['title', 'status', 'priority', 'assignedTo', 'dueDate'],
  }),
  quotes: moduleConfigEntry({
    model: Quote,
    moduleKey: 'quotes',
    label: 'Quotes',
    appKey: 'PLATFORM',
    excludeTrash: true,
    defaultFields: ['quoteNumber', 'status', 'assignedTo', 'validUntil'],
  }),
  cases: moduleConfigEntry({
    model: Case,
    moduleKey: 'cases',
    label: 'Cases',
    appKey: 'HELPDESK',
    excludeTrash: true,
    defaultFields: ['caseId', 'title', 'status', 'priority', 'assignedTo'],
  }),
  events: moduleConfigEntry({
    model: Event,
    moduleKey: 'events',
    label: 'Events',
    appKey: 'PLATFORM',
    excludeTrash: true,
    defaultFields: ['eventName', 'eventType', 'status', 'assignedTo', 'startDateTime'],
  }),
  audits: moduleConfigEntry({
    model: Event,
    moduleKey: 'audits',
    label: 'Audit Visits',
    appKey: 'AUDIT',
    excludeTrash: true,
    tenantScopeMatch: { eventType: { $in: AUDIT_EVENT_TYPES } },
    defaultFields: ['eventName', 'eventType', 'auditState', 'assignedTo', 'startDateTime'],
  }),
  organizations: moduleConfigEntry({
    model: Organization,
    moduleKey: 'organizations',
    label: 'Organizations',
    appKey: 'SALES',
    excludeTrash: true,
    tenantScopeMatch: { isTenant: { $ne: true } },
    defaultFields: ['name', 'industry', 'assignedTo', 'status'],
  }),
  items: moduleConfigEntry({
    model: Item,
    moduleKey: 'items',
    label: 'Items',
    appKey: 'PLATFORM',
    ownershipField: 'createdBy',
    excludeTrash: true,
    defaultFields: ['item_name', 'item_code', 'item_type', 'status', 'createdBy'],
  }),
  forms: moduleConfigEntry({
    model: FormResponse,
    moduleKey: 'forms',
    label: 'Form Responses',
    appKey: 'PLATFORM',
    ownershipField: 'submittedBy',
    defaultFields: ['responseId', 'formId', 'executionStatus', 'reviewStatus', 'submittedAt'],
  }),
  sales_orders: moduleConfigEntry({
    model: SalesOrder,
    moduleKey: 'sales_orders',
    label: 'Sales Orders',
    appKey: 'PLATFORM',
    excludeTrash: true,
    defaultFields: ['salesOrderNumber', 'status', 'assignedTo', 'orderDate'],
  }),
  invoices: moduleConfigEntry({
    model: Invoice,
    moduleKey: 'invoices',
    label: 'Invoices',
    appKey: 'PLATFORM',
    excludeTrash: true,
    defaultFields: ['invoiceNumber', 'status', 'assignedTo', 'dueDate'],
  }),
  payments: moduleConfigEntry({
    model: Payment,
    moduleKey: 'payments',
    label: 'Payments',
    appKey: 'PLATFORM',
    ownershipField: 'createdBy',
    excludeTrash: true,
    defaultFields: ['paymentNumber', 'status', 'amount', 'paymentDate'],
  }),
  targets: moduleConfigEntry({
    model: Target,
    moduleKey: 'targets',
    label: 'Targets',
    appKey: 'SALES',
    permissionModule: 'deals',
    preStages: TARGET_STAGES,
    defaultFields: ['name', 'targetTypeKey', 'assignedTo', 'targetValue', 'achievedValue', 'periodStart', 'periodEnd'],
    catalogFields: [
      { key: 'name', label: 'Name', type: 'string' },
      { key: 'targetTypeKey', label: 'Target Type', type: 'string' },
      { key: 'metricKind', label: 'Metric Kind', type: 'string' },
      { key: 'assignedTo', label: 'Assigned To', type: 'user' },
      { key: 'targetValue', label: 'Target Value', type: 'currency' },
      { key: 'achievedValue', label: 'Achieved Value', type: 'currency' },
      { key: 'forecastValue', label: 'Forecast Value', type: 'currency' },
      { key: 'status', label: 'Status', type: 'string' },
      { key: 'lifecycleStatus', label: 'Lifecycle Status', type: 'string' },
      { key: 'periodStart', label: 'Period Start', type: 'date' },
      { key: 'periodEnd', label: 'Period End', type: 'date' },
      { key: 'isCurrentPeriod', label: 'Is Current Period', type: 'boolean' },
    ],
  }),
  deal_activities: moduleConfigEntry({
    model: RecordActivity,
    moduleKey: 'deal_activities',
    label: 'Deal Activities',
    appKey: 'SALES',
    permissionModule: 'deals',
    ownershipField: 'ownerId',
    tenantScopeMatch: { moduleKey: 'deals', type: 'activity' },
    preStages: DEAL_ACTIVITY_STAGES,
    defaultFields: ['action', 'activityType', 'ownerId', 'createdAt'],
    catalogFields: [
      { key: 'action', label: 'Action', type: 'string' },
      { key: 'activityType', label: 'Activity Type', type: 'picklist', options: ['call', 'meeting', 'email', 'other'] },
      { key: 'ownerId', label: 'Deal Owner', type: 'user' },
      { key: 'dealId', label: 'Deal', type: 'string' },
      { key: 'createdAt', label: 'Created At', type: 'date' },
    ],
  }),
  documents: moduleConfigEntry({
    model: Document,
    moduleKey: 'documents',
    label: 'Documents',
    appKey: 'PLATFORM',
    excludeTrash: true,
    defaultFields: ['name', 'status', 'assignedTo', 'createdBy'],
  }),
});

const OWNERSHIP_FIELD_CANDIDATES = ['assignedTo', 'ownerId', 'createdBy'];
const MODULE_KEY_PATTERN = /^[a-z][a-z0-9_]{1,63}$/;
const dynamicConfigCache = new Map();

function resolveDynamicConfig(key) {
  if (dynamicConfigCache.has(key)) return dynamicConfigCache.get(key);
  const { EXPORT_MODULES } = require('../export/exportModules');
  const def = EXPORT_MODULES[key];
  let config = null;
  if (def && !def.baseQuery) {
    const model = def.model();
    if (model?.schema) {
      config = moduleConfigEntry({
        model,
        moduleKey: key,
        label: key,
        appKey: null,
        defaultFields: [],
        ownershipField:
          OWNERSHIP_FIELD_CANDIDATES.find((path) => model.schema.path(path)) || 'createdBy',
        excludeTrash: Boolean(model.schema.path('deletedAt')),
        tenantScopeMatch: def.filter || null,
      });
    }
  } else if (!def && MODULE_KEY_PATTERN.test(key)) {
    const model = require('../../models/CustomModuleRecord');
    config = moduleConfigEntry({
      model,
      moduleKey: key,
      label: key,
      appKey: null,
      defaultFields: [],
      ownershipField: 'createdBy',
      excludeTrash: Boolean(model.schema.path('deletedAt')),
      tenantScopeMatch: { moduleKey: key },
    });
  }
  dynamicConfigCache.set(key, config);
  return config;
}

function getAnalyticsModuleConfig(moduleKey) {
  const key = String(moduleKey || '').trim().toLowerCase();
  return ANALYTICS_MODULE_REGISTRY[key] || resolveDynamicConfig(key);
}

function isReportableAnalyticsModule(moduleKey) {
  return Boolean(getAnalyticsModuleConfig(moduleKey));
}

function listAnalyticsModules() {
  return Object.entries(ANALYTICS_MODULE_REGISTRY).map(([moduleKey, cfg]) => ({
    moduleKey,
    appKey: cfg.appKey,
    label: cfg.label,
    collection: cfg.collection,
    defaultFields: cfg.defaultFields || [],
    reportable: true,
  }));
}

module.exports = {
  ANALYTICS_MODULE_REGISTRY,
  getAnalyticsModuleConfig,
  isReportableAnalyticsModule,
  listAnalyticsModules,
};
