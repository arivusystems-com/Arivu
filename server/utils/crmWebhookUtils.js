'use strict';

const crypto = require('crypto');
const {
  buildWebhookKey,
  parseOrganizationIdFromWebhookKey,
  generateWebhookSecret,
  getByPath
} = require('./processWebhookUtils');

const SAFE_FIELD = /^[a-zA-Z][a-zA-Z0-9_]*$/;

function assertOutboundUrl(urlStr) {
  let parsed;
  try {
    parsed = new URL(String(urlStr || '').trim());
  } catch {
    const err = new Error('Invalid URL');
    err.code = 'INVALID_URL';
    throw err;
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    const err = new Error('Only http(s) URLs are allowed');
    err.code = 'INVALID_URL';
    throw err;
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === 'metadata.google.internal' ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    const err = new Error('URL host not allowed');
    err.code = 'BLOCKED_HOST';
    throw err;
  }
  if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/.test(host)) {
    const err = new Error('Private network URLs are not allowed');
    err.code = 'BLOCKED_HOST';
    throw err;
  }
  return parsed;
}

function buildIncomingWebhookUrl(webhookKey, req) {
  const base =
    process.env.PROCESS_WEBHOOK_PUBLIC_URL ||
    process.env.API_PUBLIC_URL ||
    (req ? `${req.protocol}://${req.get('host')}` : '');
  return `${String(base).replace(/\/$/, '')}/api/hooks/in/${webhookKey}`;
}

function sanitizeFieldMappings(rows) {
  if (!Array.isArray(rows)) return [];
  const out = [];
  for (const row of rows) {
    const source = String(row?.source || '').trim();
    const target = String(row?.target || '').trim();
    if (!source || !SAFE_FIELD.test(target)) continue;
    out.push({ source, target });
  }
  return out;
}

function applyIncomingMappings(body, mappings) {
  const payload = body && typeof body === 'object' ? body : {};
  const fieldValues = {};
  if (Array.isArray(mappings) && mappings.length) {
    for (const row of mappings) {
      const value = getByPath({ body: payload, ...payload }, row.source);
      if (value !== undefined) fieldValues[row.target] = value;
    }
    return fieldValues;
  }
  for (const [key, value] of Object.entries(payload)) {
    if (!SAFE_FIELD.test(key)) continue;
    if (['id', 'recordId', 'deliveryId', 'event'].includes(key)) continue;
    fieldValues[key] = value;
  }
  return fieldValues;
}

function applyOutgoingMappings(record, mappings) {
  const source = record && typeof record === 'object' ? record : {};
  if (!Array.isArray(mappings) || !mappings.length) {
    const data = {};
    for (const [key, value] of Object.entries(source)) {
      if (key.startsWith('_') || key === 'organizationId') continue;
      if (value == null || ['string', 'number', 'boolean'].includes(typeof value)) {
        data[key] = value;
      }
    }
    if (source._id) data.id = String(source._id);
    return data;
  }
  const data = {};
  for (const row of mappings) {
    const value = getByPath(source, row.source);
    if (value !== undefined) data[row.target] = value;
  }
  return data;
}

function parseBearerOrSecret(req) {
  const auth = req.headers.authorization || req.headers.Authorization || '';
  const match = String(auth).match(/^Bearer\s+(.+)$/i);
  if (match) return match[1].trim();
  const headerSecret = req.headers['x-arivu-webhook-secret'];
  return headerSecret ? String(headerSecret).trim() : '';
}

function signPayload(secret, rawBody) {
  return crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
}

function signaturesMatch(expectedHex, provided) {
  const left = Buffer.from(String(expectedHex || ''), 'utf8');
  const right = Buffer.from(String(provided || '').trim(), 'utf8');
  if (!left.length || left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function pathIsRequired(Model, field) {
  const path = Model?.schema?.path?.(field);
  if (!path) return false;
  return path.isRequired === true || path.options?.required === true;
}

function applyOwnerDefaults(Model, fieldValues, ownerUserId) {
  const next = { ...(fieldValues || {}) };
  if (!ownerUserId) return next;
  for (const field of ['createdBy', 'assignedTo']) {
    if (next[field] != null && next[field] !== '') continue;
    if (pathIsRequired(Model, field) || Model?.schema?.path?.(field)) {
      if (pathIsRequired(Model, field)) next[field] = ownerUserId;
    }
  }
  return next;
}

function integrationAllowsWebhooks(organization) {
  const state = organization?.integrations?.webhooks;
  if (!state || typeof state !== 'object') return true;
  return state.enabled !== false;
}

function clientIp(req) {
  const forwarded = String(req.headers['x-forwarded-for'] || '')
    .split(',')[0]
    .trim();
  return forwarded || req.ip || req.socket?.remoteAddress || '';
}

function ipAllowed(allowedIps, ip) {
  if (!Array.isArray(allowedIps) || !allowedIps.length) return true;
  const normalized = String(ip || '').replace('::ffff:', '');
  return allowedIps.map((row) => String(row).trim()).includes(normalized);
}

function isSafeFieldName(name) {
  return SAFE_FIELD.test(String(name || ''));
}

async function withWebhookTenantContext(organizationId, fn) {
  const Organization = require('../models/Organization');
  const tenant = await Organization.findOne({
    _id: organizationId,
    isTenant: true,
    isActive: true
  })
    .select('_id database integrations')
    .lean();
  if (!tenant) return { missing: true };

  const dedicatedDbName = tenant.database?.name;
  const dedicatedInitialized = tenant.database?.initialized;
  if (!dedicatedDbName || !dedicatedInitialized) {
    return fn(tenant);
  }

  const dbConnectionManager = require('./databaseConnectionManager');
  const { runWithTenantContext } = require('./tenantContext');
  const conn = await dbConnectionManager.getOrganizationConnection(dedicatedDbName);
  if (conn.readyState !== 1) await conn.asPromise();
  return runWithTenantContext(
    { organizationId: tenant._id, connection: conn, databaseName: dedicatedDbName },
    () => fn(tenant)
  );
}

module.exports = {
  buildWebhookKey,
  parseOrganizationIdFromWebhookKey,
  generateWebhookSecret,
  assertOutboundUrl,
  buildIncomingWebhookUrl,
  sanitizeFieldMappings,
  applyIncomingMappings,
  applyOutgoingMappings,
  parseBearerOrSecret,
  signPayload,
  signaturesMatch,
  applyOwnerDefaults,
  integrationAllowsWebhooks,
  clientIp,
  ipAllowed,
  isSafeFieldName,
  withWebhookTenantContext
};
