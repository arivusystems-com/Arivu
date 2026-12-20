const mongoose = require('mongoose');
const Case = require('../models/Case');
const User = require('../models/User');
const { extractCustomFields, flattenCustomFieldsForResponse } = require('../utils/customFieldsExtractor');
const {
  validateCaseRecordId,
  normalizeRelatedItemIds,
  normalizeOptionalText
} = require('../utils/caseApiValidators');
const { parseCaseListQuery } = require('../utils/caseListQuery');
const {
  computeResolutionMetrics,
  computeResponseMetrics,
  computeDailyTrends,
  computeOwnerPerformance,
  computeSegmentPerformance
} = require('../utils/caseAnalytics');
const { handleChannelInteractionForHelpdesk } = require('../services/helpdeskChannelIngestionService');
const { getLiveChatSummaryForCase } = require('../services/liveChatCaseAdapter');
const { stripClientSource, assignResolvedSource } = require('../services/sourceResolver');
const {
  CASE_TYPES,
  CASE_PRIORITIES,
  CASE_CHANNELS
} = require('../constants/caseLifecycle');
const { buildCasesListQuery, computeCasesListStatistics } = require('../utils/listQueryBuilders/casesListQuery');
const { fetchListMeta, sendListMetaResponse } = require('../utils/listMetaService');
const {
  isValidCaseStatus,
  canTransitionCaseStatus,
  applyStatusToSlaCycle,
  createReopenedSlaState
} = require('../services/caseLifecycleService');
const {
  applyCaseSlaLifecycle,
  recalculateCaseSlaTargets,
  reopenCaseSla,
  buildSlaContextFromCase
} = require('../services/sla/slaCaseBridgeService');
const { getSlaScheduleContext, resolveSlaScheduleForOrganization } = require('../services/helpdeskBusinessHoursService');
const { computeCycleSlaProgress } = require('../services/helpdeskSlaClockService');
const { applyCaseActivitySideEffects } = require('../services/caseAutoStatusService');
const caseExecutionService = require('../services/caseExecutionService');
const closedRecordsService = require('../services/closedRecordsService');
const { assertRecordWritable } = require('../services/closedRecordsWriteGuard');
const {
  CASE_REF_LOOSE_TO_CANONICAL,
  looseCaseFieldName,
  normalizeCaseRequestBody,
  getActorDisplayName,
  ensureOwnerInOrg,
  isValidOptionalObjectId,
  isAllowedTenantPicklistValue,
  prepareCaseCreate,
  persistNewCase,
} = require('../services/caseCreationService');

function enrichCaseListSlaFields(row) {
  const cycle = row?.currentSlaCycle;
  if (!cycle) return row;
  return {
    ...row,
    responseMetAt: cycle.responseMetAt || null,
    firstResponseDueAt: row.firstResponseDueAt || cycle.responseTargetAt || null
  };
}


/** Legacy rows may only have IDs under customFields with odd keys; promote before populate. */
function promoteCaseReferenceIdsFromCustomFields(doc) {
  if (!doc || typeof doc !== 'object') return;
  const cf = doc.customFields;
  if (!cf || typeof cf !== 'object') return;
  for (const [k, v] of Object.entries(cf)) {
    if (v == null || v === '') continue;
    const loose = looseCaseFieldName(k);
    const canonical = CASE_REF_LOOSE_TO_CANONICAL[loose];
    if (!canonical) continue;
    if (!doc[canonical]) {
      doc[canonical] = v;
    }
  }
}

/** After flattenCustomFieldsForResponse, promote alias keys to canonical; drop duplicate alias props. */
function patchCaseFlattenedAliases(plain) {
  if (!plain || typeof plain !== 'object') return;
  if (typeof plain.caseId !== 'string' || !String(plain.caseId).startsWith('CAS-')) return;
  for (const [k, v] of Object.entries(plain)) {
    if (v == null || v === '') continue;
    const loose = looseCaseFieldName(k);
    const canonical = CASE_REF_LOOSE_TO_CANONICAL[loose];
    if (!canonical) continue;
    if (k === canonical) continue;
    if (plain[canonical] == null || plain[canonical] === '') {
      plain[canonical] = v;
    }
  }
  for (const k of Object.keys(plain)) {
    const loose = looseCaseFieldName(k);
    if (!CASE_REF_LOOSE_TO_CANONICAL[loose]) continue;
    const canonical = CASE_REF_LOOSE_TO_CANONICAL[loose];
    if (k !== canonical && plain[canonical] != null && plain[canonical] !== '') {
      delete plain[k];
    }
  }
}

function toSafeObject(record) {
  const plain = typeof record?.toObject === 'function' ? record.toObject() : record;
  const out = flattenCustomFieldsForResponse(plain, plain?.customFields);
  patchCaseFlattenedAliases(out);
  return out;
}

const CASE_REFERENCE_POPULATE = [
  { path: 'assignedTo', select: 'firstName lastName email username' },
  { path: 'contactId', select: 'first_name last_name email' },
  { path: 'organizationRefId', select: 'name' }
];

async function populateCaseReferences(row) {
  if (!row) return;
  await Case.populate(row, CASE_REFERENCE_POPULATE);
}

async function toPopulatedSafeObject(row) {
  await populateCaseReferences(row);
  return toSafeObject(row);
}

function buildSlaContextFromCasePayload(payload) {
  return buildSlaContextFromCase(payload);
}

const MUTABLE_CASE_FIELDS = new Set([
  'title',
  'description',
  'caseType',
  'priority',
  'severity',
  'impact',
  'tags',
  'contactId',
  'organizationRefId',
  'requesterEmail',
  'requesterPhone',
  'preferredLanguage',
  'customerTier',
  'vipCustomer',
  'assignedTo',
  'team',
  'queue',
  'escalationLevel',
  'watchers',
  'channel',
  'relatedItemIds',
  'serialNumber',
  'warrantyStatus',
  'amcStatus',
  'productVersion',
  'environment',
  'caseNotes',
  'resolutionSummary',
  'rootCause',
  'resolutionCode',
  'closureNotes',
  'customerConfirmation',
  'preferredReplyChannel',
  'ccEmails',
  'siteVisitRequired',
  'technicianId',
  'visitDate',
  'visitStatus',
  'replacementRequired'
]);

/** Reserved incoming keys to skip when merging `incoming` onto the document (extend if needed). */
const CASE_INCOMING_ASSIGN_BLOCKED = new Set();

