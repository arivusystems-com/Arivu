'use strict';

const { compileNode, parseFilterQueryParam } = require('../../utils/filterQueryCompiler');
const { getModelForModuleKey } = require('../../utils/assignmentRecordLoader');
const { buildModuleBaseQuery, toObjectId } = require('./marketingAudienceLinkResolver');
const { ID_BATCH_SIZE } = require('./marketingAudienceConstants');
const { startOfDay, endOfDay, getPresetRange, addCalendar, zonedNow } = require('../../utils/timeZone');

function resolveRelativeDateRange(operator, value) {
  const now = new Date();
  const zNow = zonedNow();
  const op = String(operator || '');

  if (op === 'today') {
    return { $gte: startOfDay(now), $lte: endOfDay(now) };
  }
  if (op === 'yesterday') {
    const y = addCalendar(now, -1, 'days');
    return { $gte: startOfDay(y), $lte: endOfDay(y) };
  }
  if (op === 'from_now' || op === 'fromNow') {
    return { $gte: now };
  }
  if (op === 'before_now' || op === 'beforeNow') {
    return { $lte: new Date(now.getTime() - 1000) };
  }
  if (op === 'this_week' || op === 'thisWeek') {
    const { start, end } = getPresetRange('thisWeek');
    return { $gte: start, $lte: end };
  }
  if (op === 'this_quarter' || op === 'thisQuarter') {
    const { start, end } = getPresetRange('thisQuarter');
    return { $gte: start, $lte: end };
  }
  if (op === 'this_year' || op === 'thisYear') {
    const { start, end } = getPresetRange('thisYear');
    return { $gte: start, $lte: end };
  }
  if (op === 'last_7_days') {
    return { $gte: startOfDay(addCalendar(now, -7, 'days')), $lte: endOfDay(now) };
  }
  if (op === 'last_30_days') {
    return { $gte: startOfDay(addCalendar(now, -30, 'days')), $lte: endOfDay(now) };
  }
  if (op === 'last_n_days') {
    const days = Math.max(1, parseInt(String(value || '30'), 10) || 30);
    return { $gte: startOfDay(addCalendar(now, -days, 'days')), $lte: endOfDay(now) };
  }
  if (op === 'this_month') {
    const { start, end } = getPresetRange('thisMonth');
    return { $gte: start, $lte: end };
  }
  if (op === 'previous_month') {
    const prev = zNow.minus({ months: 1 });
    return { $gte: prev.startOf('month').toJSDate(), $lte: prev.endOf('month').toJSDate() };
  }
  if (op === 'between_dates' && Array.isArray(value) && value.length === 2) {
    return { $gte: new Date(value[0]), $lte: new Date(value[1]) };
  }

  // List-style DateFilterValue stored as rule.value under operator `is`
  const { isDateFilterValue, dateFilterValueToMongoCondition } = require('../../utils/dateFilterValueResolve');
  if (isDateFilterValue(value)) {
    const cond = dateFilterValueToMongoCondition(value);
    if (cond && cond !== 'EMPTY') return cond;
  }

  return null;
}

function compileExtendedRule(rule, moduleKey, context = {}) {
  const fieldKey = String(rule.fieldKey || rule.key || '').trim();
  const operator = String(rule.operator || 'is');
  const value = rule.value;

  if (!fieldKey) return null;

  if (operator === 'starts_with' && typeof value === 'string') {
    return { [fieldKey]: { $regex: `^${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, $options: 'i' } };
  }
  if (operator === 'ends_with' && typeof value === 'string') {
    return { [fieldKey]: { $regex: `${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' } };
  }
  if (operator === 'gt') return { [fieldKey]: { $gt: value } };
  if (operator === 'lt') return { [fieldKey]: { $lt: value } };
  if (operator === 'between' && Array.isArray(value) && value.length === 2) {
    return { [fieldKey]: { $gte: value[0], $lte: value[1] } };
  }

  const dateRange = resolveRelativeDateRange(operator, value);
  if (dateRange) {
    return { [fieldKey]: dateRange };
  }

  return compileNode({ logic: 'AND', children: [{ fieldKey, operator, value }] }, moduleKey, context);
}

function compileFieldNode(node, moduleKey, context = {}) {
  if (node?.fieldKey && !node.type) {
    return compileExtendedRule(node, moduleKey, context);
  }
  if (node?.type === 'field') {
    return compileExtendedRule(node, moduleKey, context);
  }
  return null;
}

function compileGroupNode(node, moduleKey, context = {}) {
  if (!node || !Array.isArray(node.children)) return null;

  const logic = String(node.logic || 'AND').toUpperCase() === 'OR' ? '$or' : '$and';
  const clauses = [];

  for (const child of node.children) {
    if (child?.type === 'field' || child?.fieldKey) {
      const clause = compileFieldNode(child, moduleKey, context);
      if (clause) clauses.push(clause);
      continue;
    }
    if (child?.type === 'group' || child?.logic) {
      const nested = compileGroupNode(child, moduleKey, context);
      if (nested) clauses.push(nested);
    }
  }

  if (clauses.length === 0) return null;
  if (clauses.length === 1) return clauses[0];
  return { [logic]: clauses };
}

function compileLegacyAst(ast, moduleKey, context = {}) {
  return compileNode(ast, moduleKey, context);
}

async function queryMatchingRecordIds(organizationId, moduleKey, filterClause, limit = null) {
  const Model = getModelForModuleKey(moduleKey);
  if (!Model) return [];

  const base = buildModuleBaseQuery(organizationId, moduleKey);
  const query = { ...base };
  if (filterClause) {
    if (query.$and) {
      query.$and = [...query.$and, filterClause];
    } else {
      query.$and = [filterClause];
    }
  }

  let cursor = Model.find(query).select('_id').lean();
  if (limit) cursor = cursor.limit(limit);
  const rows = await cursor;
  return rows.map((row) => String(row._id));
}

function chunkArray(items, size) {
  const chunks = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

async function queryMatchingRecords(organizationId, moduleKey, recordIds, filterClause, selectFields = '_id') {
  const Model = getModelForModuleKey(moduleKey);
  if (!Model) return [];

  const ids = [...new Set((recordIds || []).map(String).filter(Boolean))];
  if (ids.length === 0) return [];

  const base = buildModuleBaseQuery(organizationId, moduleKey);
  const results = [];

  for (const batch of chunkArray(ids, ID_BATCH_SIZE)) {
    const objectIds = batch.map((id) => toObjectId(id)).filter(Boolean);
    if (objectIds.length === 0) continue;

    const query = {
      ...base,
      _id: { $in: objectIds }
    };
    if (filterClause) {
      query.$and = query.$and ? [...query.$and, filterClause] : [filterClause];
    }

    const rows = await Model.find(query).select(selectFields).lean();
    results.push(...rows);
  }

  return results;
}

module.exports = {
  compileExtendedRule,
  compileFieldNode,
  compileGroupNode,
  compileLegacyAst,
  queryMatchingRecordIds,
  queryMatchingRecords
};
