'use strict';

/**
 * recordAccess — org, sharing, and field gates for Astra reads and writes.
 * Reuses sharingResolver and fieldAccessControl. No second permission system.
 */

const { buildRecordVisibilityFilter } = require('../../sharingResolver');
const { canReadField, canWriteField } = require('../../../utils/fieldAccessControl');
const { isTenantPrivilegedUser } = require('../../../utils/tenantPrivilegedAccess');
const {
  resolveRuntimePermission,
  getOrgPermissionContextForUser,
} = require('../../runtimePermissionResolver');
const { getModule } = require('./moduleCatalog');

const ALWAYS_READABLE = new Set([
  '_id', 'id', 'name', 'title', 'eventName', 'first_name', 'last_name',
  'status', 'stage', 'email', 'quoteNumber',
]);

function moduleAppKey(moduleKey) {
  return getModule(moduleKey)?.appKey || 'sales';
}

async function loadUser(ctx = {}) {
  if (ctx.user && typeof ctx.user === 'object') return ctx.user;
  if (!ctx.userId) return null;
  if (ctx.deps?.user) return ctx.deps.user;
  try {
    const User = ctx.deps?.models?.User || require('../../../models/User');
    let q = User.findById(ctx.userId);
    if (q && typeof q.lean === 'function') q = q.lean();
    return await q;
  } catch {
    return null;
  }
}

async function applyVisibilityFilter(filter, ctx = {}, moduleKey) {
  const next = { ...(filter || {}) };
  const user = await loadUser(ctx);
  if (!user || !moduleKey) return { filter: next, user };
  try {
    const vis = await buildRecordVisibilityFilter(user, {
      appKey: String(moduleAppKey(moduleKey)).toUpperCase(),
      moduleKey,
      organization: ctx.organization || null,
    });
    if (vis && typeof vis === 'object' && Object.keys(vis).length) {
      return { filter: { $and: [next, vis] }, user };
    }
  } catch {
    /* sharing off or lookup failed — keep tenant filter */
  }
  return { filter: next, user };
}

function fieldDef(key) {
  return { key, name: key, fieldKey: key };
}

function filterReadableRecord(row, user, moduleKey) {
  if (!row || typeof row !== 'object') return row;
  if (!user) return row;
  const out = {};
  for (const [key, value] of Object.entries(row)) {
    if (ALWAYS_READABLE.has(key) || canReadField(fieldDef(key), user, moduleKey)) {
      out[key] = value;
    }
  }
  return out;
}

function filterWritableFields(fields, user, moduleKey) {
  if (!fields || typeof fields !== 'object') return {};
  if (!user) return { ...fields };
  const out = {};
  for (const [key, value] of Object.entries(fields)) {
    if (canWriteField(fieldDef(key), user, moduleKey) || user.isOwner) {
      out[key] = value;
    }
  }
  return out;
}

function deny(guidance) {
  return { ok: false, denied: true, guidance };
}

/**
 * Role/module CRUD gate. Seat allow-lists are not a substitute for this check.
 * When no user can be resolved (offline tests), the caller keeps existing behavior.
 */
async function assertModuleAction(ctx = {}, moduleKey, action) {
  const key = String(moduleKey || '').trim().toLowerCase();
  const verb = String(action || '').trim().toLowerCase();
  if (!key || !verb) return deny('You do not have permission to do that.');

  let user = null;
  if (ctx.user && typeof ctx.user === 'object') user = ctx.user;
  else if (ctx.userId) user = await loadUser(ctx);
  if (!user) return { ok: true, user: null };

  if (user.isOwner || isTenantPrivilegedUser(user)) return { ok: true, user };

  let orgContext = user._orgPermissionContext || null;
  if (!orgContext) {
    try {
      orgContext = await getOrgPermissionContextForUser(user);
    } catch {
      orgContext = null;
    }
  }

  const allowed = resolveRuntimePermission(user, key, verb, {
    appKey: getModule(key)?.appKey || null,
    orgContext,
  });
  if (!allowed) {
    return deny(`You do not have permission to ${verb} ${key}.`);
  }
  return { ok: true, user };
}

module.exports = {
  loadUser,
  applyVisibilityFilter,
  filterReadableRecord,
  filterWritableFields,
  assertModuleAction,
  deny,
};