exports.createCase = async (req, res) => {
  try {
    const organizationId = req.user.organizationId;
    const requestedCaseId = req.body?.caseId ? String(req.body.caseId).trim() : '';
    const { payload, error } = await prepareCaseCreate({
      organizationId,
      actor: req.user,
      input: req.body,
      source: 'ui'
    });
    if (error) {
      return res.status(400).json({ success: false, message: error });
    }

    const { validateRecordAssignmentRequest } = require('../services/recordAssignmentService');
    const ownerAssignCheck = await validateRecordAssignmentRequest(req, payload.assignedTo, { skipSelf: true });
    if (ownerAssignCheck) {
      return res.status(ownerAssignCheck.status).json(ownerAssignCheck.body);
    }

    try {
      const { evaluateDuplicates } = require('../services/duplicates');
      const dupResult = await evaluateDuplicates({
        organizationId,
        moduleKey: 'cases',
        candidate: requestedCaseId ? { ...payload, caseId: requestedCaseId } : payload,
        emitEvent: true,
        triggeredBy: req.user._id,
        limit: 5,
      });
      if (dupResult.enabled && dupResult.hasMatch) {
        const policy = dupResult.policy || 'warn';
        if (policy === 'reject' || policy === 'warn') {
          return res.status(409).json({
            success: false,
            code: policy === 'reject' ? 'DUPLICATE_REJECTED' : 'DUPLICATE_WARNING',
            message: 'A matching Case already exists.',
            data: { matches: dupResult.matches, policy },
          });
        }
      }
    } catch (dupErr) {
      console.warn('[caseController.createCase] duplicate check failed:', dupErr.message);
    }

    const created = await persistNewCase({
      organizationId,
      payload,
      caseId: requestedCaseId,
      actorId: req.user._id
    });
    await caseExecutionService.onCaseCreated({
      caseRecord: created,
      actorId: req.user._id
    });

    // Legacy Astra Super Agent case-created trigger removed with Astra v2 cutover.

    return res.status(201).json({
      success: true,
      data: toSafeObject(created),
      meta: {
        operation: 'create_case'
      }
    });
  } catch (error) {
    console.error('[caseController] createCase error', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to create case'
    });
  }
};

exports.getCases = async (req, res) => {
  try {
    const queryParams = { ...(req.query || {}) };
    if (queryParams.assignedTo === 'me') {
      queryParams.assignedTo = req.user?._id;
    }
    const parsedQuery = parseCaseListQuery(queryParams, {
      CASE_STATUSES: Case.CASE_STATUSES || [],
      CASE_PRIORITIES: CASE_PRIORITIES,
      CASE_TYPES: CASE_TYPES,
      CASE_CHANNELS: CASE_CHANNELS
    });
    if (parsedQuery.errors.length > 0) {
      return res.status(400).json({
        success: false,
        message: parsedQuery.errors[0]
      });
    }

    let query;
    try {
      query = buildCasesListQuery(req);
    } catch (error) {
      const statusCode = error.statusCode || 500;
      return res.status(statusCode).json({
        success: false,
        message: error.message || 'Failed to fetch cases'
      });
    }

    const limit = parsedQuery.limit;
    const skip = parsedQuery.skip;
    const page = parsedQuery.page || Math.floor(skip / limit) + 1;

    const [rows, total, listCardBreakdown] = await Promise.all([
      Case.find(query).sort(parsedQuery.sort).skip(skip).limit(limit).lean(),
      Case.countDocuments(query),
      computeCasesListStatistics(query)
    ]);
    for (const row of rows) {
      promoteCaseReferenceIdsFromCustomFields(row);
    }
    await Case.populate(rows, [
      { path: 'assignedTo', select: 'firstName lastName email username' },
      { path: 'contactId', select: 'first_name last_name name email' },
      { path: 'organizationRefId', select: 'name' }
    ]);

    return res.json({
      success: true,
      data: rows.map((row) => {
        const enriched = enrichCaseListSlaFields(row);
        const flat = flattenCustomFieldsForResponse(enriched, enriched.customFields);
        patchCaseFlattenedAliases(flat);
        return flat;
      }),
      meta: { total, totalRecords: total, skip, limit, page, currentPage: page },
      pagination: {
        currentPage: page,
        page,
        totalPages: Math.max(1, Math.ceil(total / limit) || 1),
        totalRecords: total,
        totalCases: total,
        limit
      },
      listStatistics: {
        ...listCardBreakdown,
        totalCases: total,
        myCases: total
      }
    });
  } catch (error) {
    console.error('[caseController] getCases error', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch cases'
    });
  }
};

exports.getCaseById = async (req, res) => {
  try {
    const caseIdValidation = validateCaseRecordId(req.params.id);
    if (!caseIdValidation.valid) {
      return res.status(400).json({ success: false, message: caseIdValidation.error });
    }

    const row = await Case.findOne({
      _id: req.params.id,
      organizationId: req.user.organizationId,
      deletedAt: null
    }).lean();

    if (!row) {
      return res.status(404).json({
        success: false,
        message: 'Case not found'
      });
    }

    promoteCaseReferenceIdsFromCustomFields(row);
    await Case.populate(row, [
      { path: 'assignedTo', select: 'firstName lastName email' },
      { path: 'contactId', select: 'first_name last_name email' },
      { path: 'organizationRefId', select: 'name' },
      { path: 'relatedItemIds', select: 'name sku' }
    ]);

    const activityLimit = Math.max(0, Math.min(Number(req.query.activityLimit) || 200, 500));
    const allActivities = Array.isArray(row.activities) ? row.activities : [];
    const trimmedActivities = activityLimit > 0 ? allActivities.slice(-activityLimit) : [];
    const { buildCaseTimelineActivities } = require('../platform/mailroom/services/caseTimelineAdapter');
    const {
      enrichCaseActivitiesWithMailroomAttachments
    } = require('../platform/mailroom/services/caseActivityAttachmentService');
    let mergedTimeline = trimmedActivities;
    try {
      mergedTimeline = await buildCaseTimelineActivities(
        req.user.organizationId,
        row._id,
        trimmedActivities
      );
    } catch (timelineErr) {
      console.error('[caseController] getCaseById timeline merge failed', timelineErr);
    }
    let activitiesWithAttachments = mergedTimeline;
    try {
      activitiesWithAttachments = await enrichCaseActivitiesWithMailroomAttachments(
        req.user.organizationId,
        mergedTimeline,
        row._id
      );
    } catch (attachErr) {
      console.error('[caseController] getCaseById attachment enrich failed', attachErr);
    }
    let activitiesWithDelivery = activitiesWithAttachments;
    try {
      activitiesWithDelivery = await enrichCaseActivitiesWithEmailDelivery(
        req.user.organizationId,
        activitiesWithAttachments
      );
    } catch (deliveryErr) {
      console.error('[caseController] getCaseById delivery enrich failed', deliveryErr);
    }
    const shaped = {
      ...row,
      activities: activitiesWithDelivery
    };

    const flat = flattenCustomFieldsForResponse(shaped, shaped.customFields);
    patchCaseFlattenedAliases(flat);

    let slaContext = null;
    let slaProgress = null;
    try {
      slaContext = await getSlaScheduleContext(req.user.organizationId);
      const scheduleResolution = await resolveSlaScheduleForOrganization(req.user.organizationId);
      if (row.currentSlaCycle) {
        slaProgress = computeCycleSlaProgress(
          row.currentSlaCycle?.toObject?.() || row.currentSlaCycle,
          scheduleResolution
        );
      }
    } catch (slaCtxErr) {
      console.warn('[caseController] slaContext:', slaCtxErr.message);
    }

    return res.json({
      success: true,
      data: {
        ...flat,
        slaContext,
        slaProgress
      },
      meta: {
        totalActivities: allActivities.length,
        returnedActivities: trimmedActivities.length,
        activityLimit,
        slaContext,
        slaProgress
      }
    });
  } catch (error) {
    console.error('[caseController] getCaseById error', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch case'
    });
  }
};

