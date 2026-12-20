'use strict';

/**
 * Process Designer AI tools — propose + confirm-gated draft apply.
 * Draft-only writes; never activate/publish.
 */

const { RISK } = require('../governance/risk');
const { buildConfirmation } = require('../governance/confirmAction');
const { resolveProcessIntent } = require('../../process/processIntent');
const { buildProcessGraphFromIntent } = require('../../process/processGraphBuilder');
const {
  normalizeProcessGraph,
  validateProcessGraph,
} = require('../../../utils/processGraphUtils');
const { loadUser } = require('./recordAccess');
const { isTenantPrivilegedUser } = require('../../../utils/tenantPrivilegedAccess');

const ROLE_RANK = Object.freeze({
  owner: 5,
  admin: 4,
  manager: 3,
  user: 2,
  viewer: 1,
});

async function assertProcessAdmin(ctx = {}) {
  const user = ctx.user || await loadUser(ctx);
  if (!user) {
    return { ok: false, denied: true, guidance: 'Authentication required to design processes.' };
  }
  if (user.isOwner || isTenantPrivilegedUser(user)) {
    return { ok: true, user };
  }
  const level = ROLE_RANK[String(user.role || '').toLowerCase()] || 0;
  if (level < ROLE_RANK.admin) {
    return {
      ok: false,
      denied: true,
      guidance: 'Process design requires admin role or higher.',
    };
  }
  return { ok: true, user };
}

function pickHints(input = {}, ctx = {}) {
  const flags = ctx.flags && typeof ctx.flags === 'object' ? ctx.flags : {};
  return {
    prompt: String(input.prompt || input.query || ctx.query || '').trim(),
    appKey: String(input.appKey || flags.appKey || '').trim(),
    entityType: String(input.entityType || flags.entityType || '').trim(),
    coreTrigger: String(input.coreTrigger || flags.coreTrigger || '').trim(),
    name: String(input.name || flags.name || '').trim(),
    processId: String(input.processId || flags.processId || '').trim(),
  };
}

function summarizeProcess(process = {}) {
  const nodeCount = Array.isArray(process.nodes) ? process.nodes.length : 0;
  const actionTypes = (process.nodes || [])
    .filter((n) => n.type === 'action')
    .map((n) => n.config?.actionType)
    .filter(Boolean);
  const hasCondition = (process.nodes || []).some((n) => n.type === 'condition');
  return {
    name: process.name,
    appKey: process.appKey,
    entityType: process.entityType,
    triggerType: process.trigger?.type,
    eventType: process.trigger?.eventType || null,
    nodeCount,
    hasCondition,
    actionTypes,
  };
}

/**
 * READ: build a grounded draft proposal (no write).
 */
async function runProcessDesignPropose(input = {}, ctx = {}) {
  const access = await assertProcessAdmin(ctx);
  if (!access.ok) return access;

  const hints = pickHints(input, ctx);
  if (!hints.prompt) {
    return { ok: false, guidance: 'Describe the process you want to create.' };
  }

  const intent = await resolveProcessIntent({
    organizationId: ctx.organizationId,
    prompt: hints.prompt,
    appKey: hints.appKey,
    entityType: hints.entityType,
    coreTrigger: hints.coreTrigger,
    name: hints.name,
  });

  const built = buildProcessGraphFromIntent(intent);
  if (!built.ok) {
    return {
      ok: false,
      guidance: 'Could not build a valid process graph from that description.',
      errors: built.errors || [],
    };
  }

  return {
    ok: true,
    tool: 'process.design.propose',
    summary: built.summary,
    intent,
    process: built.process,
    preview: summarizeProcess(built.process),
    guidance: `${built.summary} Review and confirm to save as a draft (nothing activates automatically).`,
    claims: [{
      type: 'process_design',
      id: 'proposal',
      text: built.summary,
      title: built.process.name,
    }],
  };
}

/**
 * WRITE: confirm-gated create/update draft Process from NL or payload graph.
 */
