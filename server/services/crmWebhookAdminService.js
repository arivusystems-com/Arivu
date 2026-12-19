'use strict';

const IncomingWebhook = require('../models/IncomingWebhook');
const OutgoingWebhook = require('../models/OutgoingWebhook');
const WebhookDelivery = require('../models/WebhookDelivery');
const { encryptTenantSecret } = require('../utils/tenantSecretCrypto');
const {
  CRM_WEBHOOK_MODULES,
  INCOMING_ACTIONS,
  isSupportedModuleKey,
  defaultEventsForModule
} = require('../constants/crmWebhookModules');
const {
  buildWebhookKey,
  generateWebhookSecret,
  assertOutboundUrl,
  buildIncomingWebhookUrl,
  sanitizeFieldMappings,
  isSafeFieldName
} = require('../utils/crmWebhookUtils');
const { loadModuleFields } = require('./import/importImportableFieldsService');

function orgId(req) {
  return req.user.organizationId;
}

function serializeIncoming(doc, req, extras = {}) {
  const obj = doc.toObject ? doc.toObject() : { ...doc };
  delete obj.secretHash;
  return {
    ...obj,
    webhookUrl: buildIncomingWebhookUrl(obj.webhookKey, req),
    secretConfigured: true,
    ...extras
  };
}

function serializeOutgoing(doc, extras = {}) {
  const obj = doc.toObject ? doc.toObject() : { ...doc };
  delete obj.secretEnc;
  return {
    ...obj,
    secretConfigured: true,
    ...extras
  };
}

async function listIncoming(req) {
  const rows = await IncomingWebhook.find({ organizationId: orgId(req) }).sort({ updatedAt: -1 });
  return rows.map((row) => serializeIncoming(row, req));
}

async function createIncoming(req) {
  const name = String(req.body?.name || '').trim();
  const moduleKey = String(req.body?.moduleKey || '').trim().toLowerCase();
  const action = String(req.body?.action || 'create').trim().toLowerCase();
  if (!name) throw Object.assign(new Error('Name is required'), { status: 400 });
  if (!isSupportedModuleKey(moduleKey)) {
    throw Object.assign(new Error('Unsupported module'), { status: 400 });
  }
  if (!INCOMING_ACTIONS.includes(action)) {
    throw Object.assign(new Error('Unsupported action'), { status: 400 });
  }
  const matchField = String(req.body?.matchField || 'email').trim();
  if (action !== 'create' && !isSafeFieldName(matchField)) {
    throw Object.assign(new Error('Match field is invalid'), { status: 400 });
  }

  const { plaintext, secretHash } = await generateWebhookSecret();
  const doc = await IncomingWebhook.create({
    organizationId: orgId(req),
    name,
    description: String(req.body?.description || '').trim(),
    enabled: req.body?.enabled !== false,
    moduleKey,
    action,
    matchField,
    fieldMappings: sanitizeFieldMappings(req.body?.fieldMappings),
    webhookKey: buildWebhookKey(orgId(req)),
    secretHash,
    allowedIps: Array.isArray(req.body?.allowedIps)
      ? req.body.allowedIps.map((ip) => String(ip).trim()).filter(Boolean)
      : [],
    ownerUserId: req.user._id,
    createdBy: req.user._id
  });
  return serializeIncoming(doc, req, { webhookSecret: plaintext });
}

async function updateIncoming(req) {
  const doc = await IncomingWebhook.findOne({ _id: req.params.id, organizationId: orgId(req) });
  if (!doc) throw Object.assign(new Error('Webhook not found'), { status: 404 });

  if (req.body?.name != null) doc.name = String(req.body.name).trim();
  if (req.body?.description != null) doc.description = String(req.body.description).trim();
  if (req.body?.enabled != null) doc.enabled = Boolean(req.body.enabled);
  if (req.body?.moduleKey != null) {
    const moduleKey = String(req.body.moduleKey).trim().toLowerCase();
    if (!isSupportedModuleKey(moduleKey)) {
      throw Object.assign(new Error('Unsupported module'), { status: 400 });
    }
    doc.moduleKey = moduleKey;
  }
  if (req.body?.action != null) {
    const action = String(req.body.action).trim().toLowerCase();
    if (!INCOMING_ACTIONS.includes(action)) {
      throw Object.assign(new Error('Unsupported action'), { status: 400 });
    }
    doc.action = action;
  }
  if (req.body?.matchField != null) {
    const matchField = String(req.body.matchField).trim();
    if (!isSafeFieldName(matchField)) {
      throw Object.assign(new Error('Match field is invalid'), { status: 400 });
    }
    doc.matchField = matchField;
  }
  if (req.body?.fieldMappings != null) doc.fieldMappings = sanitizeFieldMappings(req.body.fieldMappings);
  if (req.body?.allowedIps != null) {
    doc.allowedIps = Array.isArray(req.body.allowedIps)
      ? req.body.allowedIps.map((ip) => String(ip).trim()).filter(Boolean)
      : [];
  }
  await doc.save();
  return serializeIncoming(doc, req);
}

async function rotateIncomingSecret(req) {
  const doc = await IncomingWebhook.findOne({ _id: req.params.id, organizationId: orgId(req) });
  if (!doc) throw Object.assign(new Error('Webhook not found'), { status: 404 });
  const { plaintext, secretHash } = await generateWebhookSecret();
  doc.secretHash = secretHash;
  await doc.save();
  return serializeIncoming(doc, req, { webhookSecret: plaintext });
}