exports.updateCase = async (req, res) => {
  try {
    const caseIdValidation = validateCaseRecordId(req.params.id);
    if (!caseIdValidation.valid) {
      return res.status(400).json({ success: false, message: caseIdValidation.error });
    }

    const row = await Case.findOne({
      _id: req.params.id,
      organizationId: req.user.organizationId,
      deletedAt: null
    });

    if (!row) {
      return res.status(404).json({ success: false, message: 'Case not found' });
    }

    try {
      await assertRecordWritable('cases', row, {
        organizationId: req.user.organizationId,
        changedKeys: Object.keys(req.body || {})
      });
    } catch (guardErr) {
      if (guardErr.code === 'RECORD_CLOSED_READONLY') {
        return res.status(403).json({
          success: false,
          message: guardErr.message,
          code: guardErr.code
        });
      }
      throw guardErr;
    }

    const previousSnapshot = row.toObject ? row.toObject() : { ...row };

    const incomingRaw = { ...req.body };
    stripClientSource(incomingRaw);
    normalizeCaseRequestBody(incomingRaw);
    const { standardPayload, customFieldsSet } = extractCustomFields(incomingRaw, Case);
    const incoming = {};
    const previousState = {
      assignedTo: row.assignedTo,
      status: row.status,
      priority: row.priority,
      caseType: row.caseType,
      channel: row.channel
    };
    const changedFields = [];

    if (Object.prototype.hasOwnProperty.call(incomingRaw, 'status')) {
      return res.status(400).json({
        success: false,
        message: 'Use PATCH /:id/status for lifecycle transitions'
      });
    }

    const disallowedSystemFields = Object.keys(standardPayload).filter((key) => !MUTABLE_CASE_FIELDS.has(key));
    if (disallowedSystemFields.length > 0) {
      return res.status(400).json({
        success: false,
        message: `Unsupported or system-managed fields in payload: ${disallowedSystemFields.join(', ')}`
      });
    }

    Object.keys(standardPayload).forEach((key) => {
      if (MUTABLE_CASE_FIELDS.has(key)) {
        incoming[key] = standardPayload[key];
      }
    });

    if (!isAllowedTenantPicklistValue(incoming.caseType)) {
      return res.status(400).json({ success: false, message: 'Invalid caseType value' });
    }
    if (!isAllowedTenantPicklistValue(incoming.priority)) {
      return res.status(400).json({ success: false, message: 'Invalid priority value' });
    }
    if (!isAllowedTenantPicklistValue(incoming.channel)) {
      return res.status(400).json({ success: false, message: 'Invalid channel value' });
    }
    if (
      !isValidOptionalObjectId(incoming.contactId) ||
      !isValidOptionalObjectId(incoming.organizationRefId)
    ) {
      return res.status(400).json({ success: false, message: 'Invalid contactId or organizationRefId' });
    }
    if (Object.prototype.hasOwnProperty.call(incoming, 'relatedItemIds')) {
      const relatedItemsValidation = normalizeRelatedItemIds(incoming.relatedItemIds);
      if (!relatedItemsValidation.valid) {
        return res.status(400).json({ success: false, message: relatedItemsValidation.error });
      }
      incoming.relatedItemIds = relatedItemsValidation.ids;
    }
    if (Object.prototype.hasOwnProperty.call(incoming, 'caseNotes')) {
      const notesValidation = normalizeOptionalText(incoming.caseNotes, 4000);
      if (!notesValidation.valid) {
        return res.status(400).json({ success: false, message: notesValidation.error });
      }
      incoming.caseNotes = notesValidation.value;
    }
    if (Object.prototype.hasOwnProperty.call(incoming, 'description')) {
      const descValidation = normalizeOptionalText(incoming.description, 20000);
      if (!descValidation.valid) {
        return res.status(400).json({ success: false, message: descValidation.error });
      }
      incoming.description = descValidation.value;
    }
    if (Object.prototype.hasOwnProperty.call(incoming, 'resolutionSummary')) {
      const resolutionValidation = normalizeOptionalText(incoming.resolutionSummary, 4000);
      if (!resolutionValidation.valid) {
        return res.status(400).json({ success: false, message: resolutionValidation.error });
      }
      incoming.resolutionSummary = resolutionValidation.value;
    }
    if (Object.prototype.hasOwnProperty.call(incoming, 'closureNotes')) {
      const closureValidation = normalizeOptionalText(incoming.closureNotes, 8000);
      if (!closureValidation.valid) {
        return res.status(400).json({ success: false, message: closureValidation.error });
      }
      incoming.closureNotes = closureValidation.value;
    }
    if (Object.prototype.hasOwnProperty.call(incoming, 'tags')) {
      incoming.tags = Array.isArray(incoming.tags)
        ? [...new Set(incoming.tags.map((t) => String(t || '').trim()).filter(Boolean))].slice(0, 50)
        : [];
    }
    if (Object.prototype.hasOwnProperty.call(incoming, 'ccEmails')) {
      incoming.ccEmails = Array.isArray(incoming.ccEmails)
        ? [...new Set(incoming.ccEmails.map((t) => String(t || '').trim()).filter(Boolean))].slice(0, 50)
        : [];
    }
    if (Object.prototype.hasOwnProperty.call(incoming, 'watchers')) {
      incoming.watchers = Array.isArray(incoming.watchers)
        ? incoming.watchers.filter((id) => mongoose.Types.ObjectId.isValid(id))
        : [];
    }

    if (incoming.assignedTo && String(incoming.assignedTo) !== String(row.assignedTo)) {
      const ownerExists = await ensureOwnerInOrg(incoming.assignedTo, req.user.organizationId);
      if (!ownerExists) {
        return res.status(400).json({
          success: false,
          message: 'assignedTo must be an active user in your organization'
        });
      }

      const { validateRecordAssignmentRequest } = require('../services/recordAssignmentService');
      const ownerAssignCheck = await validateRecordAssignmentRequest(req, incoming.assignedTo, { skipSelf: true });
      if (ownerAssignCheck) {
        return res.status(ownerAssignCheck.status).json(ownerAssignCheck.body);
      }
    }

    Object.keys(incoming).forEach((key) => {
      if (CASE_INCOMING_ASSIGN_BLOCKED.has(key)) {
        return;
      }
      const previousValue = row[key];
      row[key] = incoming[key];
      if (String(previousValue ?? '') !== String(incoming[key] ?? '')) {
        changedFields.push(key);
      }
    });

    const shouldRecalculateSlaTargets = ['priority', 'caseType', 'channel']
      .some((key) => Object.prototype.hasOwnProperty.call(incoming, key));

    if (Object.keys(customFieldsSet).length > 0) {
      row.customFields = {
        ...(row.customFields || {}),
        ...customFieldsSet
      };
    }

    row.updatedBy = req.user._id;
    assignResolvedSource(row, row.source || 'ui');

    if (shouldRecalculateSlaTargets && row.currentSlaCycle?.status !== 'stopped') {
      row.currentSlaCycle = await recalculateCaseSlaTargets({
        organizationId: req.user.organizationId,
        caseRecord: row,
        cycle: row.currentSlaCycle?.toObject?.() || row.currentSlaCycle
      });
      row.activities.push({
        activityType: 'sla_recalculated',
        message: 'SLA targets recalculated from updated case context',
        internal: true,
        metadata: { reason: 'case_context_changed' },
        actorId: req.user._id,
        actorName: getActorDisplayName(req.user),
        createdAt: new Date()
      });
    }

    await row.save();

    const prevCustom = { ...(previousSnapshot.customFields || {}) };
    const nextCustom = { ...(row.customFields || {}) };
    const customChangedKeys = [];
    for (const ck of Object.keys(customFieldsSet)) {
      if (String(prevCustom[ck] ?? '') !== String(nextCustom[ck] ?? '')) {
        customChangedKeys.push(ck);
      }
    }
    const recordActivityKeys = [...changedFields, ...customChangedKeys];
    if (recordActivityKeys.length > 0) {
      try {
        const { appendFieldChangeLogs } = require('../utils/recordActivityLogger');
        const ModuleDefinition = require('../models/ModuleDefinition');
        const rowPlain = row.toObject ? row.toObject() : row;
        const previousForLog = {};
        const updatedForLog = {};
        for (const k of changedFields) {
          previousForLog[k] = previousSnapshot[k];
          updatedForLog[k] = rowPlain[k];
        }
        for (const ck of customChangedKeys) {
          previousForLog[ck] = prevCustom[ck];
          updatedForLog[ck] = nextCustom[ck];
        }
        const moduleDef = await ModuleDefinition.findOne({
          organizationId: req.user.organizationId,
          key: 'cases'
        });
        await appendFieldChangeLogs({
          organizationId: req.user.organizationId,
          moduleKey: 'cases',
          recordId: req.params.id,
          authorId: req.user._id,
          previous: previousForLog,
          updated: updatedForLog,
          updateDataKeys: recordActivityKeys,
          fieldLabels: moduleDef && Array.isArray(moduleDef.fields) ? moduleDef.fields : undefined
        });
      } catch (logErr) {
        console.warn('Record activity log (case update) failed:', logErr?.message || logErr);
      }
    }

    await caseExecutionService.onCaseUpdated({
      caseRecord: row,
      actorId: req.user._id,
      previousState,
      changedFields
    });
    return res.json({
      success: true,
      data: await toPopulatedSafeObject(row),
      meta: {
        operation: 'update_case',
        changedFields
      }
    });
  } catch (error) {
    console.error('[caseController] updateCase error', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to update case'
    });
  }
};

