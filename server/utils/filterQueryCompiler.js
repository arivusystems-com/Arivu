/**
 * Compiles client filterQuery AST into MongoDB boolean clauses.
 */

const { Types } = require('mongoose');

const {
  PEOPLE_SALES_ROLE_PATH,
  PEOPLE_SALES_LEAD_STATUS_PATH,
  PEOPLE_SALES_CONTACT_STATUS_PATH,
} = require('./peopleFieldRegistry');

/** Filter keys whose list value is not simply the stored field of the same name. */
const LIST_STATUS_KEYS = ['derivedStatus', 'lead_status', 'contact_status'];

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function resolveFieldKey(fieldKey, moduleKey) {
  const key = String(fieldKey || '').trim();
  if (!key) return key;

  if (moduleKey === 'people' && (key === 'sales_type' || key === 'helpdesk_role')) {
    try {
      const { getPeopleFieldQueryPath } = require('./peopleFieldRegistry');
      return getPeopleFieldQueryPath(key);
    } catch {
      return key;
    }
  }

  return key;
}

function escapeRegex(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * People list "name" is computed (first_name + last_name); there is no DB field "name".
 */
function compileContainsClause(fieldKey, value) {
  const { buildSearchOrConditions } = require('./searchRelevance');
  const conditions = buildSearchOrConditions(value, [fieldKey]);
  if (conditions.length === 0) return null;
  if (conditions.length === 1) return conditions[0];
  return { $or: conditions };
}

function compileNotContainsClause(fieldKey, value) {
  const { parseSearchTerms } = require('./searchRelevance');
  const terms = parseSearchTerms(value);
  if (terms.length === 0) return null;
  const clauses = terms.map((term) => ({
    [fieldKey]: { $not: new RegExp(escapeRegex(term), 'i') },
  }));
  if (clauses.length === 1) return clauses[0];
  return { $and: clauses };
}

function compilePeopleNameClause(operator, value) {
  if (operator === 'contains' && typeof value === 'string') {
    const { buildPeopleNameOrConditions } = require('./searchRelevance');
    const conditions = buildPeopleNameOrConditions(value, ['first_name', 'last_name']);
    if (conditions.length === 0) return null;
    if (conditions.length === 1) return conditions[0];
    return { $or: conditions };
  }

  if (operator === 'not_contains' && typeof value === 'string') {
    const containsClause = compilePeopleNameClause('contains', value);
    if (!containsClause) return null;
    return { $nor: [containsClause] };
  }

  if (operator === 'is_empty') {
    return {
      $and: [
        { $or: [{ first_name: null }, { first_name: '' }, { first_name: { $exists: false } }] },
        { $or: [{ last_name: null }, { last_name: '' }, { last_name: { $exists: false } }] },
      ],
    };
  }

  if (operator === 'is_not_empty') {
    return {
      $or: [
        { first_name: { $nin: [null, ''], $exists: true } },
        { last_name: { $nin: [null, ''], $exists: true } },
      ],
    };
  }

  if ((operator === 'is' || operator === 'is_not') && typeof value === 'string') {
    const trimmed = value.trim();
    const regex = new RegExp(`^${escapeRegex(trimmed)}$`, 'i');
    const matchOr = [{ first_name: regex }, { last_name: regex }];
    const parts = trimmed.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      const firstExact = new RegExp(`^${escapeRegex(parts[0])}$`, 'i');
      const lastExact = new RegExp(`^${escapeRegex(parts.slice(1).join(' '))}$`, 'i');
      matchOr.push({
        $and: [{ first_name: firstExact }, { last_name: lastExact }],
      });
      matchOr.push({
        $and: [{ first_name: lastExact }, { last_name: firstExact }],
      });
    }
    const matchClause = { $or: matchOr };
    return operator === 'is_not' ? { $nor: [matchClause] } : matchClause;
  }

  return null;
}

