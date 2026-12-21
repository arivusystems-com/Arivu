const People = require('../../models/People');
const Deal = require('../../models/Deal');
const Task = require('../../models/Task');
const Organization = require('../../models/Organization');
const Case = require('../../models/Case');
const Item = require('../../models/Item');
const User = require('../../models/User');
const { prepareCaseCreate, persistNewCase } = require('../caseCreationService');
const { prepareItemCreate, persistNewItem } = require('../itemCreationService');
const { assignResolvedSource, stripClientSource } = require('../sourceResolver');
const { logRecordActivity } = require('../../utils/recordActivityLogger');
const {
  mapRowToPeopleImportPayload,
  buildPeopleCreatePayload,
  buildPeopleUpdateSet,
} = require('../../utils/peopleImportMapper');
const { IMPORT_MAX_STORED_ERRORS, IMPORT_MAX_STORED_RECORD_IDS } = require('./importConstants');
const { findImportDuplicate } = require('./importDuplicateQuery');
const { buildCrmOrganizationQuery, applyImportLookups } = require('./importLookupResolver');

function createResultsAccumulator(total = 0) {
  return {
    total,
    created: 0,
    updated: 0,
    skipped: 0,
    failed: 0,
    errors: [],
    errorBuffer: [],
    createdIds: [],
    updatedIds: [],
    recordIdsTruncated: false,
  };
}

/** Buffer every error for out-of-document persistence; keep a capped preview on the history doc. */
function pushError(results, rowNumber, errorMessage) {
  const entry = { row: rowNumber, error: errorMessage };
  if (!Array.isArray(results.errorBuffer)) {
    results.errorBuffer = [];
  }
  results.errorBuffer.push(entry);
  if (!Array.isArray(results.errors)) {
    results.errors = [];
  }
  if (results.errors.length < IMPORT_MAX_STORED_ERRORS) {
    results.errors.push(entry);
  }
}

function pushCreatedId(results, id) {
  if (results.createdIds.length < IMPORT_MAX_STORED_RECORD_IDS) {
    results.createdIds.push(id);
  } else {
    results.recordIdsTruncated = true;
  }
}

function pushUpdatedId(results, id) {
  if (results.updatedIds.length < IMPORT_MAX_STORED_RECORD_IDS) {
    results.updatedIds.push(id);
  } else {
    results.recordIdsTruncated = true;
  }
}

async function buildOrganizationImportContext(userId) {
  const user = await User.findById(userId).select('firstName lastName username');
  const userName = user
    ? ((user.firstName || user.lastName)
      ? `${user.firstName || ''} ${user.lastName || ''}`.trim()
      : user.username) || 'User'
    : 'User';
  return { userName };
}

async function processContactsRow(ctx) {
  const {
    row,
    rowNumber,
    fieldMapping,
    organizationId,
    userId,
    importHistoryId,
    updateExisting,
    shouldCheckDuplicates,
    duplicateCheckFields,
    results,
    lookupContext,
  } = ctx;

  const rawPayload = mapRowToPeopleImportPayload(row, fieldMapping);
  const lookupError = applyImportLookups(rawPayload, lookupContext);
  if (lookupError) {
    results.failed += 1;
    pushError(results, rowNumber, lookupError);
    return;
  }
  const contactData = buildPeopleCreatePayload(rawPayload, { organizationId, userId });

  if (shouldCheckDuplicates) {
    const match = await findImportDuplicate({
      module: 'contacts',
      row,
      fieldMapping,
      checkFields: duplicateCheckFields,
      organizationId,
    });
    if (match) {
      if (updateExisting) {
        const $set = buildPeopleUpdateSet(rawPayload, match.existing);
        await People.updateOne({ _id: match.existing._id }, { $set });
        results.updated += 1;
        pushUpdatedId(results, match.existing._id);
      } else {
        results.skipped += 1;
      }
      return;
    }
  }

  assignResolvedSource(contactData, 'import');
  if (importHistoryId) contactData.importHistoryId = importHistoryId;
  const newContact = await People.create(contactData);
  results.created += 1;
  pushCreatedId(results, newContact._id);
}

