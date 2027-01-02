const crypto = require('crypto');
const { isValidObjectId } = require('mongoose');
const AnalyticsReport = require('../models/AnalyticsReport');
const AnalyticsReportView = require('../models/AnalyticsReportView');
const AnalyticsDashboard = require('../models/AnalyticsDashboard');
const ModuleDefinition = require('../models/ModuleDefinition');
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
const {
  measureTotals,
  kpiTrendMode,
  weeklyTrendReport,
  trendFromGroupedResult,
  loadSnapshotTrends,
} = require('../services/analytics/analyticsKpiTrendService');
const { getPipelines, getStagesForPipeline } = require('../services/configRegistry');
const {
  ANALYTICS_REPORT_VIEW_TYPES,
  ANALYTICS_CHART_TYPES,
  ANALYTICS_VIEW_VARIANTS,
  ANALYTICS_WIDGET_ACCENTS,
  ANALYTICS_WIDGET_ICONS,
  ANALYTICS_COMPARISON_PERIODS,
  ANALYTICS_VALUE_FORMATS,
  ANALYTICS_COLUMN_FORMATS,
} = require('../constants/analytics');

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const ALLOWED_DISPLAY_KEYS = new Set([
  'icon',
  'accent',
  'subtitle',
  'comparisonPeriod',
  'comparisonDateField',
  'targetValue',
  'prefix',
  'suffix',
  'gaugeStyle',
  'rowDeltaMode',
  'metricSwitcher',
  'columnFormats',
  'sections',
  'valueFormat',
  'messageTemplate',
  'targetViewId',
  'tabViewIds',
  'dashboardDateField',
]);
const MAX_TAB_VIEWS = 4;
const FIELD_KEY_PATTERN = /^[A-Za-z_][\w.]{0,63}$/;
const ALLOWED_GAUGE_STYLES = new Set(['default', 'semicircle', 'segmented']);
const ALLOWED_ROW_DELTA_MODES = new Set(['share', 'comparison']);
const ALLOWED_COMPOSITE_SECTIONS = new Set(['kpi', 'chart', 'list']);

function assertNoForbiddenKeys(obj) {
  if (!obj || typeof obj !== 'object') return;
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw httpError(400, 'Invalid config key', 'INVALID_VIEW_CONFIG');
    }
  }
}