const BLANK_STATUS = { $in: [null, ''] };
const PEOPLE_ROLE = PEOPLE_SALES_ROLE_PATH;
const PEOPLE_LEAD_STATUS = PEOPLE_SALES_LEAD_STATUS_PATH;
const PEOPLE_CONTACT_STATUS = PEOPLE_SALES_CONTACT_STATUS_PATH;

/**
 * Status a list shows when derivedStatus is blank: [stored status path, records it applies to].
 * Keep in sync with resolveOrganizationKeyFieldStatus and resolvePeopleListStatus on the client.
 */
const DISPLAYED_STATUS_FALLBACKS = {
  organizations: [
    ['customerStatus', { 'types.0': /^(Customer|Lead|Marketing Lead)$/i }],
    ['partnerStatus', { 'types.0': /^Partner$/i }],
    ['vendorStatus', { 'types.0': /^Vendor$/i }],
  ],
  people: [
    [PEOPLE_LEAD_STATUS, { [PEOPLE_ROLE]: { $ne: 'Contact' } }],
    [PEOPLE_CONTACT_STATUS, { [PEOPLE_ROLE]: 'Contact' }],
    [
      PEOPLE_CONTACT_STATUS,
      { [PEOPLE_ROLE]: { $nin: ['Lead', 'Contact'] }, [PEOPLE_LEAD_STATUS]: BLANK_STATUS },
    ],
  ],
};

/** People statuses are flattened in list responses but stored under SALES participation. */
const PEOPLE_LIST_STATUS_PATHS = {
  lead_status: PEOPLE_LEAD_STATUS,
  contact_status: PEOPLE_CONTACT_STATUS,
};

/** Matcher for a list status filter key, or null when the key is a plain stored field. */
function getListStatusMatcher(fieldKey, moduleKey) {
  if (moduleKey === 'people' && Object.hasOwn(PEOPLE_LIST_STATUS_PATHS, fieldKey)) {
    return (buildClause) => buildClause(PEOPLE_LIST_STATUS_PATHS[fieldKey]);
  }
  const fallbacks = fieldKey === 'derivedStatus' ? DISPLAYED_STATUS_FALLBACKS[moduleKey] : null;
  if (!fallbacks) return null;
  return (buildClause) => ({
    $or: [
      buildClause('derivedStatus'),
      ...fallbacks.map(([path, appliesTo]) => ({
        $and: [{ derivedStatus: BLANK_STATUS }, appliesTo, buildClause(path)],
      })),
    ],
  });
}

function compileListStatusClause(match, operator, value) {
  const hasStatus = () => match((path) => ({ [path]: { $nin: [null, ''] } }));

  if (operator === 'is_not_empty') return hasStatus();
  if (operator === 'is_empty') return { $nor: [hasStatus()] };

  if (operator === 'contains' || operator === 'not_contains') {
    if (typeof value !== 'string' || !compileContainsClause('derivedStatus', value)) return null;
    const contains = match((path) => compileContainsClause(path, value));
    return operator === 'contains' ? contains : { $nor: [contains] };
  }

  const values = (Array.isArray(value) ? value : [value])
    .filter((v) => v !== null && v !== undefined && v !== '')
    .map(String);
  if (values.length === 0) return null;
  const matches = match((path) => ({ [path]: { $in: values } }));
  return operator === 'is_not' || operator === 'is_none_of' ? { $nor: [matches] } : matches;
}

/**
 * Flat list params ("derivedStatus=Active") for status filters, as filterQuery rules.
 * Arrays arrive comma-joined, so both the whole value and its parts are matched.
 */