async function processDealsRow(ctx) {
  const {
    row,
    rowNumber,
    fieldMapping,
    organizationId,
    userId,
    importHistoryId,
    updateExisting,
    shouldCheckDuplicates,
    duplicateCheckFields,
    results,
    lookupContext,
  } = ctx;

  const dealData = { organizationId };

  Object.keys(fieldMapping).forEach((csvField) => {
    const dealField = fieldMapping[csvField];
    if (dealField && row[csvField]) {
      if (dealField === 'amount') {
        dealData[dealField] = parseFloat(String(row[csvField]).replace(/[^0-9.-]+/g, ''));
      } else if (dealField === 'expectedCloseDate') {
        dealData[dealField] = new Date(row[csvField]);
      } else {
        dealData[dealField] = row[csvField];
      }
    }
  });

  stripClientSource(dealData);

  if (!dealData.name) {
    results.failed += 1;
    pushError(results, rowNumber, 'Deal name is required');
    return;
  }

  const lookupError = applyImportLookups(dealData, lookupContext);
  if (lookupError) {
    results.failed += 1;
    pushError(results, rowNumber, lookupError);
    return;
  }
  if (!dealData.assignedTo) dealData.assignedTo = userId;

  if (shouldCheckDuplicates) {
    const match = await findImportDuplicate({
      module: 'deals',
      row,
      fieldMapping,
      checkFields: duplicateCheckFields,
      organizationId,
    });
    if (match) {
      if (updateExisting) {
        await Deal.updateOne({ _id: match.existing._id }, dealData);
        results.updated += 1;
        pushUpdatedId(results, match.existing._id);
      } else {
        results.skipped += 1;
      }
      return;
    }
  }

  assignResolvedSource(dealData, 'import');
  if (importHistoryId) dealData.importHistoryId = importHistoryId;
  const newDeal = await Deal.create(dealData);
  results.created += 1;
  pushCreatedId(results, newDeal._id);
}

async function processTasksRow(ctx) {
  const {
    row,
    rowNumber,
    fieldMapping,
    organizationId,
    userId,
    importHistoryId,
    updateExisting,
    shouldCheckDuplicates,
    duplicateCheckFields,
    results,
    lookupContext,
  } = ctx;

  const taskData = { organizationId, createdBy: userId, assignedBy: userId };

  for (const [csvField, taskField] of Object.entries(fieldMapping)) {
    if (!taskField) continue;
    if (row[csvField] === undefined || row[csvField] === '') continue;
    if (taskField === 'dueDate') {
      taskData[taskField] = new Date(row[csvField]);
    } else if (taskField === 'timeEstimate' || taskField === 'estimatedHours') {
      taskData.estimatedHours = parseInt(row[csvField], 10) || 0;
    } else if (taskField === 'tags') {
      taskData[taskField] = String(row[csvField]).split(',').map((tag) => tag.trim()).filter(Boolean);
    } else {
      taskData[taskField] = row[csvField];
    }
  }

  if (!taskData.title) {
    results.failed += 1;
    pushError(results, rowNumber, 'Title is required');
    return;
  }

  const lookupError = applyImportLookups(taskData, lookupContext);
  if (lookupError) {
    results.failed += 1;
    pushError(results, rowNumber, lookupError);
    return;
  }
  if (!taskData.assignedTo) taskData.assignedTo = userId;

  if (!taskData.status) taskData.status = 'todo';
  if (!taskData.priority) taskData.priority = 'medium';

  stripClientSource(taskData);

  if (shouldCheckDuplicates) {
    const match = await findImportDuplicate({
      module: 'tasks',
      row,
      fieldMapping,
      checkFields: duplicateCheckFields,
      organizationId,
    });
    if (match) {
      if (updateExisting) {
        await Task.findByIdAndUpdate(match.existing._id, taskData);
        results.updated += 1;
        pushUpdatedId(results, match.existing._id);
      } else {
        results.skipped += 1;
      }
      return;
    }
  }

  assignResolvedSource(taskData, 'import');
  if (importHistoryId) taskData.importHistoryId = importHistoryId;
  const newTask = await Task.create(taskData);
  results.created += 1;
  pushCreatedId(results, newTask._id);
}