exports.deleteCase = async (req, res) => {
  try {
    const caseIdValidation = validateCaseRecordId(req.params.id);
    if (!caseIdValidation.valid) {
      return res.status(400).json({ success: false, message: caseIdValidation.error });
    }

    const deletionService = require('../services/deletionService');
    const result = await deletionService.moveToTrash({
      moduleKey: 'cases',
      recordId: req.params.id,
      organizationId: req.user.organizationId,
      userId: req.user._id,
      appKey: 'HELPDESK',
      reason: req.body?.reason,
      cascadeConfirmed: !!req.body.cascadeConfirmed
    });

    if (!result.ok) {
      if (result.blocked) {
        return res.status(400).json({
          success: false,
          blocked: true,
          dependencies: result.dependencies,
          message: result.message
        });
      }
      const msg = result.message || '';
      if (/not found|access denied/i.test(msg)) {
        return res.status(404).json({ success: false, message: msg || 'Case not found' });
      }
      return res.status(400).json({ success: false, message: msg || 'Failed to delete case' });
    }

    return res.status(200).json({
      success: true,
      message: 'Case moved to trash',
      retentionExpiresAt: result.retentionExpiresAt
    });
  } catch (error) {
    console.error('[caseController] deleteCase error', error);
    return res.status(500).json({ success: false, message: 'Failed to delete case' });
  }
};

exports.updateCaseStatus = async (req, res) => {
  try {
    const caseIdValidation = validateCaseRecordId(req.params.id);
    if (!caseIdValidation.valid) {
      return res.status(400).json({ success: false, message: caseIdValidation.error });
    }

    const { status } = req.body || {};
    if (!status) {
      return res.status(400).json({ success: false, message: 'status is required' });
    }
    if (!isValidCaseStatus(status)) {
      return res.status(400).json({ success: false, message: 'Invalid status value' });
    }

    const row = await Case.findOne({
      _id: req.params.id,
      organizationId: req.user.organizationId,
      deletedAt: null
    });
    if (!row) {
      return res.status(404).json({ success: false, message: 'Case not found' });
    }

    if (!canTransitionCaseStatus(row.status, status)) {
      return res.status(400).json({
        success: false,
        message: `Invalid lifecycle transition from ${row.status} to ${status}`
      });
    }

    if ((status === 'Resolved' || status === 'Closed') && !String(req.body.resolutionSummary || row.resolutionSummary || '').trim()) {
      return res.status(400).json({
        success: false,
        message: 'resolutionSummary is required before resolving or closing a case'
      });
    }

    const fromStatus = row.status;
    row.status = status;
    row.currentSlaCycle = applyStatusToSlaCycle(row.currentSlaCycle?.toObject?.() || row.currentSlaCycle, status);
    row.currentSlaCycle = await applyCaseSlaLifecycle({
      organizationId: req.user.organizationId,
      caseRecord: row,
      cycle: row.currentSlaCycle,
      changes: { status, fromStatus },
      event: { type: 'field_change', field: 'status', fromValue: fromStatus, toValue: status },
      actorId: req.user._id
    });
    if (typeof req.body.resolutionSummary === 'string') {
      row.resolutionSummary = req.body.resolutionSummary.trim();
    }
    row.updatedBy = req.user._id;

    await closedRecordsService.applyLifecycleOnStatusChange('cases', row, {
      previousStatusValue: fromStatus,
      organizationId: req.user.organizationId,
      userId: req.user._id,
      appKey: 'HELPDESK'
    });

    row.activities.push({
      activityType: 'status_changed',
      message: `Status changed from ${fromStatus} to ${status}`,
      internal: true,
      metadata: { fromStatus, toStatus: status },
      actorId: req.user._id,
      actorName: getActorDisplayName(req.user),
      createdAt: new Date()
    });

    await row.save();
    await caseExecutionService.onCaseStatusChanged({
      caseRecord: row,
      actorId: req.user._id,
      fromStatus,
      toStatus: status
    });
    return res.json({
      success: true,
      data: await toPopulatedSafeObject(row),
      meta: {
        operation: 'update_case_status',
        fromStatus,
        toStatus: status
      }
    });
  } catch (error) {
    console.error('[caseController] updateCaseStatus error', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to update case status'
    });
  }
};

