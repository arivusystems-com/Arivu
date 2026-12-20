'use strict';

/**
 * NL → ProcessIntent for Process Designer AI authoring.
 * Grounded against known apps, modules, core triggers, and action types.
 */

const APP_KEYS = Object.freeze([
  'PLATFORM', 'SALES', 'HELPDESK', 'AUDIT', 'PORTAL', 'PROJECTS', 'MARKETING', 'INVENTORY', 'LMS',
]);

const ENTITY_TYPES = Object.freeze([
  'people', 'organization', 'deal', 'quote', 'live_chat_session',
  'tasks', 'events', 'forms', 'items', 'documents', 'cases', 'responses',
]);

const CORE_TRIGGERS = Object.freeze([
  'record_created',
  'record_updated',
  'record_created_or_updated',
  'manual',
]);

const ACTION_TYPES = Object.freeze([
  'create_task',
  'notify_user',
  'update_record',
  'send_email',
]);

const OPERATORS = Object.freeze([
  'equals', 'not_equals', 'contains', 'greater_than', 'less_than', 'is_empty', 'is_not_empty',
]);

const ENTITY_TO_APP = Object.freeze({
  people: 'SALES',
  organization: 'SALES',
  deal: 'SALES',
  quote: 'SALES',
  cases: 'HELPDESK',
  tasks: 'PLATFORM',
  events: 'PLATFORM',
  forms: 'PLATFORM',
  items: 'PLATFORM',
  documents: 'PLATFORM',
  responses: 'PLATFORM',
  live_chat_session: 'HELPDESK',
});

const INTENT_SYSTEM = [
  'Extract a Platform process design intent as compact JSON only (no markdown).',
  'Keys: name, appKey, entityType, coreTrigger, updateWatchField, goals, conditions, actions, summary.',
  `appKey one of: ${APP_KEYS.join(', ')}.`,
  `entityType one of: ${ENTITY_TYPES.join(', ')}.`,
  `coreTrigger one of: ${CORE_TRIGGERS.join(', ')}.`,
  'updateWatchField: field key when coreTrigger is record_updated / record_created_or_updated, else "".',
  'goals: short strings describing desired outcomes.',
  'conditions: array of { field, operator, value }. operator one of: '
    + `${OPERATORS.join(', ')}.`,
  `actions: array of { actionType, params }. actionType one of: ${ACTION_TYPES.join(', ')}.`,
  'params examples:',
  '- create_task: { title, description?, assignee?: owner|triggeredBy, dueInDays? }',
  '- notify_user: { message, recipient?: owner|triggeredBy }',
  '- update_record: { target?: current, fieldValues: { fieldKey: value } }',
  '- send_email: { to?: owner|triggeredBy|record, subject, body }',
  'summary: one sentence describing the draft process.',
  'Rules: never invent unknown action types or triggers; prefer simple linear IF + actions.',
].join('\n');

function normalizeAppKey(raw = '', entityType = '') {
  const key = String(raw || '').trim().toUpperCase();
  if (APP_KEYS.includes(key)) return key;
  return ENTITY_TO_APP[entityType] || 'SALES';
}

function normalizeEntityType(raw = '') {
  const key = String(raw || '').trim().toLowerCase();
  if (ENTITY_TYPES.includes(key)) return key;
  if (key === 'deals') return 'deal';
  if (key === 'organizations' || key === 'org' || key === 'account') return 'organization';
  if (key === 'person' || key === 'contact' || key === 'lead') return 'people';
  if (key === 'case') return 'cases';
  if (key === 'task') return 'tasks';
  if (key === 'event') return 'events';
  if (key === 'item') return 'items';
  if (key === 'document') return 'documents';
  if (key === 'quotes') return 'quote';
  return '';
}

