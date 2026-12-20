'use strict';

/**
 * Build a validated Process Designer graph from ProcessIntent.
 * Only emits catalog-grounded triggers, condition groups, and action types.
 */

const crypto = require('crypto');
const {
  normalizeProcessGraph,
  validateProcessGraph,
} = require('../../utils/processGraphUtils');
const { ACTION_TYPES } = require('./processIntent');

function nid(prefix) {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

function createdEventType(entityType) {
  return entityType ? `${entityType}.created` : null;
}

function updatedEventType(entityType) {
  return entityType ? `${entityType}.updated` : null;
}

function buildUpdateWatch(watchField) {
  if (!watchField || watchField === '__any__') {
    return { mode: 'any', fields: [] };
  }
  return { mode: 'fields', fields: [String(watchField)] };
}

function buildTriggerFromIntent(intent) {
  const core = intent.coreTrigger || 'record_created';
  const entityType = intent.entityType;

  if (core === 'manual') {
    return {
      trigger: { type: 'manual', eventType: null },
      needsTriggerNode: false,
      triggerConfig: { triggerKind: 'manual' },
    };
  }
  if (core === 'record_created') {
    const eventType = createdEventType(entityType);
    return {
      trigger: {
        type: 'domain_event',
        eventType,
        includeCreated: false,
      },
      needsTriggerNode: true,
      triggerConfig: { eventType, triggerKind: 'domain_event' },
    };
  }
  if (core === 'record_updated') {
    const eventType = updatedEventType(entityType);
    return {
      trigger: {
        type: 'domain_event',
        eventType,
        includeCreated: false,
        updateWatch: buildUpdateWatch(intent.updateWatchField),
      },
      needsTriggerNode: true,
      triggerConfig: { eventType, triggerKind: 'domain_event' },
    };
  }
  // record_created_or_updated
  const eventType = updatedEventType(entityType);
  return {
    trigger: {
      type: 'domain_event',
      eventType,
      includeCreated: true,
      updateWatch: buildUpdateWatch(intent.updateWatchField),
    },
    needsTriggerNode: true,
    triggerConfig: { eventType, triggerKind: 'domain_event' },
  };
}

function sanitizeAction(action) {
  const actionType = String(action?.actionType || '').trim();
  if (!ACTION_TYPES.includes(actionType)) return null;
  const params = action?.params && typeof action.params === 'object'
    ? { ...action.params }
    : {};

  if (actionType === 'create_task') {
    return {
      actionType,
      params: {
        title: String(params.title || 'Follow-up task').slice(0, 200),
        description: params.description ? String(params.description).slice(0, 1000) : undefined,
        assignee: params.assignee === 'triggeredBy' ? 'triggeredBy' : 'owner',
        dueInDays: Number.isFinite(Number(params.dueInDays))
          ? Number(params.dueInDays)
          : undefined,
      },
    };
  }
  if (actionType === 'notify_user') {
    return {
      actionType,
      params: {
        message: String(params.message || 'Process notification').slice(0, 1000),
        recipient: params.recipient === 'triggeredBy' ? 'triggeredBy' : 'owner',
      },
    };
  }
  if (actionType === 'send_email') {
    const to = ['record', 'owner', 'triggeredBy', 'custom'].includes(params.to)
      ? params.to
      : 'owner';
    return {
      actionType,
      params: {
        to,
        subject: String(params.subject || 'Process notification').slice(0, 200),
        body: String(params.body || 'A process condition was met.').slice(0, 4000),
      },
    };
  }
  if (actionType === 'update_record') {
    const fieldValues = params.fieldValues && typeof params.fieldValues === 'object'
      ? Object.fromEntries(
        Object.entries(params.fieldValues)
          .filter(([k]) => k)
          .slice(0, 10)
          .map(([k, v]) => [String(k), v]),
      )
      : {};
    return {
      actionType,
      params: {
        target: params.target === 'related' ? 'related' : 'current',
        fieldValues,
      },
    };
  }
  return null;
}

function buildConditionConfig(conditions = []) {
  const list = (Array.isArray(conditions) ? conditions : [])
    .filter((c) => c && c.field)
    .slice(0, 5)
    .map((c) => ({
      field: String(c.field).trim(),
      operator: String(c.operator || 'equals').trim() || 'equals',
      valueMode: 'raw',
      value: c.value == null ? '' : c.value,
      expression: '',
    }));

  if (!list.length) return null;

  return {
    conditionGroup: {
      blockCombinator: 'AND',
      andBlock: { conditions: list },
      orBlock: { conditions: [] },
    },
  };
}

/**
 * @param {object} intent
 * @returns {{ ok: boolean, process?: object, errors?: object[], summary?: string }}
 */
function buildProcessGraphFromIntent(intent = {}) {
  const name = String(intent.name || 'AI process draft').trim().slice(0, 120) || 'AI process draft';
  const appKey = String(intent.appKey || 'SALES').toUpperCase();
  const entityType = String(intent.entityType || 'deal').toLowerCase();
  const description = String(intent.summary || intent.prompt || '').trim().slice(0, 500);

  const { trigger, needsTriggerNode, triggerConfig } = buildTriggerFromIntent({
    ...intent,
    entityType,
  });

  const nodes = [];
  const edges = [];
  let lastId = null;

  if (needsTriggerNode) {
    const triggerId = nid('trigger');
    nodes.push({
      id: triggerId,
      type: 'trigger',
      version: 1,
      config: triggerConfig,
      meta: { color: null, icon: null, notes: null, tags: ['ai'] },
    });
    lastId = triggerId;
  }

  const conditionConfig = buildConditionConfig(intent.conditions);
  let trueBranchStart = null;
  let falseEndId = null;

  if (conditionConfig) {
    const conditionId = nid('condition');
    nodes.push({
      id: conditionId,
      type: 'condition',
      version: 1,
      config: conditionConfig,
      meta: { color: null, icon: null, notes: null, tags: ['ai'] },
    });
    if (lastId) {
      edges.push({
        id: nid('edge'),
        fromNodeId: lastId,
        toNodeId: conditionId,
        condition: null,
      });
    }
    lastId = conditionId;

    falseEndId = nid('end');
    nodes.push({
      id: falseEndId,
      type: 'end',
      version: 1,
      config: {},
      meta: { color: null, icon: null, notes: 'No branch', tags: ['ai'] },
    });
    edges.push({
      id: nid('edge'),
      fromNodeId: conditionId,
      toNodeId: falseEndId,
      condition: false,
    });
    trueBranchStart = conditionId;
  }

  const actions = (Array.isArray(intent.actions) ? intent.actions : [])
    .map(sanitizeAction)
    .filter(Boolean);

  if (!actions.length) {
    actions.push({
      actionType: 'notify_user',
      params: { message: 'Process triggered — please review.', recipient: 'owner' },
    });
  }

  let firstActionId = null;
  for (const action of actions) {
    const actionId = nid('action');
    nodes.push({
      id: actionId,
      type: 'action',
      version: 1,
      config: {
        actionType: action.actionType,
        params: action.params,
      },
      meta: { color: null, icon: null, notes: null, tags: ['ai'] },
    });
    if (!firstActionId) firstActionId = actionId;

    if (trueBranchStart && lastId === trueBranchStart) {
      edges.push({
        id: nid('edge'),
        fromNodeId: trueBranchStart,
        toNodeId: actionId,
        condition: true,
      });
    } else if (lastId && lastId !== trueBranchStart) {
      edges.push({
        id: nid('edge'),
        fromNodeId: lastId,
        toNodeId: actionId,
        condition: null,
      });
    } else if (lastId) {
      edges.push({
        id: nid('edge'),
        fromNodeId: lastId,
        toNodeId: actionId,
        condition: null,
      });
    }
    lastId = actionId;
    trueBranchStart = null;
  }

  const endId = nid('end');
  nodes.push({
    id: endId,
    type: 'end',
    version: 1,
    config: {},
    meta: { color: null, icon: null, notes: null, tags: ['ai'] },
  });
  if (lastId) {
    edges.push({
      id: nid('edge'),
      fromNodeId: lastId,
      toNodeId: endId,
      condition: null,
    });
  }

  const draft = normalizeProcessGraph({
    name,
    description,
    appKey,
    entityType,
    status: 'draft',
    trigger,
    triggerConfigured: true,
    triggerBehaviour: 'every_time',
    includeClosedRecords: false,
    nodes,
    edges,
  }, { autoLayout: true });

  const validation = validateProcessGraph(draft, {
    requireNodes: true,
    strictTopology: false,
  });

  if (!validation.valid) {
    return {
      ok: false,
      errors: validation.errors,
      summary: 'Generated graph failed validation',
    };
  }

  const actionLabels = actions.map((a) => a.actionType).join(', ');
  const summary = intent.summary
    || `Draft “${name}” on ${entityType}: ${trigger.type}`
      + (conditionConfig ? ' with IF' : '')
      + ` → ${actionLabels}`;

  return {
    ok: true,
    process: draft,
    summary,
    intent,
  };
}

module.exports = {
  buildProcessGraphFromIntent,
  buildTriggerFromIntent,
  sanitizeAction,
};
