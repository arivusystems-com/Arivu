'use strict';

const OutgoingWebhook = require('../models/OutgoingWebhook');
const WebhookDelivery = require('../models/WebhookDelivery');
const { subscribe } = require('./domainEvents');
const { decryptTenantSecret } = require('../utils/tenantSecretCrypto');
const { createLogger } = require('./automationLogger');
const { moduleKeyForEntity } = require('../constants/crmWebhookModules');
const { getModelForModuleKey } = require('../utils/assignmentRecordLoader');
const {
  assertOutboundUrl,
  applyOutgoingMappings,
  signPayload,
  integrationAllowsWebhooks,
  withWebhookTenantContext
} = require('../utils/crmWebhookUtils');

const log = createLogger('outgoingWebhook');

let initialized = false;

async function withTenant(organizationId, fn) {
  const resolved = await withWebhookTenantContext(organizationId, async (tenant) => {
    if (!integrationAllowsWebhooks(tenant)) return { ok: false, error: 'Webhooks are disabled' };
    return fn();
  });
  if (!resolved || resolved.missing) return fn();
  return resolved;
}

function eventMatches(webhook, event) {
  const events = Array.isArray(webhook.events) ? webhook.events : [];
  if (events.includes(event.eventType)) return true;
  const moduleKey = moduleKeyForEntity(event.entityType);
  return moduleKey && moduleKey === webhook.moduleKey && events.includes(`${event.entityType}.*`);
}

async function deliverOutgoingWebhook(job) {
  const { organizationId, webhookId, deliveryId, payload } = job;
  return withTenant(organizationId, async () => {
    const webhook = await OutgoingWebhook.findOne({ _id: webhookId, organizationId, enabled: true });
    const delivery = deliveryId
      ? await WebhookDelivery.findOne({ _id: deliveryId, organizationId })
      : null;
    if (!webhook) {
      if (delivery) {
        delivery.status = 'failed';
        delivery.error = 'Webhook disabled or missing';
        await delivery.save();
      }
      return { ok: false, error: 'Webhook disabled or missing' };
    }

    let url;
    try {
      url = assertOutboundUrl(webhook.url);
    } catch (err) {
      if (delivery) {
        delivery.status = 'failed';
        delivery.error = err.message;
        await delivery.save();
      }
      return { ok: false, error: err.message };
    }

    const secret = decryptTenantSecret(webhook.secretEnc);
    const raw = JSON.stringify(payload || {});
    const headers = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'User-Agent': 'Arivu-Webhooks/1.0',
      'X-Arivu-Event': payload?.event || '',
      'X-Arivu-Delivery': deliveryId ? String(deliveryId) : ''
    };
    if (secret) headers['X-Arivu-Signature'] = signPayload(secret, raw);

    try {
      const response = await fetch(url.toString(), {
        method: 'POST',
        headers,
        body: raw,
        signal: AbortSignal.timeout(15000)
      });
      const text = await response.text().catch(() => '');
      if (delivery) {
        delivery.attempt = (delivery.attempt || 1) + (delivery.status === 'queued' ? 0 : 1);
        delivery.httpStatus = response.status;
        delivery.responsePreview = String(text).slice(0, 500);
        delivery.status = response.ok ? 'success' : 'failed';
        delivery.error = response.ok ? '' : `HTTP ${response.status}`;
        await delivery.save();
      }
      if (!response.ok) return { ok: false, error: `HTTP ${response.status}` };
      return { ok: true, status: response.status };
    } catch (err) {
      if (delivery) {
        delivery.status = 'failed';
        delivery.error = err.message || 'Delivery failed';
        await delivery.save();
      }
      return { ok: false, error: err.message || 'Delivery failed' };
    }
  });
}

async function enqueueForEvent(event) {
  const organizationId = event.organizationId;
  if (!organizationId) return;
  const moduleKey = moduleKeyForEntity(event.entityType);
  if (!moduleKey) return;

  await withTenant(organizationId, async () => {
    const hooks = await OutgoingWebhook.find({
      organizationId,
      enabled: true,
      moduleKey
    }).lean();

    const { enqueueDelivery } = require('./webhookQueueService');
    for (const webhook of hooks) {
      if (!eventMatches(webhook, event)) continue;
      const Model = getModelForModuleKey(moduleKey);
      let record = event.currentState || {};
      if (Model) {
        const query = { _id: event.entityId, organizationId };
        if (Model.schema?.paths?.deletedAt) query.deletedAt = null;
        const loaded = await Model.findOne(query).lean();
        if (loaded) record = loaded;
      }
      const data = applyOutgoingMappings(record, webhook.fieldMappings);
      const payload = {
        event: event.eventType,
        eventId: event.eventId,
        organizationId: String(organizationId),
        moduleKey,
        recordId: String(event.entityId),
        timestamp: event.timestamp,
        data
      };
      let delivery;
      try {
        delivery = await WebhookDelivery.create({
          organizationId,
          direction: 'outgoing',
          webhookId: webhook._id,
          webhookName: webhook.name,
          deliveryKey: `${event.eventId}:${webhook._id}`,
          eventType: event.eventType,
          status: 'queued',
          requestPreview: payload,
          recordId: String(event.entityId)
        });
      } catch (err) {
        if (err?.code === 11000) continue;
        throw err;
      }
      await enqueueDelivery({
        organizationId: String(organizationId),
        webhookId: String(webhook._id),
        deliveryId: String(delivery._id),
        payload
      });
    }
  });
}

function init() {
  if (initialized) return;
  initialized = true;
  subscribe(async (event) => {
    try {
      await enqueueForEvent(event);
    } catch (err) {
      log.error('dispatch_failed', { eventType: event?.eventType, error: err.message });
    }
  });
}

async function sendTestPing({ organizationId, webhookId }) {
  return withTenant(organizationId, async () => {
    const webhook = await OutgoingWebhook.findOne({ _id: webhookId, organizationId });
    if (!webhook) return { ok: false, error: 'Webhook not found' };
    const payload = {
      event: 'webhook.test',
      eventId: `test_${Date.now()}`,
      organizationId: String(organizationId),
      moduleKey: webhook.moduleKey,
      recordId: null,
      timestamp: new Date().toISOString(),
      data: { ping: true }
    };
    const delivery = await WebhookDelivery.create({
      organizationId,
      direction: 'outgoing',
      webhookId: webhook._id,
      webhookName: webhook.name,
      eventType: 'webhook.test',
      status: 'queued',
      requestPreview: payload
    });
    return deliverOutgoingWebhook({
      organizationId: String(organizationId),
      webhookId: String(webhook._id),
      deliveryId: String(delivery._id),
      payload
    });
  });
}

async function replayDelivery({ organizationId, deliveryId }) {
  return withTenant(organizationId, async () => {
    const delivery = await WebhookDelivery.findOne({ _id: deliveryId, organizationId, direction: 'outgoing' });
    if (!delivery) return { ok: false, error: 'Delivery not found' };
    delivery.status = 'queued';
    delivery.error = '';
    await delivery.save();
    const { enqueueDelivery } = require('./webhookQueueService');
    await enqueueDelivery({
      organizationId: String(organizationId),
      webhookId: String(delivery.webhookId),
      deliveryId: String(delivery._id),
      payload: delivery.requestPreview
    });
    return { ok: true };
  });
}

module.exports = {
  init,
  deliverOutgoingWebhook,
  sendTestPing,
  replayDelivery
};