function applyFlatListStatusParams(query, params, moduleKey) {
  let next = query;
  for (const fieldKey of LIST_STATUS_KEYS) {
    const match = getListStatusMatcher(fieldKey, moduleKey);
    const raw = params?.[fieldKey];
    if (!match || raw === undefined || raw === '') continue;

    let clause;
    if (raw === null || raw === 'null') clause = compileListStatusClause(match, 'is_empty');
    else if (raw === '__not_empty__') clause = compileListStatusClause(match, 'is_not_empty');
    else {
      const values = (Array.isArray(raw) ? raw : [raw]).flatMap((entry) => {
        const text = String(entry);
        return [text, ...text.split(',').map((part) => part.trim())];
      });
      clause = compileListStatusClause(match, 'is_any_of', [...new Set(values)]);
    }
    if (clause) next = { ...next, $and: [...(next.$and || []), clause] };
  }
  return next;
}

function compileIsEmptyClause(fieldKey, value) {
  if (value === 'unassigned') {
    return {
      $or: [{ [fieldKey]: null }, { [fieldKey]: { $exists: false } }],
    };
  }
  if (value === '' && fieldKey === 'organization') {
    return {
      $or: [{ [fieldKey]: null }, { [fieldKey]: { $exists: false } }],
    };
  }
  return { [fieldKey]: null };
}

function compileIsNotEmptyClause(fieldKey, value) {
  if (value === 'assigned' || value === 'has') {
    return { [fieldKey]: { $ne: null, $exists: true } };
  }
  return {
    [fieldKey]: { $nin: [null, ''], $exists: true },
  };
}