function normalizeCoreTrigger(raw = '') {
  const key = String(raw || '').trim().toLowerCase();
  if (!key) return '';
  if (CORE_TRIGGERS.includes(key)) return key;
  if (/creat(e|ed|ion)/i.test(key) && /updat/i.test(key)) return 'record_created_or_updated';
  if (/creat/i.test(key)) return 'record_created';
  if (/updat|chang|stage|status/i.test(key)) return 'record_updated';
  if (/manual|button|run now/i.test(key)) return 'manual';
  return '';
}

function normalizeOperator(raw = '') {
  const key = String(raw || '').trim().toLowerCase().replace(/\s+/g, '_');
  if (OPERATORS.includes(key)) return key;
  if (key === 'eq' || key === 'is' || key === '==') return 'equals';
  if (key === 'neq' || key === '!=' || key === 'not') return 'not_equals';
  if (key === 'gt' || key === '>') return 'greater_than';
  if (key === 'lt' || key === '<') return 'less_than';
  if (key === 'empty') return 'is_empty';
  return 'equals';
}

function normalizeActionType(raw = '') {
  const key = String(raw || '').trim().toLowerCase();
  if (ACTION_TYPES.includes(key)) return key;
  if (/task/i.test(key)) return 'create_task';
  if (/notif|alert/i.test(key)) return 'notify_user';
  if (/email|mail/i.test(key)) return 'send_email';
  if (/update|set field|change field/i.test(key)) return 'update_record';
  return '';
}