exports.bulkUpdateCases = async (req, res) => {
  try {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
    if (ids.length === 0) {
      return res.status(400).json({ success: false, message: 'ids is required' });
    }
    const normalizedIds = [...new Set(ids.map((id) => String(id || '').trim()).filter(Boolean))];
    if (normalizedIds.some((id) => !mongoose.Types.ObjectId.isValid(id))) {
      return res.status(400).json({ success: false, message: 'All ids must be valid case ids' });
    }

    const allowedBulkFields = new Set(['assignedTo', 'priority', 'status']);
    const incoming = req.body?.updates && typeof req.body.updates === 'object' ? req.body.updates : {};
    const updateKeys = Object.keys(incoming).filter((key) => allowedBulkFields.has(key));
    if (updateKeys.length === 0) {
      return res.status(400).json({ success: false, message: 'updates must include one of: assignedTo, priority, status' });
    }

    if (updateKeys.includes('priority') && !isAllowedTenantPicklistValue(incoming.priority)) {
      return res.status(400).json({ success: false, message: 'Invalid priority value' });
    }
    if (updateKeys.includes('status') && !isValidCaseStatus(incoming.status)) {
      return res.status(400).json({ success: false, message: 'Invalid status value' });
    }
    if (updateKeys.includes('assignedTo')) {
      const ownerExists = await ensureOwnerInOrg(incoming.assignedTo, req.user.organizationId);
      if (!ownerExists) {
        return res.status(400).json({
          success: false,
          message: 'assignedTo must be an active user in your organization'
        });
      }
    }

    const rows = await Case.find({
      _id: { $in: normalizedIds },
      organizationId: req.user.organizationId,
      deletedAt: null
    });
    if (rows.length === 0) {
      return res.status(404).json({ success: false, message: 'No cases found for provided ids' });
    }

    const results = {
      updated: 0,
      skipped: 0,
      skippedIds: []
    };
    const actorName = getActorDisplayName(req.user);

    for (const row of rows) {
      if (row.status === 'Closed' && updateKeys.some((key) => key !== 'status')) {
        results.skipped += 1;
        results.skippedIds.push(String(row._id));
        continue;
      }
      const fromStatus = row.status;
      let changed = false;

      if (updateKeys.includes('assignedTo') && String(row.assignedTo || '') !== String(incoming.assignedTo || '')) {
        row.assignedTo = incoming.assignedTo;
        changed = true;
      }
      if (updateKeys.includes('priority') && String(row.priority || '') !== String(incoming.priority || '')) {
        row.priority = incoming.priority;
        changed = true;
      }
      if (updateKeys.includes('status') && String(row.status || '') !== String(incoming.status || '')) {
        if (!canTransitionCaseStatus(row.status, incoming.status)) {
          results.skipped += 1;
          results.skippedIds.push(String(row._id));
          continue;
        }
        row.status = incoming.status;
        row.currentSlaCycle = applyStatusToSlaCycle(row.currentSlaCycle?.toObject?.() || row.currentSlaCycle, incoming.status);
        row.currentSlaCycle = await applyCaseSlaLifecycle({
          organizationId: req.user.organizationId,
          caseRecord: row,
          cycle: row.currentSlaCycle,
          changes: { status: incoming.status, fromStatus },
          event: { type: 'field_change', field: 'status', fromValue: fromStatus, toValue: incoming.status },
          actorId: req.user._id
        });
        row.activities.push({
          activityType: 'status_changed',
          message: `Status changed from ${fromStatus} to ${incoming.status}`,
          internal: true,
          metadata: { fromStatus, toStatus: incoming.status, source: 'bulk_update' },
          actorId: req.user._id,
          actorName,
          createdAt: new Date()
        });
        changed = true;
      }

      if (!changed) continue;
      row.updatedBy = req.user._id;
      await row.save();
      results.updated += 1;
    }

    return res.json({
      success: true,
      data: results,
      meta: {
        operation: 'bulk_update_cases',
        updatedFields: updateKeys
      }
    });
  } catch (error) {
    console.error('[caseController] bulkUpdateCases error', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to bulk update cases'
    });
  }
};

exports.reopenCase = async (req, res) => {
  try {
    const caseIdValidation = validateCaseRecordId(req.params.id);
    if (!caseIdValidation.valid) {
      return res.status(400).json({ success: false, message: caseIdValidation.error });
    }

    const row = await Case.findOne({
      _id: req.params.id,
      organizationId: req.user.organizationId,
      deletedAt: null
    });

    if (!row) {
      return res.status(404).json({ success: false, message: 'Case not found' });
    }

    const config = await closedRecordsService.getConfig('cases', {
      organizationId: req.user.organizationId
    });
    const isClosed = closedRecordsService.isLifecycleClosedSync(config, row);
    if (!isClosed) {
      return res.status(400).json({
        success: false,
        message: 'Only closed cases can be reopened'
      });
    }

    if (!config.reopenEnabled) {
      return res.status(400).json({
        success: false,
        message: 'Reopening is disabled for cases'
      });
    }

    const reopenTarget =
      closedRecordsService.getReopenStatusForValue(config, row.status) || 'In Progress';

    const reopenReasonValidation = normalizeOptionalText(req.body?.reopenReason, 1000);
    if (!reopenReasonValidation.valid) {
      return res.status(400).json({
        success: false,
        message: reopenReasonValidation.error
      });
    }
    if (!String(reopenReasonValidation.value || '').trim()) {
      return res.status(400).json({
        success: false,
        message: 'reopenReason is required to reopen a case'
      });
    }

    const previousStatus = row.status;
    const { previousCycle, nextCycle } = createReopenedSlaState(
      row.currentSlaCycle?.toObject?.() || row.currentSlaCycle,
      new Date()
    );
    row.slaCycles.push(previousCycle);
    row.currentSlaCycle = await reopenCaseSla({
      organizationId: req.user.organizationId,
      caseRecord: row,
      previousCycle,
      nextCycle,
      actorId: req.user._id
    });
    row.status = reopenTarget;
    row.lifecycleState = 'active';
    row.reopenedAt = new Date();
    row.reopenReason = reopenReasonValidation.value;
    row.reopenCount = (Number(row.reopenCount) || 0) + 1;
    row.updatedBy = req.user._id;

    row.activities.push({
      activityType: 'case_reopened',
      message: `Case reopened and moved to ${reopenTarget}`,
      internal: true,
      metadata: {
        previousCycleNo: previousCycle.cycleNo,
        newCycleNo: row.currentSlaCycle.cycleNo,
        reopenReason: reopenReasonValidation.value,
        previousStatus,
        reopenStatus: reopenTarget
      },
      actorId: req.user._id,
      actorName: getActorDisplayName(req.user),
      createdAt: new Date()
    });

    await row.save();

    const { emit } = require('../services/domainEvents');
    emit({
      entityType: 'cases',
      entityId: row._id,
      eventType: 'cases.reopened',
      previousState: { status: previousStatus, lifecycleState: 'closed' },
      currentState: { status: reopenTarget, lifecycleState: 'active' },
      changedFields: ['status', 'lifecycleState'],
      appKey: 'HELPDESK',
      triggeredBy: req.user._id,
      organizationId: req.user.organizationId,
      assignedTo: row.assignedTo
    });

    await caseExecutionService.onCaseReopened({
      caseRecord: row,
      actorId: req.user._id,
      previousCycleNo: previousCycle.cycleNo,
      newCycleNo: row.currentSlaCycle.cycleNo
    });
    return res.json({
      success: true,
      data: await toPopulatedSafeObject(row),
      meta: {
        operation: 'reopen_case'
      }
    });
  } catch (error) {
    console.error('[caseController] reopenCase error', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to reopen case'
    });
  }
};