async function processOrganizationsRow(ctx) {
  const {
    row,
    rowNumber,
    fieldMapping,
    organizationId,
    userId,
    importHistoryId,
    updateExisting,
    shouldCheckDuplicates,
    duplicateCheckFields,
    results,
    orgContext,
    lookupContext,
  } = ctx;

  const orgSkipFields = new Set([
    'createdby', 'modifiedby', 'createdat', 'updatedat', 'organizationid',
    'derivedstatus', 'deletedat', 'deletedby', 'deletionreason', 'importhistoryid',
    'activitylogs', 'source', 'istenant', 'legacyorganizationid',
  ]);
  const orgMultiValueFields = new Set(['types', 'tags', 'territory', 'distributionterritory']);
  const orgDateFields = new Set(['partnersince']);
  const orgNumberFields = new Set([
    'creditlimit', 'annualrevenue', 'numberofemployees', 'discountrate',
    'vendorrating', 'distributioncapacitymonthly',
  ]);

  const orgData = {
    isTenant: false,
    createdBy: userId,
    assignedTo: userId,
  };

  Object.entries(fieldMapping).forEach(([csvField, orgField]) => {
    if (!orgField || row[csvField] === undefined || row[csvField] === '') return;
    const norm = String(orgField).toLowerCase().replace(/[^a-z0-9]/g, '');
    if (orgSkipFields.has(norm)) return;

    const raw = row[csvField];
    if (orgMultiValueFields.has(norm)) {
      orgData[orgField] = String(raw).split(',').map((value) => value.trim()).filter(Boolean);
    } else if (orgDateFields.has(norm)) {
      orgData[orgField] = new Date(raw);
    } else if (orgNumberFields.has(norm)) {
      orgData[orgField] = parseFloat(String(raw).replace(/[^0-9.-]+/g, '')) || 0;
    } else {
      orgData[orgField] = String(raw).trim();
    }
  });

  stripClientSource(orgData);

  if (!orgData.name) {
    results.failed += 1;
    pushError(results, rowNumber, 'Organization name is required');
    return;
  }

  const lookupError = applyImportLookups(orgData, lookupContext);
  if (lookupError) {
    results.failed += 1;
    pushError(results, rowNumber, lookupError);
    return;
  }
  if (!orgData.assignedTo) orgData.assignedTo = userId;

  if (shouldCheckDuplicates) {
    const match = await findImportDuplicate({
      module: 'organizations',
      row,
      fieldMapping,
      checkFields: duplicateCheckFields,
      organizationId,
      crmBaseQuery: orgContext.crmBaseQuery,
    });
    if (match) {
      if (updateExisting) {
        const { createdBy, isTenant, ...updates } = orgData;
        await Organization.updateOne({ _id: match.existing._id }, updates);
        results.updated += 1;
        pushUpdatedId(results, match.existing._id);
      } else {
        results.skipped += 1;
      }
      return;
    }
  }

  assignResolvedSource(orgData, 'import');
  if (importHistoryId) orgData.importHistoryId = importHistoryId;
  const newOrg = await Organization.create(orgData);
  await logRecordActivity({
    organizationId,
    moduleKey: 'organizations',
    recordId: newOrg._id,
    actorId: userId,
    actorName: orgContext.userName,
    action: 'created this record',
    details: { type: 'create', source: 'import' },
    timestamp: new Date(),
  });
  results.created += 1;
  pushCreatedId(results, newOrg._id);
}

const IMPORT_TRUE_VALUES = new Set(['true', 'yes', 'y', '1']);
const IMPORT_FALSE_VALUES = new Set(['false', 'no', 'n', '0']);

/**
 * Map a CSV row to create input, coercing cells to the model's schema types.
 * Enum cells match case-insensitively; unknown keys stay strings so custom
 * fields route through extractCustomFields.
 * @param {Set<string>} [skipFields] system-owned paths never taken from CSV
 * @returns {{ input: Record<string, unknown>, errors: string[] }}
 */