function compileUserFilterClause(fieldKey, value, operator, context = {}) {
  if (value === 'unassigned') {
    return operator === 'is_not'
      ? compileIsNotEmptyClause(fieldKey, 'assigned')
      : compileIsEmptyClause(fieldKey, 'unassigned');
  }

  if (value === 'assigned') {
    return operator === 'is_not'
      ? compileIsEmptyClause(fieldKey, 'unassigned')
      : compileIsNotEmptyClause(fieldKey, 'assigned');
  }

  if (value === 'me') {
    const userId = context.userId;
    if (!userId) return null;
    return operator === 'is_not'
      ? { [fieldKey]: { $ne: userId } }
      : { [fieldKey]: userId };
  }

  return null;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_RELATIVE_DAYS = 3650;
const ROLLING_DAYS = Object.freeze({ last_7_days: 7, last_30_days: 30, last_90_days: 90 });
const PERIOD_PRESETS = Object.freeze([
  'today', 'this_week', 'previous_week', 'this_month', 'previous_month',
  'this_quarter', 'previous_quarter', 'this_year', 'previous_year',
  ...Object.keys(ROLLING_DAYS),
]);

/** Half-open UTC range [from, to) for a period preset; null when unknown. */
function resolvePeriodRange(preset, now = new Date()) {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  const d = now.getUTCDate();
  const at = (yy, mm, dd) => new Date(Date.UTC(yy, mm, dd));
  const q = Math.floor(m / 3) * 3;
  const weekStart = at(y, m, d - ((now.getUTCDay() + 6) % 7));
  if (ROLLING_DAYS[preset]) return { from: at(y, m, d - ROLLING_DAYS[preset] + 1), to: at(y, m, d + 1) };
  switch (preset) {
    case 'today': return { from: at(y, m, d), to: at(y, m, d + 1) };
    case 'this_week': return { from: weekStart, to: new Date(weekStart.getTime() + 7 * DAY_MS) };
    case 'previous_week': return { from: new Date(weekStart.getTime() - 7 * DAY_MS), to: weekStart };
    case 'this_month': return { from: at(y, m, 1), to: at(y, m + 1, 1) };
    case 'previous_month': return { from: at(y, m - 1, 1), to: at(y, m, 1) };
    case 'this_quarter': return { from: at(y, q, 1), to: at(y, q + 3, 1) };
    case 'previous_quarter': return { from: at(y, q - 3, 1), to: at(y, q, 1) };
    case 'this_year': return { from: at(y, 0, 1), to: at(y + 1, 0, 1) };
    case 'previous_year': return { from: at(y - 1, 0, 1), to: at(y, 0, 1) };
    default: return null;
  }
}

function toBoundedDays(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 && n <= MAX_RELATIVE_DAYS ? n : null;
}

function isScalarFilterValue(value) {
  return value === null
    || ['string', 'number', 'boolean'].includes(typeof value)
    || value instanceof Date
    || value instanceof Types.ObjectId;
}

function compileRuleToMongo(rule, moduleKey, context = {}) {
  const fieldKey = resolveFieldKey(rule.fieldKey, moduleKey);
  const operator = String(rule.operator || 'is');
  const value = rule.value;

  if (!fieldKey) return null;

  if (operator === 'in_period') {
    const range = typeof value === 'string' ? resolvePeriodRange(value, context.now) : null;
    return range ? { [fieldKey]: { $gte: range.from, $lt: range.to } } : null;
  }

  if (operator === 'older_than_days' || operator === 'within_next_days') {
    const days = toBoundedDays(value);
    if (days === null) return null;
    const now = (context.now || new Date()).getTime();
    return operator === 'older_than_days'
      ? { [fieldKey]: { $lt: new Date(now - days * DAY_MS) } }
      : { [fieldKey]: { $gte: new Date(now), $lte: new Date(now + days * DAY_MS) } };
  }

  if (moduleKey === 'people' && rule.fieldKey === 'name') {
    const nameClause = compilePeopleNameClause(operator, value);
    if (nameClause) return nameClause;
  }

  // Lists only: reports and marketing audiences group and match on the stored fields.
  const statusMatcher = context.isList ? getListStatusMatcher(fieldKey, moduleKey) : null;
  if (statusMatcher) {
    return compileListStatusClause(statusMatcher, operator, value);
  }

  if (operator === 'is_empty') {
    return compileIsEmptyClause(fieldKey, value);
  }

  if (operator === 'is_not_empty') {
    return compileIsNotEmptyClause(fieldKey, value);
  }

  if (operator === 'is' || operator === 'is_not') {
    const userClause = compileUserFilterClause(fieldKey, value, operator, context);
    if (userClause) return userClause;

    // Date Quick Filters / Specific Date objects from DateFilterDropdown
    if (isPlainObject(value) && (value.preset || value.op || value.quick)) {
      const { buildDateFieldQuery } = require('./listQueryBuilders/tasksListQuery');
      const fakeParams = {};
      if (value.quick === 'fromNow' || value.preset === 'fromNow') {
        fakeParams[`${fieldKey}Preset`] = 'fromNow';
      } else if (value.quick === 'beforeNow' || value.preset === 'beforeNow') {
        fakeParams[`${fieldKey}Preset`] = 'beforeNow';
      } else if (value.preset) {
        fakeParams[`${fieldKey}Preset`] = value.preset;
      } else if (value.op === 'empty') {
        fakeParams[`${fieldKey}Op`] = 'empty';
      } else if (value.op === 'notEmpty') {
        fakeParams[`${fieldKey}Op`] = 'notEmpty';
      } else if (value.op === 'lastDays' || value.op === 'nextDays') {
        fakeParams[`${fieldKey}Op`] = value.op;
        fakeParams[`${fieldKey}Days`] = value.days;
      } else if (value.op === 'on') {
        fakeParams[`${fieldKey}Op`] = 'on';
        fakeParams[fieldKey] = value.date;
      } else if (value.op === 'before') {
        fakeParams[`${fieldKey}Op`] = 'before';
        fakeParams[`${fieldKey}To`] = value.date;
      } else if (value.op === 'after') {
        fakeParams[`${fieldKey}Op`] = 'after';
        fakeParams[`${fieldKey}From`] = value.date;
      } else if (value.op === 'between') {
        fakeParams[`${fieldKey}Op`] = 'between';
        fakeParams[`${fieldKey}From`] = value.from;
        fakeParams[`${fieldKey}To`] = value.to;
      }
      const condition = buildDateFieldQuery(fieldKey, fakeParams);
      if (condition === 'EMPTY') {
        return compileIsEmptyClause(fieldKey, null);
      }
      if (condition) {
        const clause = { [fieldKey]: condition };
        return operator === 'is_not' ? { $nor: [clause] } : clause;
      }
    }
  }

  if (operator === 'contains' && typeof value === 'string') {
    return compileContainsClause(fieldKey, value);
  }

  if (operator === 'not_contains' && typeof value === 'string') {
    return compileNotContainsClause(fieldKey, value);
  }

  if (operator === 'is_any_of') {
    const values = (Array.isArray(value)
      ? value
      : value == null || value === ''
        ? []
        : [value]).filter(isScalarFilterValue);
    if (values.length === 0) return null;
    const resolved = values.map((v) => {
      if (v === 'me' && context.userId) return context.userId;
      return v;
    });
    return { [fieldKey]: { $in: resolved } };
  }

  if (operator === 'is_none_of' && Array.isArray(value)) {
    const values = value.filter(isScalarFilterValue);
    return values.length ? { [fieldKey]: { $nin: values } } : null;
  }

  // Remaining operators compare raw values; objects would be read as Mongo operators.
  if (!isScalarFilterValue(value)) return null;

  if (operator === 'is_not') {
    if (value === null || value === 'null') {
      return { [fieldKey]: { $ne: null, $exists: true } };
    }
    return { [fieldKey]: { $ne: value } };
  }

  if (operator === 'eq') {
    return { [fieldKey]: value };
  }

  if (operator === 'gt' || operator === 'gte' || operator === 'lt' || operator === 'lte') {
    const mongoOp = `$${operator}`;
    const numeric = typeof value === 'number' ? value : Number(value);
    const resolved = Number.isFinite(numeric) && String(value).trim() !== '' && !Number.isNaN(numeric)
      && !/^\d{4}-\d{2}-\d{2}/.test(String(value))
      ? numeric
      : value;
    // Prefer Date for ISO date strings
    let finalValue = resolved;
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)) {
      const d = new Date(value);
      if (!Number.isNaN(d.getTime())) finalValue = d;
    }
    return { [fieldKey]: { [mongoOp]: finalValue } };
  }

  if (value === null) {
    return { [fieldKey]: null };
  }

  return { [fieldKey]: value };
}

