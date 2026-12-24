const crypto = require('crypto');
const AnalyticsReport = require('../models/AnalyticsReport');
const AnalyticsReportView = require('../models/AnalyticsReportView');
const AnalyticsDashboard = require('../models/AnalyticsDashboard');
const { buildOrgPermissionContext } = require('../services/runtimePermissionResolver');
const { runAnalyticsReportCore } = require('../services/analytics/analyticsExecutionService');
const {
  canViewReport,
  assertReportViewAccess,
  assertReportEditAccess,
  passesVisibility,
  buildReportAccessContext,
  buildReportListVisibilityFilter,
  userBypassesReportSharing,
} = require('../services/analytics/analyticsReportAccessService');
const { normalizeGroupFields } = require('../services/analytics/analyticsEngine');
const { evaluateAlertsForView } = require('../services/analytics/analyticsAlertEvaluator');
const { ANALYTICS_REPORT_VIEW_TYPES, ANALYTICS_CHART_TYPES } = require('../constants/analytics');

const VIEW_EDITABLE_FIELDS = ['name', 'type', 'config', 'isDefault'];
const TILE_DATA_CONCURRENCY = 4;
const MAX_TILES = 40;

function handleError(res, error, fallbackMessage) {
  const status = error.statusCode || 400;
  if (status >= 500 || !error.statusCode) console.error(fallbackMessage, error);
  return res.status(status).json({ success: false, message: error.message || fallbackMessage, code: error.code });
}

function httpError(statusCode, message, code) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  return err;
}

function executionContext(req, runtimeFilters) {
  return {
    user: req.user,
    organizationId: req.user.organizationId,
    orgContext: req.organization ? buildOrgPermissionContext(req.organization) : undefined,
    runtimeFilters: runtimeFilters || undefined,
  };
}

function buildDateRangeRuntimeFilters(dateRange) {
  if (!dateRange || typeof dateRange !== 'object') return null;
  const fieldKey = String(dateRange.field || 'createdAt');
  const children = [];
  if (dateRange.from) children.push({ fieldKey, operator: 'gte', value: dateRange.from });
  if (dateRange.to) children.push({ fieldKey, operator: 'lte', value: dateRange.to });
  return children.length ? { logic: 'AND', children } : null;
}

function andFilters(...filters) {
  const children = filters.filter(Boolean);
  if (!children.length) return null;
  return children.length === 1 ? children[0] : { logic: 'AND', children };
}

async function loadReport(req, reportId) {
  const report = await AnalyticsReport.findOne({
    _id: reportId,
    organizationId: req.user.organizationId,
    status: { $ne: 'archived' },
  }).lean();
  if (!report) throw httpError(404, 'Report not found', 'REPORT_NOT_FOUND');
  return report;
}

function pickViewFields(body = {}) {
  const out = {};
  for (const key of VIEW_EDITABLE_FIELDS) {
    if (body[key] !== undefined) out[key] = body[key];
  }
  if (out.type && !ANALYTICS_REPORT_VIEW_TYPES.includes(out.type)) {
    throw httpError(400, 'Invalid view type', 'INVALID_VIEW_TYPE');
  }
  return out;
}

async function createDefaultView(report, userId) {
  return AnalyticsReportView.create({
    organizationId: report.organizationId,
    reportId: report._id,
    appKey: report.appKey || null,
    name: 'Table',
    type: 'table',
    isDefault: true,
    createdBy: userId,
  });
}

function viewDocFromWidget(widget, report, userId) {
  const mapping = widget.columnMapping || {};
  const type = ['kpi', 'table'].find((t) => widget.type === t || widget.chartType === t) || 'chart';
  const measure = widget.kpiValueField || mapping.metric;
  return {
    organizationId: report.organizationId,
    reportId: report._id,
    appKey: report.appKey || null,
    name: widget.name || 'Chart',
    type,
    config: {
      chartType: type === 'chart' ? (ANALYTICS_CHART_TYPES.includes(widget.chartType) ? widget.chartType : 'bar') : null,
      dimensions: mapping.dimension ? [mapping.dimension] : [],
      measures: measure ? [measure] : [],
      series: mapping.series || null,
      colors: widget.colorPalette || [],
    },
    legacyWidgetId: widget._id || null,
    createdBy: userId,
  };
}

