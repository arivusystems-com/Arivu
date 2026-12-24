const { getProjection } = require('../moduleProjectionResolver');
const { applyProjectionFilter } = require('../appProjectionQuery');
const { addCalendar, endOfDay, getPresetRange, startOfDay } = require('../timeZone');

/**
 * Build a Mongo date-range condition from list query params for a field prefix
 * (e.g. dueDate → dueDatePreset / dueDateOp / dueDateFrom / …).
 * @returns {object|'EMPTY'|null}
 */
function buildDateFieldQuery(fieldPrefix, queryParams) {
  const now = new Date();
  const preset = queryParams[`${fieldPrefix}Preset`];
  const op = queryParams[`${fieldPrefix}Op`];
  const rawSingle = queryParams[fieldPrefix];
  const singleDate = (rawSingle && String(rawSingle) !== 'null') ? rawSingle : null;
  const from = (queryParams[`${fieldPrefix}From`] && String(queryParams[`${fieldPrefix}From`]) !== 'null')
    ? queryParams[`${fieldPrefix}From`]
    : null;
  const to = (queryParams[`${fieldPrefix}To`] && String(queryParams[`${fieldPrefix}To`]) !== 'null')
    ? queryParams[`${fieldPrefix}To`]
    : null;
  const days = parseInt(queryParams[`${fieldPrefix}Days`], 10);

  if (preset) {
    if (preset === 'fromNow') return { $gte: now };
    if (preset === 'beforeNow') return { $lte: new Date(now.getTime() - 1000) };
    const range = getPresetRange(preset);
    return range ? { $gte: range.start, $lte: range.end } : null;
  }

  if (op === 'empty') {
    return 'EMPTY';
  }
  if (op === 'notEmpty') {
    return { $exists: true, $ne: null };
  }
  if (op === 'lastDays' && !Number.isNaN(days) && days >= 1) {
    return { $gte: startOfDay(addCalendar(now, -days, 'days')), $lte: now };
  }
  if (op === 'nextDays' && !Number.isNaN(days) && days >= 1) {
    return { $gte: startOfDay(now), $lte: endOfDay(addCalendar(now, days, 'days')) };
  }
  if (op === 'on' && singleDate) {
    const start = startOfDay(singleDate);
    return start ? { $gte: start, $lte: endOfDay(singleDate) } : null;
  }
  if (op === 'before' && (singleDate || to)) {
    const end = endOfDay(singleDate || to);
    return end ? { $lte: end } : null;
  }
  if (op === 'after' && (singleDate || from)) {
    const start = startOfDay(singleDate || from);
    return start ? { $gte: start } : null;
  }
  if (op === 'between' && from && to) {
    const start = startOfDay(from);
    const end = endOfDay(to);
    return start && end ? { $gte: start, $lte: end } : null;
  }

  if (singleDate && !op) {
    const start = startOfDay(singleDate);
    return start ? { $gte: start, $lte: endOfDay(singleDate) } : null;
  }
  return null;
}

function buildDueDateQuery(queryParams) {
  return buildDateFieldQuery('dueDate', queryParams);
}

function appendDateFieldCondition(query, fieldName, queryParams, fieldPrefix = fieldName) {
  const condition = buildDateFieldQuery(fieldPrefix, queryParams);
  if (condition === 'EMPTY') {
    return {
      $and: [
        query,
        { $or: [{ [fieldName]: null }, { [fieldName]: { $exists: false } }] },
      ],
    };
  }
  if (condition) {
    query[fieldName] = condition;
  }
  return query;
}

function buildTasksListQuery(req) {
  const {
    status,
    priority,
    assignedTo,
    projectId,
    contactId,
    organizationId,
    overdue,
    open,
    dueToday,
    search,
  } = req.query;

  let query = { organizationId: req.user.organizationId, deletedAt: null };

  if (status) query.status = status;
  if (priority) query.priority = priority;
  if (assignedTo) {
    if (assignedTo === 'unassigned' || assignedTo === 'null') {
      query = {
        $and: [
          query,
          { $or: [{ assignedTo: null }, { assignedTo: { $exists: false } }] },
        ],
      };
    } else {
      query.assignedTo = assignedTo === 'me' ? req.user._id : assignedTo;
    }
  }
  if (projectId) query.projectId = projectId;
  if (contactId) {
    query['relatedTo.type'] = 'contact';
    query['relatedTo.id'] = contactId;
  }
  if (organizationId) {
    query['relatedTo.type'] = 'organization';
    query['relatedTo.id'] = organizationId;
  }

  query = appendDateFieldCondition(query, 'dueDate', req.query);
  query = appendDateFieldCondition(query, 'createdAt', req.query);
  query = appendDateFieldCondition(query, 'updatedAt', req.query);

  if (overdue === 'true') {
    query.dueDate = { $lt: startOfDay() };
    query.status = { $nin: ['completed', 'cancelled'] };
  }

  if (open === 'true' || dueToday === 'true') {
    query.status = { $nin: ['completed', 'cancelled'] };
  }

  if (dueToday === 'true') {
    query.dueDate = { $gte: startOfDay(), $lte: endOfDay() };
  }

  const { buildSearchOrConditions } = require('../searchRelevance');
  const directSearchTerm = search ? String(search).trim() : '';
  if (directSearchTerm) {
    query.$or = buildSearchOrConditions(directSearchTerm, ['title', 'description', 'tags']);
  }

  const appKey = req.appKey || 'SALES';
  const moduleKey = 'tasks';
  const projectionMeta = getProjection(appKey, moduleKey);
  query = applyProjectionFilter({
    appKey,
    moduleKey,
    baseQuery: query,
    projectionMeta,
  });

  const { applyListFilterQueryParam } = require('../listFilterQuery');
  query = applyListFilterQueryParam(query, req.query, 'tasks', { userId: req.user?._id });

  return query;
}

module.exports = {
  buildDateFieldQuery,
  buildDueDateQuery,
  buildTasksListQuery,
};