exports.addCaseActivity = async (req, res) => {
  try {
    const caseIdValidation = validateCaseRecordId(req.params.id);
    if (!caseIdValidation.valid) {
      return res.status(400).json({ success: false, message: caseIdValidation.error });
    }

    const { activityType, message, channel, internal = true, metadata = {} } = req.body || {};
    if (!activityType || !String(activityType).trim()) {
      return res.status(400).json({ success: false, message: 'activityType is required' });
    }

    const row = await Case.findOne({
      _id: req.params.id,
      organizationId: req.user.organizationId,
      deletedAt: null
    });
    if (!row) {
      return res.status(404).json({ success: false, message: 'Case not found' });
    }

    row.activities.push({
      activityType: String(activityType).trim(),
      message: message ? String(message).trim() : '',
      channel,
      internal: Boolean(internal),
      metadata: metadata && typeof metadata === 'object' ? metadata : {},
      actorId: req.user._id,
      actorName: getActorDisplayName(req.user),
      createdAt: new Date()
    });

    const { slaMarked: responseMarked, statusResult } = await applyCaseActivitySideEffects(row, {
      activityType: String(activityType).trim(),
      internal: Boolean(internal),
      actorId: req.user._id,
      actorName: getActorDisplayName(req.user),
      channel: channel || row.channel
    });

    if (responseMarked) {
      row.activities.push({
        activityType: 'sla_response_met',
        message: 'First response SLA met',
        internal: true,
        metadata: { responseMetAt: row.currentSlaCycle.responseMetAt },
        actorId: req.user._id,
        actorName: getActorDisplayName(req.user),
        createdAt: new Date()
      });
    }

    row.updatedBy = req.user._id;
    await row.save();

    if (statusResult?.changed) {
      await caseExecutionService.onCaseStatusChanged({
        caseRecord: row,
        actorId: req.user._id,
        fromStatus: statusResult.fromStatus,
        toStatus: statusResult.toStatus
      });
    }

    await caseExecutionService.onCaseActivityLogged({
      caseRecord: row,
      actorId: req.user._id,
      activityType: String(activityType).trim()
    });

    const lastActivity = row.activities[row.activities.length - 1];
    const { notifyPortalCaseCustomerActivity } = require('../services/portalCaseNotificationService');
    await notifyPortalCaseCustomerActivity(row, lastActivity, { actorId: req.user._id });

    return res.status(201).json({
      success: true,
      data: await toPopulatedSafeObject(row),
      meta: {
        operation: 'add_case_activity',
        activityType: String(activityType).trim()
      }
    });
  } catch (error) {
    console.error('[caseController] addCaseActivity error', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to add case activity'
    });
  }
};

exports.getCaseAnalyticsSummary = async (req, res) => {
  try {
    const from = req.query.from ? new Date(req.query.from) : null;
    const to = req.query.to ? new Date(req.query.to) : null;
    if ((from && Number.isNaN(from.getTime())) || (to && Number.isNaN(to.getTime()))) {
      return res.status(400).json({ success: false, message: 'Invalid from/to date filter' });
    }
    if (from && to && from > to) {
      return res.status(400).json({ success: false, message: 'from must be earlier than to' });
    }

    const baseQuery = {
      organizationId: req.user.organizationId,
      deletedAt: null
    };
    if (from || to) {
      baseQuery.createdAt = {};
      if (from) baseQuery.createdAt.$gte = from;
      if (to) baseQuery.createdAt.$lte = to;
    }

    const [cases, statusCounts, ownerLoads] = await Promise.all([
      Case.find(baseQuery)
        .select('status createdAt activities currentSlaCycle slaCycles assignedTo')
        .lean(),
      Case.aggregate([
        { $match: baseQuery },
        { $group: { _id: '$status', count: { $sum: 1 } } }
      ]),
      Case.aggregate([
        {
          $match: {
            ...baseQuery,
            status: { $nin: ['Resolved', 'Closed'] }
          }
        },
        { $group: { _id: '$assignedTo', openCases: { $sum: 1 } } },
        { $sort: { openCases: -1 } },
        { $limit: 20 }
      ])
    ]);

    const statusMap = Object.fromEntries(statusCounts.map((row) => [row._id, row.count]));
    const totals = {
      totalCases: cases.length,
      openCases: (statusMap.New || 0) + (statusMap.Assigned || 0) + (statusMap['In Progress'] || 0) + (statusMap['On Hold'] || 0) + (statusMap['Waiting for Customer'] || 0),
      closedCases: (statusMap.Resolved || 0) + (statusMap.Closed || 0),
      reopenCount: cases.filter((row) => Array.isArray(row.slaCycles) && row.slaCycles.length > 0).length
    };

    const resolution = computeResolutionMetrics(cases);
    const response = computeResponseMetrics(cases);

    return res.json({
      success: true,
      data: {
        totals,
        resolution,
        response,
        statusBreakdown: statusMap,
        workloadByOwner: ownerLoads.map((row) => ({
          assignedTo: row._id,
          openCases: row.openCases
        }))
      },
      meta: {
        operation: 'case_analytics_summary',
        from: from ? from.toISOString() : null,
        to: to ? to.toISOString() : null
      }
    });
  } catch (error) {
    console.error('[caseController] getCaseAnalyticsSummary error', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch case analytics summary'
    });
  }
};

exports.getCaseAnalyticsTrends = async (req, res) => {
  try {
    const now = new Date();
    const defaultFrom = new Date(now.getTime() - (29 * 24 * 60 * 60 * 1000));
    const from = req.query.from ? new Date(req.query.from) : defaultFrom;
    const to = req.query.to ? new Date(req.query.to) : now;
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
      return res.status(400).json({ success: false, message: 'Invalid from/to date filter' });
    }
    if (from > to) {
      return res.status(400).json({ success: false, message: 'from must be earlier than to' });
    }

    const days = Math.ceil((to.getTime() - from.getTime()) / (24 * 60 * 60 * 1000)) + 1;
    if (days > 180) {
      return res.status(400).json({ success: false, message: 'Date range too large. Max 180 days.' });
    }

    const rows = await Case.find({
      organizationId: req.user.organizationId,
      deletedAt: null,
      createdAt: { $lte: to },
      $or: [
        { createdAt: { $gte: from } },
        { 'currentSlaCycle.stoppedAt': { $gte: from, $lte: to } },
        { slaCycles: { $elemMatch: { stoppedAt: { $gte: from, $lte: to } } } }
      ]
    })
      .select('createdAt currentSlaCycle slaCycles')
      .lean();

    const points = computeDailyTrends(rows, { from, to });

    return res.json({
      success: true,
      data: {
        granularity: 'day',
        points
      },
      meta: {
        operation: 'case_analytics_trends',
        from: from.toISOString(),
        to: to.toISOString(),
        days
      }
    });
  } catch (error) {
    console.error('[caseController] getCaseAnalyticsTrends error', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch case analytics trends'
    });
  }
};