async function listViews(req, res) {
  try {
    const report = await loadReport(req, req.params.reportId);
    await assertReportViewAccess(req.user, report, req.user.organizationId);
    const views = await AnalyticsReportView.find({
      organizationId: req.user.organizationId,
      reportId: report._id,
      deletedAt: null,
    })
      .sort({ isDefault: -1, createdAt: 1 })
      .lean();
    return res.json({ success: true, data: views });
  } catch (error) {
    return handleError(res, error, 'Error listing report views');
  }
}

async function createView(req, res) {
  try {
    const report = await loadReport(req, req.params.reportId);
    await assertReportEditAccess(req.user, report, req.user.organizationId);
    const fields = pickViewFields(req.body);
    if (!String(fields.name || '').trim()) throw httpError(400, 'name is required', 'NAME_REQUIRED');
    const view = await AnalyticsReportView.create({
      ...fields,
      isDefault: false,
      organizationId: req.user.organizationId,
      reportId: report._id,
      appKey: report.appKey || null,
      createdBy: req.user._id,
    });
    return res.status(201).json({ success: true, data: view });
  } catch (error) {
    return handleError(res, error, 'Error creating report view');
  }
}

async function updateView(req, res) {
  try {
    const report = await loadReport(req, req.params.reportId);
    await assertReportEditAccess(req.user, report, req.user.organizationId);
    const { isDefault, ...fields } = pickViewFields(req.body);
    const view = await AnalyticsReportView.findOneAndUpdate(
      { _id: req.params.viewId, organizationId: req.user.organizationId, reportId: report._id, deletedAt: null },
      { $set: { ...fields, updatedBy: req.user._id } },
      { new: true, runValidators: true }
    ).lean();
    if (!view) throw httpError(404, 'View not found', 'VIEW_NOT_FOUND');
    return res.json({ success: true, data: view });
  } catch (error) {
    return handleError(res, error, 'Error updating report view');
  }
}

async function deleteView(req, res) {
  try {
    const report = await loadReport(req, req.params.reportId);
    await assertReportEditAccess(req.user, report, req.user.organizationId);
    const view = await AnalyticsReportView.findOne({
      _id: req.params.viewId,
      organizationId: req.user.organizationId,
      reportId: report._id,
      deletedAt: null,
    });
    if (!view) throw httpError(404, 'View not found', 'VIEW_NOT_FOUND');
    if (view.isDefault) throw httpError(400, 'The default view cannot be deleted', 'DEFAULT_VIEW_LOCKED');
    view.deletedAt = new Date();
    view.updatedBy = req.user._id;
    await view.save();
    await AnalyticsDashboard.updateMany(
      { organizationId: req.user.organizationId, 'tiles.viewId': view._id },
      { $pull: { tiles: { viewId: view._id } } }
    );
    return res.json({ success: true });
  } catch (error) {
    return handleError(res, error, 'Error deleting report view');
  }
}

/** Widget picker: views on reports the user can see, optionally limited to one app. */
async function listViewCatalog(req, res) {
  try {
    const organizationId = req.user.organizationId;
    const reportQuery = {
      ...(await buildReportListVisibilityFilter(req.user, organizationId)),
      status: { $ne: 'archived' },
    };
    const appKey = String(req.query.appKey || '').trim().toUpperCase();
    if (appKey) reportQuery.appKey = appKey;
    const q = String(req.query.q || '').trim();
    if (q) reportQuery.name = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');

    const reports = await AnalyticsReport.find(reportQuery)
      .select('_id name primaryModule appKey')
      .sort({ updatedAt: -1 })
      .limit(200)
      .lean();
    const reportIds = reports.map((r) => r._id);
    const views = await AnalyticsReportView.find({ organizationId, reportId: { $in: reportIds }, deletedAt: null })
      .select('_id reportId name type config.chartType isDefault')
      .lean();
    const viewsByReport = new Map();
    for (const view of views) {
      const key = String(view.reportId);
      if (!viewsByReport.has(key)) viewsByReport.set(key, []);
      viewsByReport.get(key).push(view);
    }
    const data = reports
      .map((report) => ({ ...report, views: viewsByReport.get(String(report._id)) || [] }))
      .filter((report) => report.views.length);
    return res.json({ success: true, data });
  } catch (error) {
    return handleError(res, error, 'Error loading widget catalog');
  }
}

async function runReport(req, res) {
  try {
    const report = await loadReport(req, req.params.reportId);
    await assertReportViewAccess(req.user, report, req.user.organizationId);
    const result = await runAnalyticsReportCore(report, executionContext(req, req.body?.runtimeFilters));
    return res.json({ success: true, data: result });
  } catch (error) {
    return handleError(res, error, 'Error running report');
  }
}

