'use strict';

const bcrypt = require('bcrypt');
const IncomingWebhook = require('../models/IncomingWebhook');
const WebhookDelivery = require('../models/WebhookDelivery');
const { getModelForModuleKey } = require('../utils/assignmentRecordLoader');
const { execute } = require('./automationActionHandlers');
const { createLogger } = require('./automationLogger');
const {
  emitPeopleEvents,
  emitOrganizationEvents,
  emitDealEvents,
  emitRecordLifecycle
} = require('./domainEventHelpers');
const { entityTypeForModule } = require('../constants/crmWebhookModules');
const {
  parseOrganizationIdFromWebhookKey,
  applyIncomingMappings,
  parseBearerOrSecret,
  signPayload,
  signaturesMatch,
  applyOwnerDefaults,
  integrationAllowsWebhooks,
  clientIp,
  ipAllowed,
  isSafeFieldName,
  withWebhookTenantContext
} = require('../utils/crmWebhookUtils');

const log = createLogger('incomingWebhook');

async function verifySecret(req, secretHash) {
  const secret = parseBearerOrSecret(req);
  if (!secret) return { ok: false, error: 'Missing webhook secret' };
  const match = await bcrypt.compare(secret, secretHash);
  if (!match) return { ok: false, error: 'Invalid webhook secret' };

  const sigHeader = req.headers['x-arivu-signature'] || req.headers['x-process-webhook-signature'];
  if (!sigHeader) return { ok: false, error: 'Missing webhook signature' };
  if (req.rawBody == null) return { ok: false, error: 'Webhook raw body unavailable' };
  const expected = signPayload(secret, req.rawBody);
  if (!signaturesMatch(expected, sigHeader)) {
    return { ok: false, error: 'Invalid webhook signature' };
  }
  return { ok: true };
}

async function loadRecord(moduleKey, organizationId, recordId) {
  const Model = getModelForModuleKey(moduleKey);
  if (!Model || !recordId) return null;
  const query = { _id: recordId, organizationId };
  if (Model.schema?.paths?.deletedAt) query.deletedAt = null;
  return Model.findOne(query).lean();
}

async function emitIncomingRecordEvent({ moduleKey, organizationId, previous, current, triggeredBy }) {
  if (!current) return;
  const entityType = entityTypeForModule(moduleKey);
  const opts = {
    previous,
    current,
    appKey: 'SALES',
    triggeredBy,
    organizationId
  };
  if (moduleKey === 'people') return emitPeopleEvents(opts);
  if (moduleKey === 'organizations') return emitOrganizationEvents(opts);
  if (moduleKey === 'deals') return emitDealEvents(opts);
  const snapshotKeys = Object.keys(current).filter((key) => !key.startsWith('_') && key !== 'organizationId');
  return emitRecordLifecycle({
    entityType,
    entityId: String(current._id),
    previous,
    current,
    snapshotKeys,
    appKey: 'SALES',
    triggeredBy,
    organizationId,
    assignedTo: current.assignedTo ? String(current.assignedTo) : null
  });
}

async function findRecordId({ moduleKey, organizationId, matchField, matchValue }) {
  const Model = getModelForModuleKey(moduleKey);
  if (!Model || !isSafeFieldName(matchField) || matchValue == null || matchValue === '') return null;
  const query = {
    organizationId,
    [matchField]: matchValue
  };
  if (Model.schema?.paths?.deletedAt) query.deletedAt = null;
  const doc = await Model.findOne(query).select('_id').lean();
  return doc?._id ? String(doc._id) : null;
}

