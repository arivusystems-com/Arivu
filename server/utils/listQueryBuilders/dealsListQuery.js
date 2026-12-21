const mongoose = require('mongoose');
const { applyProjectionFilter } = require('../appProjectionQuery');
const { getProjection } = require('../moduleProjectionResolver');

const TEXT_OPERATORS = new Set(['contains', 'not_contains']);

/** Column text filters on ref/number fields cannot regex-match; rewrite to id / numeric rules. */
async function rewriteDealsFilterNode(node) {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node.children)) {
    return { ...node, children: await Promise.all(node.children.map(rewriteDealsFilterNode)) };
  }
  if (!TEXT_OPERATORS.has(node.operator) || typeof node.value !== 'string' || !node.value.trim()) {
    return node;
  }
  const negate = node.operator === 'not_contains';
  if (node.fieldKey === 'accountId') {
    const Organization = require('../../models/Organization');
    const { buildSearchOrConditions } = require('../searchRelevance');
    const ids = await Organization.find({ $or: buildSearchOrConditions(node.value, ['name']) })
      .select('_id')
      .limit(500)
      .lean();
    const values = ids.map((o) => o._id);
    return negate
      ? { fieldKey: 'accountId', operator: 'is_none_of', value: values }
      : { fieldKey: 'accountId', operator: 'is_any_of', value: values.length ? values : [null] };
  }
  if (node.fieldKey === 'probability' || node.fieldKey === 'amount') {
    const num = Number(node.value.trim().replace(/[%,$\s]/g, ''));
    if (!Number.isFinite(num)) return null;
    return { fieldKey: node.fieldKey, operator: negate ? 'is_not' : 'eq', value: num };
  }
  return node;
}

async function rewriteDealsFilterQuery(raw) {
  const { parseFilterQueryParam } = require('../filterQueryCompiler');
  const ast = parseFilterQueryParam(raw);
  if (!ast) return raw;
  return JSON.stringify(await rewriteDealsFilterNode(ast));
}

async function buildDealsListQuery(req) {
  let query = { organizationId: req.user.organizationId, deletedAt: null };

  const { applyListSharingToQuery } = require('../sharingQueryUtils');
  applyListSharingToQuery(query, req, 'deals');

  if (req.query.stage) query.stage = req.query.stage;
  if (req.query.status) {
    const statuses = String(req.query.status).split(',').map((s) => s.trim()).filter(Boolean);
    query.status = statuses.length > 1 ? { $in: statuses } : statuses[0];
  }
  if (req.query.lifecycleState) query.lifecycleState = req.query.lifecycleState;
  if (req.query.priority) query.priority = req.query.priority;
  if (req.query.assignedTo) {
    query.assignedTo =
      req.query.assignedTo === 'me' ? req.user._id : req.query.assignedTo;
  }
  if (req.query.contactId) query.contactId = req.query.contactId;
  if (req.query.accountId) {
    if (mongoose.Types.ObjectId.isValid(req.query.accountId)) {
      query.accountId = new mongoose.Types.ObjectId(req.query.accountId);
    } else {
      query.accountId = req.query.accountId;
    }
  }
  if (req.query.pipeline) query.pipeline = req.query.pipeline;

  const { buildSearchOrConditions } = require('../searchRelevance');
  const directSearchTerm = req.query.search ? String(req.query.search).trim() : '';
  if (directSearchTerm) {
    query.$or = buildSearchOrConditions(directSearchTerm, ['name', 'description']);
  }

  if (req.query.fromDate || req.query.toDate) {
    query.expectedCloseDate = {};
    if (req.query.fromDate) {
      query.expectedCloseDate.$gte = new Date(req.query.fromDate);
    }
    if (req.query.toDate) {
      query.expectedCloseDate.$lte = new Date(req.query.toDate);
    }
  }

  const params = req.query.filterQuery
    ? { ...req.query, filterQuery: await rewriteDealsFilterQuery(req.query.filterQuery) }
    : req.query;
  const { applyListFilterQueryParam } = require('../listFilterQuery');
  query = applyListFilterQueryParam(query, params, 'deals', { userId: req.user?._id });

  return query;
}

module.exports = {
  buildDealsListQuery,
};