async function runView(req, res) {
  try {
    const view = await AnalyticsReportView.findOne({
      _id: req.params.viewId,
      organizationId: req.user.organizationId,
      deletedAt: null,
    }).lean();
    if (!view) throw httpError(404, 'Widget not found', 'VIEW_NOT_FOUND');
    const report = await loadReport(req, view.reportId);
    await assertReportViewAccess(req.user, report, req.user.organizationId);
    const result = await runAnalyticsReportCore(report, executionContext(req, req.body?.runtimeFilters));
    evaluateAlertsForView({ organizationId: req.user.organizationId, view, result }).catch((err) =>
      console.error('[analyticsAlertEvaluator]', err)
    );
    return res.json({
      success: true,
      data: { view, report: { _id: report._id, name: report.name, primaryModule: report.primaryModule }, result },
    });
  } catch (error) {
    return handleError(res, error, 'Error running widget');
  }
}

function drillFilterFor(fieldKey, value) {
  if (value === null || value === undefined || value === '') return { fieldKey, operator: 'is_empty' };
  return { fieldKey, operator: 'eq', value };
}

/**
 * Drill: rebuild the query from {field,value} pairs. Fields are restricted to the report's
 * own grouping/drill path, and tenant + record scope are re-applied by the engine.
 */
async function drillReport(req, res) {
  try {
    const report = await loadReport(req, req.params.reportId);
    await assertReportViewAccess(req.user, report, req.user.organizationId);

    const selectedKeys = (report.selectedFields || [])
      .map((f) => (typeof f === 'string' ? f : f?.field || f?.fieldKey))
      .filter(Boolean);
    const allowedFields = new Set([
      ...normalizeGroupFields(report.rowGroups),
      ...normalizeGroupFields(report.columnGroups),
      ...(report.drillPath || []),
      ...selectedKeys,
    ]);
    const path = Array.isArray(req.body?.path) ? req.body.path.slice(0, 5) : [];
    for (const step of path) {
      if (!step || !allowedFields.has(String(step.field))) {
        throw httpError(400, 'Drill field is not part of this report', 'INVALID_DRILL_FIELD');
      }
    }

    const drillFilters = path.length
      ? { logic: 'AND', children: path.map((step) => drillFilterFor(String(step.field), step.value)) }
      : null;
    const used = new Set(path.map((step) => String(step.field)));
    const drillOrder = report.drillPath?.length ? report.drillPath : normalizeGroupFields(report.rowGroups);
    const nextField = req.body?.nextField
      ? String(req.body.nextField)
      : drillOrder.find((field) => !used.has(field)) || null;
    if (nextField && !allowedFields.has(nextField)) {
      throw httpError(400, 'Drill field is not part of this report', 'INVALID_DRILL_FIELD');
    }

    const drilled = nextField
      ? { ...report, _id: undefined, type: 'summary', rowGroups: [nextField], columnGroups: null }
      : { ...report, _id: undefined, type: 'tabular', rowGroups: null, columnGroups: null, aggregations: null };

    const result = await runAnalyticsReportCore(
      drilled,
      executionContext(req, andFilters(req.body?.runtimeFilters, drillFilters))
    );
    return res.json({ success: true, data: { ...result, drill: { path, nextField, level: nextField ? 'group' : 'records' } } });
  } catch (error) {
    return handleError(res, error, 'Error drilling report');
  }
}

// --- Dashboards ------------------------------------------------------------

async function canViewDashboard(req, dashboard) {
  if (dashboard.category === 'app') return true;
  const context = await buildReportAccessContext(req.user, req.user.organizationId);
  return passesVisibility(req.user, { ...dashboard, status: 'published' }, context);
}

function canEditDashboard(req, dashboard) {
  if (userBypassesReportSharing(req.user)) return true;
  if (dashboard.category === 'app') return false;
  return String(dashboard.ownerId) === String(req.user._id);
}

async function loadDashboard(req, { edit = false } = {}) {
  const dashboard = await AnalyticsDashboard.findOne({
    _id: req.params.id,
    organizationId: req.user.organizationId,
    status: { $ne: 'archived' },
  }).lean();
  if (!dashboard) throw httpError(404, 'Dashboard not found', 'DASHBOARD_NOT_FOUND');
  if (!(await canViewDashboard(req, dashboard))) {
    throw httpError(403, 'You do not have access to this dashboard', 'DASHBOARD_ACCESS_DENIED');
  }
  if (edit && !canEditDashboard(req, dashboard)) {
    throw httpError(403, 'You do not have permission to edit this dashboard', 'DASHBOARD_EDIT_DENIED');
  }
  return dashboard;
}