function parseIntentJson(raw = '') {
  const text = String(raw || '').trim();
  if (!text) return null;
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

function inferEntityFromPrompt(prompt = '') {
  const q = String(prompt || '').toLowerCase();
  if (/\b(deal|opportunity|pipeline|proposal)\b/.test(q)) return 'deal';
  if (/\b(case|ticket|support|helpdesk)\b/.test(q)) return 'cases';
  if (/\b(lead|contact|person|people)\b/.test(q)) return 'people';
  if (/\b(organization|account|company|customer)\b/.test(q)) return 'organization';
  if (/\b(quote|quotation)\b/.test(q)) return 'quote';
  if (/\b(task)\b/.test(q)) return 'tasks';
  if (/\b(event|meeting)\b/.test(q)) return 'events';
  return 'deal';
}

function inferCoreTriggerFromPrompt(prompt = '') {
  const q = String(prompt || '').toLowerCase();
  if (/\b(manual|on demand|run now|button)\b/.test(q)) return 'manual';
  if (/\b(created or updated|create or update|created\/updated)\b/.test(q)) {
    return 'record_created_or_updated';
  }
  if (/\b(created|new record|is created|when .+ is created)\b/.test(q)
    && !/\b(updated|moves? to|changes?|stage)\b/.test(q)) {
    return 'record_created';
  }
  if (/\b(updated|moves? to|changes?|stage|status|when .+ (is|becomes))\b/.test(q)) {
    return 'record_updated';
  }
  return 'record_created';
}

function inferUpdateWatchField(prompt = '', coreTrigger = '') {
  if (coreTrigger !== 'record_updated' && coreTrigger !== 'record_created_or_updated') return '';
  const q = String(prompt || '').toLowerCase();
  if (/\bstage\b/.test(q) || /\bmoves?\s+to\b/.test(q)) return 'stage';
  if (/\bstatus\b/.test(q)) return 'status';
  if (/\bpipeline\b/.test(q)) return 'pipeline';
  if (/\bamoun?t\b/.test(q)) return 'amount';
  if (/\blifecycle\b/.test(q)) return 'lifecycle';
  return '';
}

function inferConditionsFromPrompt(prompt = '') {
  const q = String(prompt || '');
  const conditions = [];
  const stageMatch = q.match(
    /\b(?:moves?\s+to|stage\s+(?:to|is|becomes|equals?)|to|is|becomes|equals?)\s+['"]?([A-Za-z][\w\s-]{1,40}?)['"]?(?:\s|$|,|\.|and)/i,
  );
  if ((/\bstage\b/i.test(q) || /\bmoves?\s+to\b/i.test(q)) && stageMatch?.[1]) {
    const value = stageMatch[1].trim();
    if (!/^(a|an|the|deal|case|record|task)$/i.test(value)) {
      conditions.push({
        field: 'stage',
        operator: 'equals',
        value,
      });
    }
  }
  const amountMatch = q.match(/\b(?:amount|value)\s*(?:is\s+)?(?:over|above|greater than|>)\s*([\d,.]+)/i);
  if (amountMatch?.[1]) {
    conditions.push({
      field: 'amount',
      operator: 'greater_than',
      value: amountMatch[1].replace(/,/g, ''),
    });
  }
  return conditions;
}

function inferActionsFromPrompt(prompt = '') {
  const q = String(prompt || '').toLowerCase();
  const actions = [];
  if (/\btask\b/.test(q) || /\bfollow[- ]?up\b/.test(q)) {
    const dueMatch = q.match(/\bdue in\s+(\d+)\s+days?\b/);
    actions.push({
      actionType: 'create_task',
      params: {
        title: /follow[- ]?up/.test(q) ? 'Follow up' : 'Process follow-up task',
        assignee: 'owner',
        dueInDays: dueMatch ? Number(dueMatch[1]) : 2,
      },
    });
  }
  if (/\bemail\b/.test(q) || /\bmail\b/.test(q)) {
    actions.push({
      actionType: 'send_email',
      params: {
        to: 'owner',
        subject: 'Process notification',
        body: 'A process condition was met. Please review the record.',
      },
    });
  }
  if (/\bnotif|alert|notify\b/.test(q)) {
    actions.push({
      actionType: 'notify_user',
      params: {
        message: 'A process condition was met. Please review the record.',
        recipient: 'owner',
      },
    });
  }
  if (!actions.length) {
    actions.push({
      actionType: 'notify_user',
      params: {
        message: 'Process triggered — please review.',
        recipient: 'owner',
      },
    });
  }
  return actions.slice(0, 4);
}

/**
 * @returns {object} ProcessIntent
 */
function inferProcessIntentHeuristic({
  prompt = '',
  appKey = '',
  entityType = '',
  coreTrigger = '',
  name = '',
} = {}) {
  const text = String(prompt || '').trim();
  const entity = normalizeEntityType(entityType) || inferEntityFromPrompt(text) || 'deal';
  const app = normalizeAppKey(appKey, entity);
  const trigger = normalizeCoreTrigger(coreTrigger)
    || inferCoreTriggerFromPrompt(text)
    || 'record_created';
  const conditions = inferConditionsFromPrompt(text);
  const actions = inferActionsFromPrompt(text);
  const derivedName = String(name || '').trim()
    || (text ? text.slice(0, 60).replace(/\s+/g, ' ').trim() : 'AI process draft');

  return {
    name: derivedName,
    appKey: app,
    entityType: entity,
    coreTrigger: trigger,
    updateWatchField: inferUpdateWatchField(text, trigger),
    goals: text ? [text.slice(0, 120)] : [],
    conditions,
    actions,
    summary: text
      ? `Draft process from: ${text.slice(0, 140)}`
      : 'Draft process ready for review',
    confidence: text ? 0.7 : 0.4,
    source: 'heuristic',
    prompt: text,
  };
}

function normalizeConditions(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((c) => {
      if (!c || typeof c !== 'object') return null;
      const field = String(c.field || '').trim();
      if (!field) return null;
      return {
        field,
        operator: normalizeOperator(c.operator),
        value: c.value == null ? '' : c.value,
      };
    })
    .filter(Boolean)
    .slice(0, 5);
}

function normalizeActions(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((a) => {
      if (!a || typeof a !== 'object') return null;
      const actionType = normalizeActionType(a.actionType || a.type);
      if (!actionType) return null;
      const params = a.params && typeof a.params === 'object' ? { ...a.params } : {};
      if (actionType === 'create_task' && !params.title) {
        params.title = 'Follow-up task';
      }
      if (actionType === 'notify_user' && !params.message) {
        params.message = 'Process notification';
      }
      if (actionType === 'send_email') {
        if (!params.subject) params.subject = 'Process notification';
        if (!params.body) params.body = 'A process condition was met.';
        if (!params.to) params.to = 'owner';
      }
      if (actionType === 'update_record') {
        if (!params.target) params.target = 'current';
        if (!params.fieldValues || typeof params.fieldValues !== 'object') {
          params.fieldValues = {};
        }
      }
      return { actionType, params };
    })
    .filter(Boolean)
    .slice(0, 6);
}

/**
 * Resolve ProcessIntent (LLM when available, else heuristic).
 * @returns {Promise<object>}
 */
async function resolveProcessIntent({
  organizationId = '',
  prompt = '',
  appKey = '',
  entityType = '',
  coreTrigger = '',
  name = '',
} = {}) {
  const heuristic = inferProcessIntentHeuristic({
    prompt,
    appKey,
    entityType,
    coreTrigger,
    name,
  });

  if (!String(prompt || '').trim() || !organizationId) {
    return heuristic;
  }

  try {
    const modelRouter = require('../astra/models/modelRouter');
    if (typeof modelRouter.complete !== 'function') return heuristic;

    const completion = await modelRouter.complete(organizationId, 'astra_v2_ask', {
      messages: [
        { role: 'system', content: INTENT_SYSTEM },
        {
          role: 'user',
          content:
            `User ask:\n${String(prompt).slice(0, 900)}\n\n`
            + `Heuristic JSON:\n${JSON.stringify({
              name: heuristic.name,
              appKey: heuristic.appKey,
              entityType: heuristic.entityType,
              coreTrigger: heuristic.coreTrigger,
              updateWatchField: heuristic.updateWatchField,
              conditions: heuristic.conditions,
              actions: heuristic.actions,
            })}\n`
            + (appKey ? `Client appKey hint: ${appKey}\n` : '')
            + (entityType ? `Client entityType hint: ${entityType}\n` : '')
            + 'Return JSON only.',
        },
      ],
      temperature: 0,
      maxTokens: 500,
      skipAudit: true,
    });

    const parsed = parseIntentJson(completion?.text || '');
    if (!parsed || typeof parsed !== 'object') return heuristic;

    const entity = normalizeEntityType(parsed.entityType) || heuristic.entityType;
    const trigger = normalizeCoreTrigger(parsed.coreTrigger) || heuristic.coreTrigger;
    const actions = normalizeActions(parsed.actions);
    const conditions = normalizeConditions(parsed.conditions);

    return {
      name: String(parsed.name || heuristic.name || '').trim().slice(0, 120) || heuristic.name,
      appKey: normalizeAppKey(parsed.appKey, entity),
      entityType: entity,
      coreTrigger: trigger,
      updateWatchField: String(
        parsed.updateWatchField || heuristic.updateWatchField || '',
      ).trim().slice(0, 80),
      goals: Array.isArray(parsed.goals) && parsed.goals.length
        ? parsed.goals.map(String).slice(0, 8)
        : heuristic.goals,
      conditions: conditions.length ? conditions : heuristic.conditions,
      actions: actions.length ? actions : heuristic.actions,
      summary: String(parsed.summary || heuristic.summary || '').trim().slice(0, 280),
      confidence: 0.9,
      source: 'llm',
      prompt: String(prompt || '').trim(),
    };
  } catch (err) {
    console.warn('[processIntent] LLM failed, using heuristic:', err?.message || err);
    return heuristic;
  }
}

module.exports = {
  APP_KEYS,
  ENTITY_TYPES,
  CORE_TRIGGERS,
  ACTION_TYPES,
  OPERATORS,
  INTENT_SYSTEM,
  inferProcessIntentHeuristic,
  resolveProcessIntent,
  normalizeAppKey,
  normalizeEntityType,
  normalizeCoreTrigger,
  normalizeActionType,
  parseIntentJson,
};