function sanitizeDisplayConfig(display) {
  if (display === null || display === undefined) return null;
  if (typeof display !== 'object' || Array.isArray(display)) {
    throw httpError(400, 'Invalid display config', 'INVALID_VIEW_CONFIG');
  }
  assertNoForbiddenKeys(display);
  const out = {};
  for (const [key, raw] of Object.entries(display)) {
    if (!ALLOWED_DISPLAY_KEYS.has(key)) {
      throw httpError(400, `Unsupported display key: ${key}`, 'INVALID_VIEW_CONFIG');
    }
    if (raw === null || raw === undefined || raw === '') continue;
    if (key === 'icon') {
      if (typeof raw !== 'string' || !ANALYTICS_WIDGET_ICONS.includes(raw)) {
        throw httpError(400, 'Invalid widget icon', 'INVALID_VIEW_CONFIG');
      }
      out.icon = raw;
    } else if (key === 'accent') {
      if (typeof raw !== 'string' || !ANALYTICS_WIDGET_ACCENTS.includes(raw)) {
        throw httpError(400, 'Invalid widget accent', 'INVALID_VIEW_CONFIG');
      }
      out.accent = raw;
    } else if (key === 'subtitle') {
      if (typeof raw !== 'string' || raw.length > 120) {
        throw httpError(400, 'Subtitle must be a string up to 120 chars', 'INVALID_VIEW_CONFIG');
      }
      out.subtitle = raw.trim();
    } else if (key === 'prefix' || key === 'suffix') {
      if (typeof raw !== 'string' || raw.length > 16) {
        throw httpError(400, `${key} must be a string up to 16 chars`, 'INVALID_VIEW_CONFIG');
      }
      out[key] = raw.trim();
    } else if (key === 'comparisonPeriod') {
      if (typeof raw !== 'string' || !ANALYTICS_COMPARISON_PERIODS.includes(raw)) {
        throw httpError(400, 'Invalid comparison period', 'INVALID_VIEW_CONFIG');
      }
      out.comparisonPeriod = raw;
    } else if (key === 'comparisonDateField') {
      if (typeof raw !== 'string' || !FIELD_KEY_PATTERN.test(raw)) {
        throw httpError(400, 'Invalid comparison date field', 'INVALID_VIEW_CONFIG');
      }
      out.comparisonDateField = raw;
    } else if (key === 'targetValue') {
      const n = Number(raw);
      if (!Number.isFinite(n) || n <= 0) {
        throw httpError(400, 'targetValue must be a positive number', 'INVALID_VIEW_CONFIG');
      }
      out.targetValue = n;
    } else if (key === 'gaugeStyle') {
      if (typeof raw !== 'string' || !ALLOWED_GAUGE_STYLES.has(raw)) {
        throw httpError(400, 'Invalid gauge style', 'INVALID_VIEW_CONFIG');
      }
      out.gaugeStyle = raw;
    } else if (key === 'rowDeltaMode') {
      if (typeof raw !== 'string' || !ALLOWED_ROW_DELTA_MODES.has(raw)) {
        throw httpError(400, 'Invalid rowDeltaMode', 'INVALID_VIEW_CONFIG');
      }
      out.rowDeltaMode = raw;
    } else if (key === 'valueFormat') {
      if (typeof raw !== 'string' || !ANALYTICS_VALUE_FORMATS.includes(raw)) {
        throw httpError(400, 'Invalid value format', 'INVALID_VIEW_CONFIG');
      }
      out.valueFormat = raw;
    } else if (key === 'messageTemplate') {
      if (typeof raw !== 'string' || raw.length > 200) {
        throw httpError(400, 'messageTemplate must be a string up to 200 chars', 'INVALID_VIEW_CONFIG');
      }
      out.messageTemplate = raw.trim();
    } else if (key === 'targetViewId') {
      if (typeof raw !== 'string' || !isValidObjectId(raw)) {
        throw httpError(400, 'Invalid targetViewId', 'INVALID_VIEW_CONFIG');
      }
      out.targetViewId = raw;
    } else if (key === 'tabViewIds') {
      if (!Array.isArray(raw) || raw.length > MAX_TAB_VIEWS || raw.some((id) => typeof id !== 'string' || !isValidObjectId(id))) {
        throw httpError(400, `tabViewIds must be up to ${MAX_TAB_VIEWS} view ids`, 'INVALID_VIEW_CONFIG');
      }
      out.tabViewIds = [...new Set(raw)];
    } else if (key === 'dashboardDateField') {
      if (typeof raw !== 'string' || (raw !== 'none' && !FIELD_KEY_PATTERN.test(raw))) {
        throw httpError(400, 'Invalid dashboardDateField', 'INVALID_VIEW_CONFIG');
      }
      out.dashboardDateField = raw;
    } else if (key === 'metricSwitcher') {
      out.metricSwitcher = Boolean(raw);
    } else if (key === 'columnFormats') {
      if (typeof raw !== 'object' || Array.isArray(raw)) {
        throw httpError(400, 'Invalid columnFormats', 'INVALID_VIEW_CONFIG');
      }
      assertNoForbiddenKeys(raw);
      const formats = {};
      for (const [col, fmt] of Object.entries(raw)) {
        if (typeof col !== 'string' || col.length > 64) {
          throw httpError(400, 'Invalid columnFormat key', 'INVALID_VIEW_CONFIG');
        }
        if (typeof fmt !== 'string' || !ANALYTICS_COLUMN_FORMATS.includes(fmt)) {
          throw httpError(400, 'Invalid columnFormat value', 'INVALID_VIEW_CONFIG');
        }
        formats[col] = fmt;
      }
      out.columnFormats = formats;
    } else if (key === 'sections') {
      if (!Array.isArray(raw) || raw.length > 4) {
        throw httpError(400, 'Invalid composite sections', 'INVALID_VIEW_CONFIG');
      }
      out.sections = raw.map((sec) => {
        if (typeof sec !== 'string' || !ALLOWED_COMPOSITE_SECTIONS.has(sec)) {
          throw httpError(400, 'Invalid composite section', 'INVALID_VIEW_CONFIG');
        }
        return sec;
      });
    }
  }
  return Object.keys(out).length ? out : null;
}