function compileNode(node, moduleKey, context = {}) {
  if (!node) return null;

  if (node.fieldKey) {
    return compileRuleToMongo(node, moduleKey, context);
  }

  const logic = String(node.logic || 'AND').toUpperCase() === 'OR' ? '$or' : '$and';
  const children = Array.isArray(node.children) ? node.children : [];
  const clauses = children
    .map((child) => compileNode(child, moduleKey, context))
    .filter(Boolean);

  if (clauses.length === 0) return null;
  if (clauses.length === 1) return clauses[0];
  return { [logic]: clauses };
}

function parseFilterQueryParam(raw) {
  if (!raw) return null;
  if (isPlainObject(raw)) return raw;
  try {
    const parsed = JSON.parse(String(raw));
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * @param {object} baseQuery
 * @param {string|object|null} filterQueryParam
 * @param {string} moduleKey
 * @param {{ userId?: string|import('mongoose').Types.ObjectId, isList?: boolean }} [context]
 */
function applyFilterQueryToMongoQuery(baseQuery, filterQueryParam, moduleKey, context = {}) {
  const ast = parseFilterQueryParam(filterQueryParam);
  if (!ast) return baseQuery;

  const compiled = compileNode(ast, moduleKey, context);
  if (!compiled) return baseQuery;

  const next = { ...baseQuery };
  if (next.$and) {
    next.$and = [...next.$and, compiled];
  } else {
    next.$and = [compiled];
  }
  return next;
}

module.exports = {
  parseFilterQueryParam,
  compileNode,
  applyFilterQueryToMongoQuery,
  applyFlatListStatusParams,
  LIST_STATUS_KEYS,
  resolvePeriodRange,
  PERIOD_PRESETS,
};