async function processIncomingWebhook({ webhookKey, req, body }) {
  const orgId = parseOrganizationIdFromWebhookKey(webhookKey);
  if (!orgId) return { ok: false, status: 404, error: 'Webhook not found' };

  let resolved;
  try {
    resolved = await withWebhookTenantContext(orgId, async (tenant) => {
      if (!integrationAllowsWebhooks(tenant)) {
        return { ok: false, status: 403, error: 'Webhooks are disabled' };
      }

      const webhook = await IncomingWebhook.findOne({
        webhookKey,
        organizationId: tenant._id,
        enabled: true
      });
      if (!webhook) return { ok: false, status: 404, error: 'Webhook not found' };

      if (!ipAllowed(webhook.allowedIps, clientIp(req))) {
        return { ok: false, status: 403, error: 'IP not allowed' };
      }

      const auth = await verifySecret(req, webhook.secretHash);
      if (!auth.ok) return { ok: false, status: 401, error: auth.error };

      const payload = body && typeof body === 'object' ? body : {};
      const deliveryKey = String(
        req.headers['x-webhook-id'] || req.headers['x-arivu-webhook-id'] || payload.deliveryId || ''
      ).trim() || null;

      if (deliveryKey) {
        const existing = await WebhookDelivery.findOne({
          organizationId: tenant._id,
          webhookId: webhook._id,
          deliveryKey,
          status: 'success'
        }).lean();
        if (existing) {
          return { ok: true, status: 200, duplicate: true, recordId: existing.recordId };
        }
      }

      const ownerUserId = webhook.ownerUserId || webhook.createdBy;
      const Model = getModelForModuleKey(webhook.moduleKey);
      let fieldValues = applyIncomingMappings(payload, webhook.fieldMappings);
      fieldValues = applyOwnerDefaults(Model, fieldValues, ownerUserId);
      const ctx = {
        organizationId: String(tenant._id),
        entityType: webhook.moduleKey,
        triggeredBy: ownerUserId ? String(ownerUserId) : null,
        appKey: 'SALES',
        dataBag: { webhookPayload: payload, ...fieldValues }
      };

      let previous = null;
      let result;
      if (webhook.action === 'create') {
        result = await execute('create_record', ctx, { moduleKey: webhook.moduleKey, fieldValues });
      } else {
        const matchValue =
          fieldValues[webhook.matchField] ?? payload[webhook.matchField] ?? payload.recordId ?? payload.id;
        const recordId = await findRecordId({
          moduleKey: webhook.moduleKey,
          organizationId: tenant._id,
          matchField: webhook.matchField,
          matchValue
        });

        if (webhook.action === 'upsert' && !recordId) {
          result = await execute('create_record', ctx, { moduleKey: webhook.moduleKey, fieldValues });
        } else if (!recordId) {
          result = { ok: false, error: 'Matching record not found' };
        } else if (webhook.action === 'delete') {
          previous = await loadRecord(webhook.moduleKey, tenant._id, recordId);
          result = await execute('delete_record', ctx, {
            moduleKey: webhook.moduleKey,
            target: 'related',
            recordId
          });
        } else {
          previous = await loadRecord(webhook.moduleKey, tenant._id, recordId);
          result = await execute('update_record', ctx, {
            moduleKey: webhook.moduleKey,
            target: 'related',
            recordId,
            fieldValues
          });
        }
      }

      if (result?.ok && webhook.action !== 'delete' && result.recordId) {
        try {
          const current = await loadRecord(webhook.moduleKey, tenant._id, result.recordId);
          await emitIncomingRecordEvent({
            moduleKey: webhook.moduleKey,
            organizationId: String(tenant._id),
            previous,
            current,
            triggeredBy: ownerUserId ? String(ownerUserId) : 'system'
          });
        } catch (err) {
          log.error('incoming_event_emit_failed', { error: err.message });
        }
      }

      const delivery = {
        organizationId: tenant._id,
        direction: 'incoming',
        webhookId: webhook._id,
        webhookName: webhook.name,
        deliveryKey,
        eventType: `incoming.${webhook.action}`,
        status: result?.ok ? 'success' : 'failed',
        error: result?.ok ? '' : result?.error || 'Incoming webhook failed',
        requestPreview: payload,
        recordId: result?.recordId || null
      };

      try {
        await WebhookDelivery.create(delivery);
      } catch (err) {
        if (err?.code !== 11000) {
          log.error('delivery_log_failed', { error: err.message });
        }
      }

      if (!result?.ok) {
        return { ok: false, status: 400, error: result?.error || 'Incoming webhook failed' };
      }
      return { ok: true, status: 200, recordId: result.recordId, moduleKey: webhook.moduleKey };
    });
  } catch (err) {
    log.error('webhook_db_connect_failed', { orgId: String(orgId), error: err.message });
    return { ok: false, status: 503, error: 'Tenant unavailable' };
  }

  if (!resolved || resolved.missing) return { ok: false, status: 404, error: 'Webhook not found' };
  return resolved;
}

module.exports = { processIncomingWebhook };