exports.getCaseAnalyticsOwners = async (req, res) => {
  try {
    const now = new Date();
    const defaultFrom = new Date(now.getTime() - (29 * 24 * 60 * 60 * 1000));
    const from = req.query.from ? new Date(req.query.from) : defaultFrom;
    const to = req.query.to ? new Date(req.query.to) : now;
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
      return res.status(400).json({ success: false, message: 'Invalid from/to date filter' });
    }
    if (from > to) {
      return res.status(400).json({ success: false, message: 'from must be earlier than to' });
    }
    const days = Math.ceil((to.getTime() - from.getTime()) / (24 * 60 * 60 * 1000)) + 1;
    if (days > 180) {
      return res.status(400).json({ success: false, message: 'Date range too large. Max 180 days.' });
    }

    const rows = await Case.find({
      organizationId: req.user.organizationId,
      deletedAt: null,
      createdAt: { $gte: from, $lte: to },
      assignedTo: { $ne: null }
    })
      .select('assignedTo status currentSlaCycle slaCycles')
      .lean();

    const metrics = computeOwnerPerformance(rows)
      .sort((a, b) => b.totalCases - a.totalCases)
      .slice(0, 50);

    const ownerIds = metrics
      .map((row) => row.assignedTo)
      .filter((id) => mongoose.Types.ObjectId.isValid(id));
    const owners = await User.find({
      _id: { $in: ownerIds },
      organizationId: req.user.organizationId
    })
      .select('_id firstName lastName email')
      .lean();
    const ownerMap = new Map(owners.map((row) => [String(row._id), row]));

    const data = metrics.map((row) => {
      const owner = ownerMap.get(String(row.assignedTo));
      return {
        ...row,
        owner: owner
          ? {
              id: owner._id,
              firstName: owner.firstName || '',
              lastName: owner.lastName || '',
              email: owner.email || ''
            }
          : null
      };
    });

    return res.json({
      success: true,
      data,
      meta: {
        operation: 'case_analytics_owners',
        from: from.toISOString(),
        to: to.toISOString(),
        days,
        ownerCount: data.length
      }
    });
  } catch (error) {
    console.error('[caseController] getCaseAnalyticsOwners error', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch case owner analytics'
    });
  }
};

exports.getCaseAnalyticsDistribution = async (req, res) => {
  try {
    const now = new Date();
    const defaultFrom = new Date(now.getTime() - (29 * 24 * 60 * 60 * 1000));
    const from = req.query.from ? new Date(req.query.from) : defaultFrom;
    const to = req.query.to ? new Date(req.query.to) : now;
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
      return res.status(400).json({ success: false, message: 'Invalid from/to date filter' });
    }
    if (from > to) {
      return res.status(400).json({ success: false, message: 'from must be earlier than to' });
    }
    const days = Math.ceil((to.getTime() - from.getTime()) / (24 * 60 * 60 * 1000)) + 1;
    if (days > 180) {
      return res.status(400).json({ success: false, message: 'Date range too large. Max 180 days.' });
    }

    const rows = await Case.find({
      organizationId: req.user.organizationId,
      deletedAt: null,
      createdAt: { $gte: from, $lte: to }
    })
      .select('priority channel caseType currentSlaCycle slaCycles')
      .lean();

    const byPriority = computeSegmentPerformance(rows, 'priority')
      .sort((a, b) => b.totalCases - a.totalCases);
    const byChannel = computeSegmentPerformance(rows, 'channel')
      .sort((a, b) => b.totalCases - a.totalCases);
    const byCaseType = computeSegmentPerformance(rows, 'caseType')
      .sort((a, b) => b.totalCases - a.totalCases);

    return res.json({
      success: true,
      data: {
        byPriority,
        byChannel,
        byCaseType
      },
      meta: {
        operation: 'case_analytics_distribution',
        from: from.toISOString(),
        to: to.toISOString(),
        days
      }
    });
  } catch (error) {
    console.error('[caseController] getCaseAnalyticsDistribution error', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch case analytics distribution'
    });
  }
};

exports.getCaseAuditExport = async (req, res) => {
  try {
    const from = req.query.from ? new Date(req.query.from) : null;
    const to = req.query.to ? new Date(req.query.to) : null;
    if ((from && Number.isNaN(from.getTime())) || (to && Number.isNaN(to.getTime()))) {
      return res.status(400).json({ success: false, message: 'Invalid from/to date filter' });
    }
    if (from && to && from > to) {
      return res.status(400).json({ success: false, message: 'from must be earlier than to' });
    }

    const baseQuery = {
      organizationId: req.user.organizationId,
      deletedAt: null
    };
    if (from || to) {
      baseQuery.updatedAt = {};
      if (from) baseQuery.updatedAt.$gte = from;
      if (to) baseQuery.updatedAt.$lte = to;
    }

    const rows = await Case.find(baseQuery)
      .select('caseId title status priority assignedTo currentSlaCycle slaCycles activities updatedAt')
      .lean();

    const data = rows.map((row) => {
      const activities = Array.isArray(row.activities) ? row.activities : [];
      const assignmentEvents = activities.filter((a) => String(a?.activityType || '').startsWith('assignment_'));
      const slaEvents = activities.filter((a) => String(a?.activityType || '').startsWith('sla_'));
      const timeline = activities.map((a) => ({
        type: a.activityType || null,
        message: a.message || null,
        internal: Boolean(a.internal),
        createdAt: a.createdAt || null,
        actorId: a.actorId || null,
        actorName: a.actorName || null,
        metadata: a.metadata || {}
      }));
      return {
        caseId: row.caseId,
        title: row.title,
        status: row.status,
        priority: row.priority,
        assignedTo: row.assignedTo || null,
        updatedAt: row.updatedAt || null,
        currentSlaCycle: row.currentSlaCycle || null,
        historicalSlaCycles: Array.isArray(row.slaCycles) ? row.slaCycles : [],
        assignmentEvents,
        slaEvents,
        timeline
      };
    });

    return res.json({
      success: true,
      data,
      meta: {
        operation: 'case_audit_export',
        exportedAt: new Date().toISOString(),
        from: from ? from.toISOString() : null,
        to: to ? to.toISOString() : null,
        totalCases: data.length
      }
    });
  } catch (error) {
    console.error('[caseController] getCaseAuditExport error', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to export case audit data'
    });
  }
};