function mapRowToSchemaImportInput(Model, row, fieldMapping, skipFields = new Set()) {
  const input = {};
  const errors = [];

  for (const [csvField, field] of Object.entries(fieldMapping)) {
    if (!field || skipFields.has(field) || row[csvField] === undefined) continue;
    const raw = String(row[csvField]).trim();
    if (!raw) continue;

    const schemaPath = Model.schema.path(field);
    const instance = schemaPath?.instance;
    const enumValues = (schemaPath?.enumValues || []).filter((value) => typeof value === 'string');
    if (enumValues.length) {
      const lower = raw.toLowerCase();
      const match = enumValues.find((value) => value.toLowerCase() === lower);
      if (match) input[field] = match;
      else errors.push(`${field}: "${raw}" is not one of ${enumValues.join(', ')}`);
    } else if (instance === 'Boolean') {
      const lower = raw.toLowerCase();
      if (IMPORT_TRUE_VALUES.has(lower)) input[field] = true;
      else if (IMPORT_FALSE_VALUES.has(lower)) input[field] = false;
      else errors.push(`${field}: expected true or false, got "${raw}"`);
    } else if (instance === 'Date') {
      const date = new Date(raw);
      if (Number.isNaN(date.getTime())) errors.push(`${field}: invalid date "${raw}"`);
      else input[field] = date;
    } else if (instance === 'Number') {
      // Tolerate thousands separators and a leading currency symbol ("$1,200.50").
      const cleaned = raw.replace(/[,\s]/g, '').replace(/^[^\d.+-]+/, '');
      const number = /\d/.test(cleaned) ? Number(cleaned) : Number.NaN;
      if (Number.isNaN(number)) errors.push(`${field}: invalid number "${raw}"`);
      else input[field] = number;
    } else if (instance === 'Array') {
      input[field] = raw.split(',').map((value) => value.trim()).filter(Boolean);
    } else {
      input[field] = raw;
    }
  }

  return { input, errors };
}