function sanitizeViewConfig(config) {
  if (config === null || config === undefined) return config;
  if (typeof config !== 'object' || Array.isArray(config)) {
    throw httpError(400, 'Invalid view config', 'INVALID_VIEW_CONFIG');
  }
  assertNoForbiddenKeys(config);
  const out = { ...config };
  if (out.chartType !== undefined && out.chartType !== null) {
    if (typeof out.chartType !== 'string' || !ANALYTICS_CHART_TYPES.includes(out.chartType)) {
      throw httpError(400, 'Invalid chart type', 'INVALID_CHART_TYPE');
    }
  }
  if (out.variant !== undefined && out.variant !== null) {
    if (typeof out.variant !== 'string' || !ANALYTICS_VIEW_VARIANTS.includes(out.variant)) {
      throw httpError(400, 'Invalid view variant', 'INVALID_VIEW_VARIANT');
    }
  }
  if (out.display !== undefined) {
    out.display = sanitizeDisplayConfig(out.display);
  }
  return out;
}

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
  if (out.config !== undefined) {
    out.config = sanitizeViewConfig(out.config);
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

const COMPARISON_CURRENT_PERIOD = Object.freeze({
  previous_week: 'this_week',
  previous_month: 'this_month',
  previous_quarter: 'this_quarter',
  previous_year: 'this_year',
});

function comparisonWindows(view) {
  const display = view?.config?.display;
  const current = COMPARISON_CURRENT_PERIOD[display?.comparisonPeriod];
  if (!current) return null;
  const fieldKey = display.comparisonDateField || 'createdAt';
  return {
    current: { fieldKey, operator: 'in_period', value: current },
    previous: { fieldKey, operator: 'in_period', value: display.comparisonPeriod },
  };
}

/** `previous_period`: the dashboard range shifted back by its own length (needs both bounds). */
function previousPeriodFilter(view, globalFilter) {
  const display = view?.config?.display || {};
  if (display.comparisonPeriod !== 'previous_period' || display.dashboardDateField === 'none') return null;
  const children = globalFilter?.children || [];
  const bound = (op) => children.find((c) => c?.operator === op && c.value && !Number.isNaN(Date.parse(c.value)));
  const from = bound('gte');
  const to = bound('lte');
  if (!from || !to) return null;
  const span = Date.parse(to.value) - Date.parse(from.value) + 1;
  if (span <= 0) return null;
  const shift = (c) =>
    c === from || c === to ? { ...c, value: new Date(Date.parse(c.value) - span).toISOString() } : c;
  return { ...globalFilter, children: children.map(shift) };
}

function computeDeltaPct(current, previous) {
  if (!Number.isFinite(previous) || previous === 0) return null;
  return Math.round(((current - previous) / Math.abs(previous)) * 1000) / 10;
}

function withComparison(view, result, previousResult) {
  if (!previousResult) return result;
  const measure = view.config?.measures?.[0] || '__count';
  const dimension = view.config?.dimensions?.[0];
  const current = measureTotals(result, measure, dimension);
  const previous = measureTotals(previousResult, measure, dimension);
  const byGroup = dimension
    ? Object.fromEntries(
        [...current.byGroup].map(([key, value]) => {
          const prev = previous.byGroup.get(key) || 0;
          return [key, { previousValue: prev, deltaPct: computeDeltaPct(value, prev) }];
        })
      )
    : undefined;
  return {
    ...result,
    meta: {
      ...result.meta,
      comparison: {
        period: view.config.display.comparisonPeriod,
        previousValue: previous.total,
        currentValue: current.total,
        deltaPct: computeDeltaPct(current.total, previous.total),
        ...(byGroup ? { byGroup } : {}),
      },
    },
  };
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
    const windows = comparisonWindows(view);
    const runtimeFilters = req.body?.runtimeFilters;
    const [rawResult, previousResult] = await Promise.all([
      runAnalyticsReportCore(report, executionContext(req, andFilters(runtimeFilters, windows?.current))),
      windows ? runAnalyticsReportCore(report, executionContext(req, andFilters(runtimeFilters, windows.previous))) : null,
    ]);
    const result = withComparison(view, rawResult, previousResult);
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

function remapFieldKey(node, from, to) {
  if (!node || typeof node !== 'object') return node;
  if (node.fieldKey) return node.fieldKey === from ? { ...node, fieldKey: to } : node;
  return Array.isArray(node.children)
    ? { ...node, children: node.children.map((child) => remapFieldKey(child, from, to)) }
    : node;
}

/** Dashboard date range targets `createdAt`; a view may remap it to another date field or opt out. */
function viewRuntimeFilters(view, globalFilter, override) {
  const dateField = view?.config?.display?.dashboardDateField;
  if (dateField === 'none') return andFilters(override);
  const scoped = dateField && globalFilter ? remapFieldKey(globalFilter, 'createdAt', dateField) : globalFilter;
  return andFilters(scoped, override);
}

function linkedViewIds(view) {
  const display = view?.config?.display || {};
  return [display.targetViewId, ...(display.tabViewIds || [])].filter(Boolean).map(String);
}

/**
 * Tiles (and their target/tab views) sharing a report + filter run one query.
 * Access is re-checked per report for `req.user`.
 */
async function computeTileData(req, dashboard, globalFilter) {
  const tiles = dashboard.tiles || [];
  const organizationId = req.user.organizationId;
  const findViews = (ids) =>
    AnalyticsReportView.find({ _id: { $in: ids }, organizationId, deletedAt: null }).lean();

  const views = await findViews(tiles.map((t) => t.viewId));
  const viewById = new Map(views.map((v) => [String(v._id), v]));
  const linkedIds = [...new Set(views.flatMap(linkedViewIds))].filter((id) => !viewById.has(id));
  if (linkedIds.length) {
    for (const v of await findViews(linkedIds)) viewById.set(String(v._id), v);
  }
  const reports = await AnalyticsReport.find({
    _id: { $in: [...new Set([...viewById.values()].map((v) => String(v.reportId)))] },
    organizationId,
    status: { $ne: 'archived' },
  }).lean();
  const reportById = new Map(reports.map((r) => [String(r._id), r]));

  const accessByReport = new Map();
  const canAccess = (report) => {
    const id = String(report._id);
    if (!accessByReport.has(id)) accessByReport.set(id, canViewReport(req.user, report, organizationId));
    return accessByReport.get(id);
  };

  const jobs = new Map();
  const enqueue = (report, runtimeFilters, variant = '') => {
    const key = `${report._id}:${variant}:${filterHash(runtimeFilters)}`;
    if (!jobs.has(key)) jobs.set(key, { report, runtimeFilters });
    return key;
  };
  const snapshotTrendViewIds = [];
  const plan = async (view, runtimeFilters, withTrend = false, previousRuntimeFilters = null) => {
    const report = view && reportById.get(String(view.reportId));
    if (!report) return { status: 'removed' };
    if (!(await canAccess(report))) return { status: 'no_access' };
    const windows = comparisonWindows(view);
    const trend = withTrend ? kpiTrendMode(view) : null;
    if (trend?.mode === 'snapshot') snapshotTrendViewIds.push(view._id);
    return {
      current: enqueue(report, andFilters(runtimeFilters, windows?.current)),
      previous: previousRuntimeFilters
        ? enqueue(report, previousRuntimeFilters)
        : windows ? enqueue(report, andFilters(runtimeFilters, windows.previous)) : null,
      trend: trend?.mode === 'live'
        ? { key: enqueue(weeklyTrendReport(report, trend.dateField), runtimeFilters, `trend:${trend.dateField}`), dateField: trend.dateField }
        : null,
    };
  };

  const tilePlans = [];
  for (const tile of tiles) {
    const view = viewById.get(String(tile.viewId));
    const display = view?.config?.display || {};
    const targetView = display.targetViewId ? viewById.get(String(display.targetViewId)) : null;
    const tabViews = (display.tabViewIds || []).map((id) => viewById.get(String(id))).filter(Boolean);
    const previousGlobal = previousPeriodFilter(view, globalFilter);
    tilePlans.push({
      main: await plan(
        view,
        viewRuntimeFilters(view, globalFilter, tile.filterOverride),
        !tabViews.length,
        previousGlobal ? viewRuntimeFilters(view, previousGlobal, tile.filterOverride) : null
      ),
      target: targetView ? await plan(targetView, viewRuntimeFilters(targetView, globalFilter, null)) : null,
      tabs: await Promise.all(
        tabViews.map(async (tabView) => ({
          view: tabView,
          plan: await plan(tabView, viewRuntimeFilters(tabView, globalFilter, tile.filterOverride)),
        }))
      ),
    });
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
  const snapshotTrends = await loadSnapshotTrends(organizationId, snapshotTrendViewIds);
  let stageRankPromise = null;
  const stageRank = () => {
    if (!stageRankPromise) {
      stageRankPromise = (async () => {
        const rank = new Map();
        for (const pipeline of await getPipelines()) {
          for (const stage of await getStagesForPipeline(pipeline.key)) {
            const value = String(stage.sourceStatusValue ?? '');
            if (value && !rank.has(value)) rank.set(value, rank.size);
          }
        }
        if (!rank.size) {
          const dealsModule = await ModuleDefinition.findOne({ organizationId, key: 'deals' }).select('fields').lean();
          const stageField = (dealsModule?.fields || []).find((field) => field.key === 'stage');
          for (const option of stageField?.options || []) {
            const value = String(option?.value ?? '');
            if (value && !rank.has(value)) rank.set(value, rank.size);
          }
        }
        return rank;
      })();
    }
    return stageRankPromise;
  };
  const orderStageRows = async (view, result) => {
    const report = reportById.get(String(view.reportId));
    if (report?.primaryModule !== 'deals' || view.config?.dimensions?.[0] !== 'stage') return result;
    const rank = await stageRank();
    if (!rank.size) return result;
    const position = (row) => rank.get(String(row.stage ?? '')) ?? Number.MAX_SAFE_INTEGER;
    return { ...result, rows: [...(result.rows || [])].sort((a, b) => position(a) - position(b)) };
  };
  const trendFor = (view, viewPlan) => {
    if (viewPlan.trend) {
      const outcome = outcomeByKey.get(viewPlan.trend.key);
      const measure = view.config?.measures?.[0] || '__count';
      return outcome?.ok ? trendFromGroupedResult(outcome.result, viewPlan.trend.dateField, measure) : null;
    }
    return kpiTrendMode(view)?.mode === 'snapshot' ? snapshotTrends.get(String(view._id)) || [] : null;
  };

  const resolve = (view, viewPlan) => {
    if (viewPlan.status) return { status: viewPlan.status };
    const outcome = outcomeByKey.get(viewPlan.current);
    if (!outcome.ok) return { status: outcome.status, message: outcome.message };
    const previous = viewPlan.previous ? outcomeByKey.get(viewPlan.previous) : null;
    return { status: 'ok', result: withComparison(view, outcome.result, previous?.ok ? previous.result : null) };
  };

  return Promise.all(tiles.map(async (tile, index) => {
    const view = viewById.get(String(tile.viewId)) || null;
    const report = view ? reportById.get(String(view.reportId)) : null;
    const { main, target, tabs } = tilePlans[index];
    const base = {
      tileId: String(tile._id),
      view,
      report: report ? { _id: report._id, name: report.name, primaryModule: report.primaryModule, appKey: report.appKey } : null,
    };
    const resolved = resolve(view, main);
    if (resolved.status !== 'ok') return { ...base, ...resolved };

    let { result } = resolved;
    const targetView = target && viewById.get(String(view.config.display.targetViewId));
    const targetResolved = target ? resolve(targetView, target) : null;
    if (targetResolved?.status === 'ok') {
      const measure = targetView.config?.measures?.[0] || '__count';
      result = { ...result, meta: { ...result.meta, target: measureTotals(targetResolved.result, measure).total } };
    }
    const trend = tabs.length ? null : trendFor(view, main);
    if (trend) result = { ...result, meta: { ...result.meta, trend } };
    result = await orderStageRows(view, result);
    evaluateAlertsForView({ organizationId, view, result }).catch((err) =>
      console.error('[analyticsAlertEvaluator]', err)
    );
    return {
      ...base,
      status: 'ok',
      result,
      ...(tabs.length ? { tabs: tabs.map((tab) => ({ view: tab.view, ...resolve(tab.view, tab.plan) })) } : {}),
    };
  }));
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
  sanitizeViewConfig,
};