async function runProcessDesignApply(input = {}, ctx = {}) {
  const access = await assertProcessAdmin(ctx);
  if (!access.ok) return access;

  const hints = pickHints(input, ctx);
  let processPayload = null;
  let summary = '';

  if (input.process && typeof input.process === 'object' && Array.isArray(input.process.nodes)) {
    processPayload = normalizeProcessGraph({
      ...input.process,
      status: 'draft',
      triggerConfigured: true,
    }, { autoLayout: true });
    summary = String(input.summary || `Save draft process “${processPayload.name || 'Untitled'}”`);
  } else {
    if (!hints.prompt && !input.intent) {
      return { ok: false, guidance: 'Describe the process you want to create.' };
    }
    const intent = input.intent && typeof input.intent === 'object'
      ? input.intent
      : await resolveProcessIntent({
        organizationId: ctx.organizationId,
        prompt: hints.prompt,
        appKey: hints.appKey,
        entityType: hints.entityType,
        coreTrigger: hints.coreTrigger,
        name: hints.name,
      });
    const built = buildProcessGraphFromIntent(intent);
    if (!built.ok) {
      return {
        ok: false,
        guidance: 'Could not build a valid process graph from that description.',
        errors: built.errors || [],
      };
    }
    processPayload = built.process;
    summary = built.summary;
  }

  const validation = validateProcessGraph(processPayload, {
    requireNodes: true,
    strictTopology: false,
  });
  if (!validation.valid) {
    return {
      ok: false,
      guidance: 'Generated process failed validation.',
      errors: validation.errors,
    };
  }

  // Never allow activation through this tool
  processPayload.status = 'draft';
  processPayload.triggerConfigured = true;

  const processId = hints.processId || String(input.processId || '').trim();

  if (input.confirmed !== true) {
    return buildConfirmation({
      toolName: 'process.design.apply',
      risk: RISK.WRITE,
      summary: processId
        ? `Update draft process with AI design: ${processPayload.name}`
        : `Create draft process: ${processPayload.name}`,
      payload: {
        action: processId ? 'update' : 'create',
        processId: processId || undefined,
        process: processPayload,
        summary,
        preview: summarizeProcess(processPayload),
      },
      effects: [
        { field: 'status', to: 'draft' },
        { field: 'nodes', to: `${(processPayload.nodes || []).length} steps` },
        { field: 'trigger', to: processPayload.trigger?.type || 'manual' },
      ],
    });
  }

  const Process = require('../../../models/Process');
  const user = access.user;

  if (processId) {
    const existing = await Process.findOne({ _id: processId });
    if (!existing) {
      return { ok: false, guidance: 'Process not found.' };
    }
    if (existing.status !== 'draft') {
      return {
        ok: false,
        guidance: 'Only draft processes can be updated. Duplicate the process to edit.',
      };
    }
    const normalized = normalizeProcessGraph({
      ...existing.toObject(),
      ...processPayload,
      status: 'draft',
      triggerConfigured: true,
    }, { autoLayout: true });
    Object.assign(existing, normalized);
    await existing.save();
    return {
      ok: true,
      processId: String(existing._id),
      recordId: String(existing._id),
      process: existing.toObject ? existing.toObject() : existing,
      guidance: `Draft process “${existing.name}” updated. Open the designer to review and edit before activating.`,
      preview: summarizeProcess(existing),
    };
  }

  const doc = new Process({
    ...processPayload,
    status: 'draft',
    triggerConfigured: true,
    createdBy: user?._id || ctx.userId || null,
  });
  await doc.save();

  return {
    ok: true,
    processId: String(doc._id),
    recordId: String(doc._id),
    process: doc.toObject ? doc.toObject() : doc,
    guidance: `Draft process “${doc.name}” created. Open the designer to review and edit before activating.`,
    preview: summarizeProcess(doc),
  };
}

module.exports = {
  runProcessDesignPropose,
  runProcessDesignApply,
  assertProcessAdmin,
};