async function addTiles(req, res) {
  try {
    const dashboard = await loadDashboard(req, { edit: true });
    const viewIds = [...new Set((req.body?.viewIds || []).map(String))];
    if (!viewIds.length) throw httpError(400, 'viewIds is required', 'VIEW_IDS_REQUIRED');
    if ((dashboard.tiles || []).length + viewIds.length > MAX_TILES) {
      throw httpError(400, `A dashboard can hold at most ${MAX_TILES} widgets`, 'TILE_LIMIT');
    }

    const views = await AnalyticsReportView.find({
      _id: { $in: viewIds },
      organizationId: req.user.organizationId,
      deletedAt: null,
    }).lean();
    if (views.length !== viewIds.length) throw httpError(404, 'One or more widgets were not found', 'VIEW_NOT_FOUND');

    const reports = await AnalyticsReport.find({
      _id: { $in: [...new Set(views.map((v) => String(v.reportId)))] },
      organizationId: req.user.organizationId,
    }).lean();
    const reportById = new Map(reports.map((r) => [String(r._id), r]));
    for (const view of views) {
      const report = reportById.get(String(view.reportId));
      if (!report || !(await canViewReport(req.user, report, req.user.organizationId))) {
        throw httpError(403, 'You do not have access to one of the selected widgets', 'REPORT_ACCESS_DENIED');
      }
      if (dashboard.category === 'app' && String(report.appKey || '').toUpperCase() !== String(dashboard.appKey || '').toUpperCase()) {
        throw httpError(400, 'App dashboards only accept widgets from the same app', 'APP_MISMATCH');
      }
    }

    const maxY = (dashboard.tiles || []).reduce((acc, t) => Math.max(acc, (t.layout?.y || 0) + (t.layout?.h || 0)), 0);
    const tiles = views.map((view, index) => ({
      viewId: view._id,
      layout: { x: (index % 3) * 4, y: maxY + Math.floor(index / 3) * 3, w: 4, h: 3 },
    }));
    const updated = await AnalyticsDashboard.findOneAndUpdate(
      { _id: dashboard._id, organizationId: req.user.organizationId },
      { $push: { tiles: { $each: tiles } }, $set: { updatedBy: req.user._id } },
      { new: true }
    ).lean();
    return res.json({ success: true, data: updated });
  } catch (error) {
    return handleError(res, error, 'Error adding widgets');
  }
}

async function saveTiles(req, res) {
  try {
    const dashboard = await loadDashboard(req, { edit: true });
    const existing = new Map((dashboard.tiles || []).map((t) => [String(t._id), t]));
    const tiles = (Array.isArray(req.body?.tiles) ? req.body.tiles : [])
      .filter((t) => existing.has(String(t._id)))
      .map((t) => ({
        _id: existing.get(String(t._id))._id,
        viewId: existing.get(String(t._id)).viewId,
        layout: {
          x: Math.max(Number(t.layout?.x) || 0, 0),
          y: Math.max(Number(t.layout?.y) || 0, 0),
          w: Math.min(Math.max(Number(t.layout?.w) || 4, 1), 12),
          h: Math.min(Math.max(Number(t.layout?.h) || 3, 1), 12),
        },
        titleOverride: t.titleOverride ? String(t.titleOverride).slice(0, 120) : null,
        filterOverride: t.filterOverride || null,
      }));
    const updated = await AnalyticsDashboard.findOneAndUpdate(
      { _id: dashboard._id, organizationId: req.user.organizationId },
      { $set: { tiles, updatedBy: req.user._id, ...(req.body?.globalFilters !== undefined ? { globalFilters: req.body.globalFilters } : {}) } },
      { new: true, runValidators: true }
    ).lean();
    return res.json({ success: true, data: updated });
  } catch (error) {
    return handleError(res, error, 'Error saving dashboard');
  }
}

function filterHash(filter) {
  return filter ? crypto.createHash('sha1').update(JSON.stringify(filter)).digest('hex') : '';
}