async function buildCaseImportContext(userId, organizationId) {
  const [actor, organization] = await Promise.all([
    User.findOne({ _id: userId, organizationId })
      .select('_id firstName lastName username email roleId organizationId isOwner status userType role')
      .lean(),
    Organization.findById(organizationId).select('settings').lean(),
  ]);
  return { actor, organization };
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Same duplicate policy as the Cases and Items create APIs.
 * Runs after lookup resolution so reference fields are tenant ids.
 * @returns {Promise<string|null>}
 */
async function duplicatePolicyError({ organizationId, moduleKey, candidate, userId }) {
  const message = moduleKey === 'items'
    ? 'A matching Item already exists.'
    : 'A matching Case already exists.';
  try {
    const { evaluateDuplicates } = require('../duplicates');
    const dupResult = await evaluateDuplicates({
      organizationId,
      moduleKey,
      candidate,
      emitEvent: true,
      triggeredBy: userId,
      limit: 1,
    });
    if (dupResult.enabled && dupResult.hasMatch) {
      const policy = dupResult.policy || (moduleKey === 'cases' ? 'warn' : 'reject');
      if (policy === 'reject' || policy === 'warn') return message;
    }
    return null;
  } catch (err) {
    console.warn(`[import] ${moduleKey} duplicate check failed:`, err.message);
    if (moduleKey !== 'items' || !candidate?.item_name) return null;
    const existingByName = await Item.findOne({
      organizationId,
      item_name: new RegExp(`^${escapeRegExp(candidate.item_name)}$`, 'i'),
      deletedAt: null,
    }).select('_id').lean();
    return existingByName ? 'An Item with this name already exists.' : null;
  }
}

async function caseAssignmentError(actor, organization, assignedTo, actorId) {
  if (!assignedTo || String(assignedTo) === String(actorId)) return null;
  const { canAssignRecordTo } = require('../recordAssignmentService');
  const result = await canAssignRecordTo(actor, assignedTo, { organization });
  return result.allowed ? null : result.reason;
}

async function processCasesRow(ctx) {
  const {
    row,
    rowNumber,
    fieldMapping,
    organizationId,
    userId,
    importHistoryId,
    shouldCheckDuplicates,
    duplicateCheckFields,
    results,
    lookupContext,
    caseActor,
    caseOrganization,
  } = ctx;

  const { input, errors } = mapRowToSchemaImportInput(Case, row, fieldMapping);
  const lookupError = applyImportLookups(input, lookupContext);
  if (lookupError) errors.push(lookupError);
  if (errors.length) {
    results.failed += 1;
    pushError(results, rowNumber, errors.join('; '));
    return;
  }

  if (shouldCheckDuplicates) {
    const match = await findImportDuplicate({
      module: 'cases',
      row,
      fieldMapping,
      checkFields: duplicateCheckFields,
      organizationId,
    });
    if (match) {
      results.skipped += 1;
      return;
    }
  }

  if (!caseActor) {
    results.failed += 1;
    pushError(results, rowNumber, 'Importing user was not found in this organization');
    return;
  }

  delete input.caseId;
  const { payload, error } = await prepareCaseCreate({
    organizationId,
    actor: caseActor,
    input,
    source: 'import',
  });
  if (error) {
    results.failed += 1;
    pushError(results, rowNumber, error);
    return;
  }

  const assignmentError = await caseAssignmentError(caseActor, caseOrganization, payload.assignedTo, userId);
  if (assignmentError) {
    results.failed += 1;
    pushError(results, rowNumber, assignmentError);
    return;
  }

  const duplicateError = await duplicatePolicyError({
    organizationId,
    moduleKey: 'cases',
    candidate: payload,
    userId,
  });
  if (duplicateError) {
    results.failed += 1;
    pushError(results, rowNumber, duplicateError);
    return;
  }

  if (importHistoryId) payload.importHistoryId = importHistoryId;
  const newCase = await persistNewCase({ organizationId, payload, actorId: userId });
  const caseExecutionService = require('../caseExecutionService');
  await caseExecutionService.onCaseCreated({ caseRecord: newCase, actorId: userId });
  results.created += 1;
  pushCreatedId(results, newCase._id);
}

const ITEM_IMPORT_SKIP_FIELDS = new Set([
  'item_code',
  'item_id',
  'hasVariants',
  'defaultVariantId',
  'media',
  'descriptionVersions',
  'source',
  'importHistoryId',
  'mergedInto',
  'mergedAt',
  'mergedBy',
]);

function formatPrepareError(error) {
  if (!Array.isArray(error.details) || !error.details.length) return error.message;
  const details = error.details.map((detail) => (typeof detail === 'string' ? detail : detail?.message || JSON.stringify(detail)));
  return `${error.message}: ${details.join(', ')}`;
}

async function processItemsRow(ctx) {
  const {
    row,
    rowNumber,
    fieldMapping,
    organizationId,
    userId,
    importHistoryId,
    shouldCheckDuplicates,
    duplicateCheckFields,
    results,
    lookupContext,
  } = ctx;

  const { input, errors } = mapRowToSchemaImportInput(Item, row, fieldMapping, ITEM_IMPORT_SKIP_FIELDS);
  const lookupError = applyImportLookups(input, lookupContext);
  if (lookupError) errors.push(lookupError);
  if (errors.length) {
    results.failed += 1;
    pushError(results, rowNumber, errors.join('; '));
    return;
  }

  if (shouldCheckDuplicates) {
    const match = await findImportDuplicate({
      module: 'items',
      row,
      fieldMapping,
      checkFields: duplicateCheckFields,
      organizationId,
    });
    if (match) {
      results.skipped += 1;
      return;
    }
  }

  const prepared = await prepareItemCreate({ organizationId, userId, input, source: 'import' });
  if (prepared.error) {
    results.failed += 1;
    pushError(results, rowNumber, formatPrepareError(prepared.error));
    return;
  }

  const { payload, standardPayload } = prepared;
  const duplicateError = await duplicatePolicyError({
    organizationId,
    moduleKey: 'items',
    candidate: payload,
    userId,
  });
  if (duplicateError) {
    results.failed += 1;
    pushError(results, rowNumber, duplicateError);
    return;
  }

  if (importHistoryId) payload.importHistoryId = importHistoryId;
  const newItem = await persistNewItem({ payload, standardPayload, userId });
  results.created += 1;
  pushCreatedId(results, newItem._id);
}

const ROW_PROCESSORS = Object.freeze({
  contacts: processContactsRow,
  deals: processDealsRow,
  tasks: processTasksRow,
  organizations: processOrganizationsRow,
  cases: processCasesRow,
  items: processItemsRow,
});

function getRowProcessor(module) {
  const processor = ROW_PROCESSORS[module];
  if (!processor) {
    throw new Error(`Unsupported import module: ${module}`);
  }
  return processor;
}

module.exports = {
  createResultsAccumulator,
  pushError,
  getRowProcessor,
  buildCrmOrganizationQuery,
  buildOrganizationImportContext,
  buildCaseImportContext,
  mapRowToSchemaImportInput,
};