exports.ingestCaseChannelInteraction = async (req, res) => {
  try {
    const {
      channel,
      caseId,
      externalReference,
      subject,
      message,
      contactId,
      organizationRefId,
      metadata
    } = req.body || {};

    if (!channel || !CASE_CHANNELS.includes(channel)) {
      return res.status(400).json({ success: false, message: 'Valid channel is required' });
    }
    if (channel === 'Email') {
      return res.status(400).json({
        success: false,
        message: 'Use inbound email webhook for Email channel ingestion'
      });
    }
    if (!externalReference || !String(externalReference).trim()) {
      return res.status(400).json({ success: false, message: 'externalReference is required' });
    }
    if (!isValidOptionalObjectId(contactId) || !isValidOptionalObjectId(organizationRefId)) {
      return res.status(400).json({ success: false, message: 'Invalid contactId or organizationRefId' });
    }

    const result = await handleChannelInteractionForHelpdesk({
      organizationId: req.user.organizationId,
      actorId: req.user._id,
      channel,
      explicitCaseId: caseId || null,
      externalReference: String(externalReference).trim(),
      subject: subject ? String(subject).trim() : '',
      message: message ? String(message).trim() : '',
      links: {
        contactId: contactId || null,
        organizationRefId: organizationRefId || null
      },
      metadata: metadata && typeof metadata === 'object' ? metadata : {}
    });

    return res.status(201).json({
      success: true,
      data: toSafeObject(result.caseRecord),
      meta: {
        operation: 'ingest_case_channel_interaction',
        channel,
        action: result.action
      }
    });
  } catch (error) {
    console.error('[caseController] ingestCaseChannelInteraction error', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to ingest channel interaction'
    });
  }
};

exports.getCaseLiveChatSession = async (req, res) => {
  try {
    const caseIdValidation = validateCaseRecordId(req.params.id);
    if (!caseIdValidation.valid) {
      return res.status(400).json({ success: false, message: caseIdValidation.error });
    }

    const row = await Case.findOne({
      _id: req.params.id,
      organizationId: req.user.organizationId,
      deletedAt: null,
    }).lean();

    if (!row) {
      return res.status(404).json({ success: false, message: 'Case not found' });
    }

    const summary = await getLiveChatSummaryForCase({
      organizationId: req.user.organizationId,
      caseRecord: row,
    });

    return res.json({ success: true, data: summary ?? null });
  } catch (error) {
    console.error('[caseController] getCaseLiveChatSession error', error);
    return res.status(500).json({ success: false, message: 'Failed to load live chat session summary' });
  }
};

exports.getCasesListMeta = async (req, res) => {
  try {
    const query = buildCasesListQuery(req);
    const meta = await fetchListMeta(Case, query);
    sendListMetaResponse(res, meta);
  } catch (error) {
    const statusCode = error.statusCode || 500;
    console.error('[caseController.getCasesListMeta] error', error);
    res.status(statusCode).json({
      success: false,
      message: error.message || 'Failed to fetch cases list meta',
    });
  }
};

const CASE_EXPORT_MAX_ROWS = 10000;

function stringifyCasesCsv(data, headers) {
  const escapeValue = (value) => {
    if (value === null || value === undefined) return '';
    const str = String(value);
    if (str.includes(',') || str.includes('"') || str.includes('\n')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const headerRow = headers.map(escapeValue).join(',');
  const dataRows = data.map((row) => headers.map((header) => escapeValue(row[header])).join(','));
  return [headerRow, ...dataRows].join('\n');
}

function formatExportPersonName(person) {
  if (!person || typeof person !== 'object') return '';
  const first = person.first_name || person.firstName || '';
  const last = person.last_name || person.lastName || '';
  return `${first} ${last}`.trim() || person.name || person.email || '';
}

function normalizeExportIds(values) {
  if (!Array.isArray(values)) return [];
  const ids = [];
  const seen = new Set();
  for (const raw of values) {
    const id = raw && typeof raw === 'object' ? raw._id || raw.id : raw;
    if (!id || !mongoose.Types.ObjectId.isValid(id)) continue;
    const key = String(id);
    if (seen.has(key)) continue;
    seen.add(key);
    ids.push(key);
  }
  return ids;
}

function andCasesQuery(query, clause) {
  if (!query || Object.keys(query).length === 0) return clause;
  return { $and: [query, clause] };
}

// @desc    Export cases to CSV
// @route   POST /api/helpdesk/cases/export
// @access  Private
exports.exportCases = async (req, res) => {
  try {
    let query;
    try {
      query = buildCasesListQuery(req);
    } catch (error) {
      const statusCode = error.statusCode || 500;
      return res.status(statusCode).json({
        success: false,
        message: error.message || 'Failed to export cases'
      });
    }

    const mode = req.body?.mode === 'all' ? 'all' : 'page';
    const ids = normalizeExportIds(req.body?.ids);
    const excludedIds = normalizeExportIds(req.body?.excludedIds);

    if (mode !== 'all') {
      if (ids.length === 0) {
        return res.status(400).json({
          success: false,
          message: 'No cases selected for export'
        });
      }
      query = andCasesQuery(query, { _id: { $in: ids } });
    } else if (excludedIds.length > 0) {
      query = andCasesQuery(query, { _id: { $nin: excludedIds } });
    }

    const rows = await Case.find(query)
      .sort({ createdAt: -1 })
      .limit(CASE_EXPORT_MAX_ROWS)
      .lean();

    await Case.populate(rows, [
      { path: 'assignedTo', select: 'firstName lastName email username' },
      { path: 'contactId', select: 'first_name last_name name email' },
      { path: 'organizationRefId', select: 'name' }
    ]);

    const headers = [
      'case_id',
      'title',
      'status',
      'priority',
      'case_type',
      'channel',
      'contact_name',
      'contact_email',
      'requester_email',
      'organization',
      'assigned_to',
      'created_at',
      'updated_at'
    ];

    const data = rows.map((row) => ({
      case_id: row.caseId || '',
      title: row.title || '',
      status: row.status || '',
      priority: row.priority || '',
      case_type: row.caseType || '',
      channel: row.channel || '',
      contact_name: formatExportPersonName(row.contactId),
      contact_email: row.contactId?.email || '',
      requester_email: row.requesterEmail || '',
      organization: row.organizationRefId?.name || '',
      assigned_to: formatExportPersonName(row.assignedTo),
      created_at: row.createdAt ? new Date(row.createdAt).toISOString() : '',
      updated_at: row.updatedAt ? new Date(row.updatedAt).toISOString() : ''
    }));

    const csv = stringifyCasesCsv(data, headers);
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="cases_${Date.now()}.csv"`);
    return res.status(200).send(csv);
  } catch (error) {
    console.error('[caseController] exportCases error', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to export cases'
    });
  }
};

exports.getCaseRecordMeta = async (req, res) => {
  try {
    const caseIdValidation = validateCaseRecordId(req.params.id);
    if (!caseIdValidation.valid) {
      return res.status(400).json({ success: false, message: caseIdValidation.error });
    }

    const { fetchRecordUpdatedAtMeta, sendRecordMetaResponse } = require('../utils/recordMetaService');
    const meta = await fetchRecordUpdatedAtMeta(Case, {
      organizationId: req.user.organizationId,
      recordId: req.params.id,
    });
    sendRecordMetaResponse(res, meta);
  } catch (error) {
    console.error('[caseController.getCaseRecordMeta] error', error);
    res.status(500).json({ success: false, message: 'Failed to fetch case record meta' });
  }
};