async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await fn(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

/** Tiles sharing a report + filter run one query. Access is re-checked per report for `req.user`. */
async function computeTileData(req, dashboard, globalFilter) {
  const tiles = dashboard.tiles || [];
  const organizationId = req.user.organizationId;
  const views = await AnalyticsReportView.find({
    _id: { $in: tiles.map((t) => t.viewId) },
    organizationId,
    deletedAt: null,
  }).lean();
  const viewById = new Map(views.map((v) => [String(v._id), v]));
  const reports = await AnalyticsReport.find({
    _id: { $in: [...new Set(views.map((v) => String(v.reportId)))] },
    organizationId,
    status: { $ne: 'archived' },
  }).lean();
  const reportById = new Map(reports.map((r) => [String(r._id), r]));

  const jobs = new Map();
  const tileJobKey = new Map();
  const tileState = new Map();

  for (const tile of tiles) {
    const tileId = String(tile._id);
    const view = viewById.get(String(tile.viewId));
    const report = view && reportById.get(String(view.reportId));
    if (!report) {
      tileState.set(tileId, { status: 'removed' });
      continue;
    }
    if (!(await canViewReport(req.user, report, organizationId))) {
      tileState.set(tileId, { status: 'no_access' });
      continue;
    }
    const runtimeFilters = andFilters(globalFilter, tile.filterOverride);
    const key = `${report._id}:${filterHash(runtimeFilters)}`;
    if (!jobs.has(key)) jobs.set(key, { report, runtimeFilters });
    tileJobKey.set(tileId, key);
  }

  const entries = [...jobs.entries()];
  const outcomes = await mapWithConcurrency(entries, TILE_DATA_CONCURRENCY, async ([, job]) => {
    try {
      return { ok: true, result: await runAnalyticsReportCore(job.report, executionContext(req, job.runtimeFilters)) };
    } catch (error) {
      return { ok: false, status: error.statusCode === 403 ? 'no_access' : 'error', message: error.message };
    }
  });
  const outcomeByKey = new Map(entries.map(([key], i) => [key, outcomes[i]]));

  return tiles.map((tile) => {
    const tileId = String(tile._id);
    const view = viewById.get(String(tile.viewId)) || null;
    const report = view ? reportById.get(String(view.reportId)) : null;
    const state = tileState.get(tileId);
    const base = {
      tileId,
      view,
      report: report ? { _id: report._id, name: report.name, primaryModule: report.primaryModule, appKey: report.appKey } : null,
    };
    if (state) return { ...base, ...state };
    const outcome = outcomeByKey.get(tileJobKey.get(tileId));
    if (!outcome.ok) return { ...base, status: outcome.status, message: outcome.message };
    evaluateAlertsForView({ organizationId, view, result: outcome.result }).catch((err) =>
      console.error('[analyticsAlertEvaluator]', err)
    );
    return { ...base, status: 'ok', result: outcome.result };
  });
}

async function getDashboardData(req, res) {
  try {
    const dashboard = await loadDashboard(req);
    const data = await computeTileData(req, dashboard, req.body?.globalFilters ?? dashboard.globalFilters ?? null);
    return res.json({ success: true, data });
  } catch (error) {
    return handleError(res, error, 'Error loading dashboard data');
  }
}

async function duplicateToMine(req, res) {
  try {
    const source = await loadDashboard(req);
    const name = String(req.body?.name || `${source.name} (copy)`).trim().slice(0, 120);
    const apiName = `${name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 60)}_${Date.now()}`;
    const copy = await AnalyticsDashboard.create({
      organizationId: req.user.organizationId,
      name,
      apiName,
      category: 'personal',
      status: 'published',
      visibility: 'private',
      ownerId: req.user._id,
      createdBy: req.user._id,
      layout: [],
      tiles: (source.tiles || []).map(({ viewId, layout, titleOverride, filterOverride }) => ({
        viewId,
        layout,
        titleOverride,
        filterOverride,
      })),
      globalFilters: source.globalFilters || null,
      sourceDashboardId: source._id,
    });
    return res.status(201).json({ success: true, data: copy });
  } catch (error) {
    return handleError(res, error, 'Error duplicating dashboard');
  }
}

module.exports = {
  createDefaultView,
  viewDocFromWidget,
  listViews,
  createView,
  updateView,
  deleteView,
  listViewCatalog,
  runReport,
  runView,
  drillReport,
  canViewDashboard,
  canEditDashboard,
  addTiles,
  saveTiles,
  getDashboardData,
  computeTileData,
  buildDateRangeRuntimeFilters,
  duplicateToMine,
};