async function deleteIncoming(req) {
  const result = await IncomingWebhook.deleteMany({ _id: req.params.id, organizationId: orgId(req) });
  if (!result.deletedCount) throw Object.assign(new Error('Webhook not found'), { status: 404 });
}

async function listOutgoing(req) {
  const rows = await OutgoingWebhook.find({ organizationId: orgId(req) }).sort({ updatedAt: -1 });
  return rows.map((row) => serializeOutgoing(row));
}

function normalizeEvents(moduleKey, events) {
  const allowed = new Set(defaultEventsForModule(moduleKey));
  const entity = defaultEventsForModule(moduleKey)[0]?.split('.')[0];
  if (entity) allowed.add(`${entity}.deleted`);
  const list = Array.isArray(events) ? events.map((e) => String(e).trim()).filter(Boolean) : [];
  const next = list.filter((eventType) => allowed.has(eventType));
  return next.length ? next : defaultEventsForModule(moduleKey);
}

async function createOutgoing(req) {
  const name = String(req.body?.name || '').trim();
  const moduleKey = String(req.body?.moduleKey || '').trim().toLowerCase();
  const url = String(req.body?.url || '').trim();
  if (!name) throw Object.assign(new Error('Name is required'), { status: 400 });
  if (!isSupportedModuleKey(moduleKey)) {
    throw Object.assign(new Error('Unsupported module'), { status: 400 });
  }
  try {
    assertOutboundUrl(url);
  } catch (err) {
    throw Object.assign(new Error(err.message), { status: 400 });
  }

  const { plaintext } = await generateWebhookSecret();
  const doc = await OutgoingWebhook.create({
    organizationId: orgId(req),
    name,
    description: String(req.body?.description || '').trim(),
    enabled: req.body?.enabled !== false,
    url,
    moduleKey,
    events: normalizeEvents(moduleKey, req.body?.events),
    fieldMappings: sanitizeFieldMappings(req.body?.fieldMappings),
    secretEnc: encryptTenantSecret(plaintext),
    createdBy: req.user._id
  });
  return serializeOutgoing(doc, { webhookSecret: plaintext });
}

async function updateOutgoing(req) {
  const doc = await OutgoingWebhook.findOne({ _id: req.params.id, organizationId: orgId(req) });
  if (!doc) throw Object.assign(new Error('Webhook not found'), { status: 404 });

  if (req.body?.name != null) doc.name = String(req.body.name).trim();
  if (req.body?.description != null) doc.description = String(req.body.description).trim();
  if (req.body?.enabled != null) doc.enabled = Boolean(req.body.enabled);
  if (req.body?.url != null) {
    const url = String(req.body.url).trim();
    try {
      assertOutboundUrl(url);
    } catch (err) {
      throw Object.assign(new Error(err.message), { status: 400 });
    }
    doc.url = url;
  }
  if (req.body?.moduleKey != null) {
    const moduleKey = String(req.body.moduleKey).trim().toLowerCase();
    if (!isSupportedModuleKey(moduleKey)) {
      throw Object.assign(new Error('Unsupported module'), { status: 400 });
    }
    doc.moduleKey = moduleKey;
  }
  if (req.body?.events != null) doc.events = normalizeEvents(doc.moduleKey, req.body.events);
  if (req.body?.fieldMappings != null) doc.fieldMappings = sanitizeFieldMappings(req.body.fieldMappings);
  await doc.save();
  return serializeOutgoing(doc);
}

async function rotateOutgoingSecret(req) {
  const doc = await OutgoingWebhook.findOne({ _id: req.params.id, organizationId: orgId(req) });
  if (!doc) throw Object.assign(new Error('Webhook not found'), { status: 404 });
  const { plaintext } = await generateWebhookSecret();
  doc.secretEnc = encryptTenantSecret(plaintext);
  await doc.save();
  return serializeOutgoing(doc, { webhookSecret: plaintext });
}

async function deleteOutgoing(req) {
  const result = await OutgoingWebhook.deleteMany({ _id: req.params.id, organizationId: orgId(req) });
  if (!result.deletedCount) throw Object.assign(new Error('Webhook not found'), { status: 404 });
}

async function listDeliveries(req) {
  const filter = { organizationId: orgId(req) };
  if (req.query.direction === 'incoming' || req.query.direction === 'outgoing') {
    filter.direction = req.query.direction;
  }
  const rows = await WebhookDelivery.find(filter).sort({ createdAt: -1 }).limit(100).lean();
  return rows;
}

function serializeCatalogFields(fields) {
  return (Array.isArray(fields) ? fields : [])
    .filter((field) => isSafeFieldName(field?.key))
    .map((field) => ({
      key: field.key,
      label: typeof field.label === 'string' && field.label.trim() ? field.label.trim() : field.key
    }));
}

async function catalog(req) {
  const organizationId = orgId(req);
  const modules = await Promise.all(
    CRM_WEBHOOK_MODULES.map(async (mod) => {
      let fields = [];
      try {
        fields = serializeCatalogFields(await loadModuleFields(organizationId, mod.moduleKey));
      } catch {
        fields = [];
      }
      return { ...mod, fields };
    })
  );
  return {
    modules,
    incomingActions: INCOMING_ACTIONS
  };
}

module.exports = {
  catalog,
  listIncoming,
  createIncoming,
  updateIncoming,
  rotateIncomingSecret,
  deleteIncoming,
  listOutgoing,
  createOutgoing,
  updateOutgoing,
  rotateOutgoingSecret,
  deleteOutgoing,
  listDeliveries,
  serializeOutgoing
};
