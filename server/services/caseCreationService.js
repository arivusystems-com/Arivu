const mongoose = require('mongoose');
const Case = require('../models/Case');
const User = require('../models/User');
const TenantAppConfiguration = require('../models/TenantAppConfiguration');
const { extractCustomFields } = require('../utils/customFieldsExtractor');
const { normalizeRelatedItemIds, normalizeOptionalText } = require('../utils/caseApiValidators');
const { stripClientSource, assignResolvedSource } = require('./sourceResolver');
const {
  isValidCaseStatus,
  createInitialSlaCycle,
  applyStatusToSlaCycle,
} = require('./caseLifecycleService');
const { finalizeCaseSlaOnCreate } = require('./sla/slaCaseBridgeService');

function getActorDisplayName(user) {
  if (!user) return 'System';
  const fullName = [user.firstName, user.lastName].filter(Boolean).join(' ').trim();
  return fullName || user.username || user.email || 'System';
}

/**
 * "Contact Id" / "contactid" / "ContactId" → `contactid` (matches ModuleDefinition label-style keys).
 */
function looseCaseFieldName(key) {
  return String(key || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

const CASE_REF_LOOSE_TO_CANONICAL = {
  contactid: 'contactId',
  organizationrefid: 'organizationRefId',
  assignedto: 'assignedTo'
};

/**
 * Module definitions / UIs may send `contactid`, "Contact Id", etc.; Case schema uses `contactId`.
 * Without this, extractCustomFields routes the wrong key into `customFields` and `contactId` stays null.
 */
function normalizeCaseRequestBody(body) {
  if (!body || typeof body !== 'object') return;
  const keys = Object.keys(body);
  for (const k of keys) {
    if (!Object.prototype.hasOwnProperty.call(body, k)) continue;
    const loose = looseCaseFieldName(k);
    const canonical = CASE_REF_LOOSE_TO_CANONICAL[loose];
    if (!canonical) continue;
    if (k === canonical) continue;
    if (!Object.prototype.hasOwnProperty.call(body, canonical) || body[canonical] == null || body[canonical] === '') {
      body[canonical] = body[k];
    }
    delete body[k];
  }
}

async function ensureOwnerInOrg(assignedTo, organizationId) {
  if (!assignedTo || !mongoose.Types.ObjectId.isValid(assignedTo)) return false;
  const user = await User.findOne({ _id: assignedTo, organizationId }).select('_id').lean();
  return Boolean(user);
}

function isValidOptionalObjectId(value) {
  return value == null || value === '' || mongoose.Types.ObjectId.isValid(value);
}

function isAllowedEnumValue(value, allowed) {
  return value == null || value === '' || allowed.includes(value);
}

function isAllowedTenantPicklistValue(value) {
  if (value == null || value === '') return true;
  return typeof value === 'string' && value.trim().length > 0;
}

async function loadChannelDefaults(organizationId, channel) {
  if (!channel) return {};
  const config = await TenantAppConfiguration.findOne({
    organizationId,
    appKey: 'HELPDESK'
  })
    .select('settings.helpdeskExecution.channelRules settings.channelRules')
    .lean();
  const channelRules =
    config?.settings?.helpdeskExecution?.channelRules ||
    config?.settings?.channelRules ||
    {};
  const rule = channelRules[channel] || channelRules[String(channel).toLowerCase()] || {};
  return {
    defaultCaseType: rule.defaultCaseType || null,
    defaultPriority: rule.defaultPriority || null
  };
}

function trimmedOrNull(value) {
  return value ? String(value).trim() : null;
}

/**
 * Validate case create input and build the document payload (without `caseId`).
 * Shared by the Cases API and CSV import so both enforce identical rules.
 *
 * @param {object} params
 * @param {import('mongoose').Types.ObjectId|string} params.organizationId
 * @param {{ _id: unknown, firstName?: string, lastName?: string, username?: string, email?: string }} params.actor
 * @param {object} params.input raw create body; normalized in place
 * @param {'ui'|'import'} params.source
 * @returns {Promise<{ payload?: object, error?: string }>}
 */
async function prepareCaseCreate({ organizationId, actor, input, source }) {
  stripClientSource(input);
  normalizeCaseRequestBody(input);
  const {
    title,
    description,
    caseType,
    priority,
    status,
    severity,
    impact,
    tags,
    contactId,
    organizationRefId,
    requesterEmail,
    requesterPhone,
    preferredLanguage,
    customerTier,
    vipCustomer,
    assignedTo,
    channel,
    relatedItemIds,
    serialNumber,
    warrantyStatus,
    amcStatus,
    productVersion,
    environment,
    caseNotes,
    resolutionSummary,
    rootCause,
    resolutionCode,
    closureNotes,
    customerConfirmation,
    preferredReplyChannel,
    ccEmails,
    team,
    queue,
    escalationLevel,
    watchers,
    siteVisitRequired,
    technicianId,
    visitDate,
    visitStatus,
    replacementRequired
  } = input || {};

  const resolvedChannel = channel || 'Internal';
  const channelDefaults = await loadChannelDefaults(organizationId, resolvedChannel);
  const resolvedCaseType = caseType || channelDefaults.defaultCaseType || 'Support Ticket';
  const resolvedPriority = priority || channelDefaults.defaultPriority || 'Medium';

  if (!title || !String(title).trim()) {
    return { error: 'title is required' };
  }
  if (!isAllowedTenantPicklistValue(resolvedCaseType)) {
    return { error: 'Invalid caseType value' };
  }
  if (!isAllowedTenantPicklistValue(resolvedPriority)) {
    return { error: 'Invalid priority value' };
  }
  if (!isAllowedTenantPicklistValue(resolvedChannel)) {
    return { error: 'Invalid channel value' };
  }
  if (!isValidOptionalObjectId(contactId) || !isValidOptionalObjectId(organizationRefId)) {
    return { error: 'Invalid contactId or organizationRefId' };
  }
  const relatedItemsValidation = normalizeRelatedItemIds(relatedItemIds);
  if (!relatedItemsValidation.valid) {
    return { error: relatedItemsValidation.error };
  }
  const notesValidation = normalizeOptionalText(caseNotes, 4000);
  if (!notesValidation.valid) {
    return { error: notesValidation.error };
  }
  const descValidation = normalizeOptionalText(description, 20000);
  if (!descValidation.valid) {
    return { error: descValidation.error };
  }
  const resolutionValidation = normalizeOptionalText(resolutionSummary, 4000);
  if (!resolutionValidation.valid) {
    return { error: resolutionValidation.error };
  }

  const tagsNormalized = Array.isArray(tags)
    ? [...new Set(tags.map((t) => String(t || '').trim()).filter(Boolean))].slice(0, 50)
    : [];
  const ccNormalized = Array.isArray(ccEmails)
    ? [...new Set(ccEmails.map((t) => String(t || '').trim()).filter(Boolean))].slice(0, 50)
    : [];

  const resolvedAssignedTo = assignedTo || actor._id;
  if (!(await ensureOwnerInOrg(resolvedAssignedTo, organizationId))) {
    return { error: 'assignedTo must be an active user in your organization' };
  }

  if (status && !isValidCaseStatus(status)) {
    return { error: 'Invalid status value' };
  }
  const normalizedStatus = status || 'New';
  if ((normalizedStatus === 'Resolved' || normalizedStatus === 'Closed') && !String(resolutionSummary || '').trim()) {
    return { error: 'resolutionSummary is required when creating a Resolved or Closed case' };
  }

  const now = new Date();
  const adjustedCycle = applyStatusToSlaCycle(createInitialSlaCycle(1, now), normalizedStatus);
  const { customFieldsSet } = extractCustomFields(input, Case);

  const payload = {
    organizationId,
    title: String(title).trim(),
    description: descValidation.value,
    caseType: resolvedCaseType,
    priority: resolvedPriority,
    status: normalizedStatus,
    severity: trimmedOrNull(severity),
    impact: trimmedOrNull(impact),
    tags: tagsNormalized,
    contactId: contactId || null,
    organizationRefId: organizationRefId || null,
    requesterEmail: trimmedOrNull(requesterEmail),
    requesterPhone: trimmedOrNull(requesterPhone),
    preferredLanguage: trimmedOrNull(preferredLanguage),
    customerTier: trimmedOrNull(customerTier),
    vipCustomer: Boolean(vipCustomer),
    assignedTo: resolvedAssignedTo,
    team: trimmedOrNull(team),
    queue: trimmedOrNull(queue),
    escalationLevel: trimmedOrNull(escalationLevel),
    watchers: Array.isArray(watchers) ? watchers.filter((id) => mongoose.Types.ObjectId.isValid(id)) : [],
    channel: resolvedChannel,
    relatedItemIds: relatedItemsValidation.ids,
    serialNumber: trimmedOrNull(serialNumber),
    warrantyStatus: trimmedOrNull(warrantyStatus),
    amcStatus: trimmedOrNull(amcStatus),
    productVersion: trimmedOrNull(productVersion),
    environment: trimmedOrNull(environment),
    caseNotes: notesValidation.value,
    resolutionSummary: resolutionValidation.value,
    rootCause: trimmedOrNull(rootCause),
    resolutionCode: trimmedOrNull(resolutionCode),
    closureNotes: trimmedOrNull(closureNotes),
    customerConfirmation: Boolean(customerConfirmation),
    preferredReplyChannel: trimmedOrNull(preferredReplyChannel),
    ccEmails: ccNormalized,
    siteVisitRequired: Boolean(siteVisitRequired),
    technicianId: mongoose.Types.ObjectId.isValid(technicianId) ? technicianId : null,
    visitDate: visitDate ? new Date(visitDate) : null,
    visitStatus: trimmedOrNull(visitStatus),
    replacementRequired: Boolean(replacementRequired),
    currentSlaCycle: adjustedCycle,
    activities: [
      {
        activityType: 'case_created',
        message: 'Case created',
        internal: true,
        metadata: source === 'import' ? { source: 'import' } : {},
        actorId: actor._id,
        actorName: getActorDisplayName(actor),
        createdAt: now
      }
    ],
    ...(Object.keys(customFieldsSet).length > 0 && { customFields: customFieldsSet }),
    createdBy: actor._id,
    updatedBy: actor._id
  };

  assignResolvedSource(payload, source);
  return { payload };
}

/**
 * Allocate the case number, persist, and apply SLA targets.
 * Callers own post-create side effects (assignment rules, notifications).
 */
async function persistNewCase({ organizationId, payload, caseId, actorId }) {
  let resolvedCaseId = caseId ? String(caseId).trim() : '';
  if (!resolvedCaseId) {
    const { allocateRequired } = require('./moduleNumberingService');
    resolvedCaseId = await allocateRequired({ organizationId, moduleKey: 'cases', at: new Date() });
  }

  const created = await Case.create({ ...payload, caseId: resolvedCaseId });
  created.currentSlaCycle = await finalizeCaseSlaOnCreate({
    organizationId,
    caseRecord: created,
    actorId
  });
  await created.save();
  return created;
}

module.exports = {
  CASE_REF_LOOSE_TO_CANONICAL,
  looseCaseFieldName,
  normalizeCaseRequestBody,
  getActorDisplayName,
  ensureOwnerInOrg,
  isValidOptionalObjectId,
  isAllowedEnumValue,
  isAllowedTenantPicklistValue,
  loadChannelDefaults,
  prepareCaseCreate,
  persistNewCase,
};
