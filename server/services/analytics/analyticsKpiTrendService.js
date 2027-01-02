const AnalyticsDashboard = require('../../models/AnalyticsDashboard');
const AnalyticsReport = require('../../models/AnalyticsReport');
const AnalyticsReportView = require('../../models/AnalyticsReportView');
const AnalyticsSnapshot = require('../../models/AnalyticsSnapshot');
const User = require('../../models/User');
const { runAnalyticsReportWithLogging } = require('./analyticsExecutionService');
const { materializeRuntimePermissionsOnUser } = require('../runtimePermissionResolver');
const { runWithOrganizationTenantContext } = require('../../utils/runWithOrganizationTenant');
const { acquireSchedulerLock } = require('../../lib/schedulerLock');

const SNAPSHOT_INTERVAL_MS = 60 * 60 * 1000;
const TREND_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
let schedulerTimer = null;

function measureTotals(result, measure, dimension) {
  const isCount = measure === '__count';
  const byGroup = new Map();
  let total = 0;
  for (const row of result?.rows || []) {
    const value = isCount ? 1 : Number(row[measure]) || 0;
    total += value;
    if (dimension) {
      const key = String(row[dimension] ?? '—');
      byGroup.set(key, (byGroup.get(key) || 0) + value);
    }
  }
  if (isCount && result?.meta?.totalRows != null) total = result.meta.totalRows;
  return { total, byGroup };
}

function periodKeyFor(date) {
  return date.toISOString().slice(0, 10);
}

/**
 * Dimensionless delta KPIs get a trend: date-scoped views are regrouped weekly on their
 * dashboard date field (full history); point-in-time views (`dashboardDateField: 'none'`)
 * read daily snapshots.
 */
function kpiTrendMode(view) {
  if (view?.type !== 'kpi' || view.config?.dimensions?.length) return null;
  if (view.config?.variant && view.config.variant !== 'delta') return null;
  const dateField = view.config?.display?.dashboardDateField;
  if (dateField === 'none') return { mode: 'snapshot' };
  return { mode: 'live', dateField: dateField || 'createdAt' };
}

function weeklyTrendReport(report, dateField) {
  return { ...report, rowGroups: [{ field: dateField, dateGranularity: 'week' }], cacheEnabled: false };
}

function trendFromGroupedResult(result, dateField, measure) {
  return (result?.rows || [])
    .filter((row) => row[dateField] != null)
    .map((row) => ({ period: row[dateField], value: Number(row[measure]) || 0 }))
    .sort((a, b) => new Date(a.period) - new Date(b.period));
}

async function loadSnapshotTrends(organizationId, viewIds) {
  const trends = new Map();
  if (!viewIds.length) return trends;
  const rows = await AnalyticsSnapshot.find({
    organizationId,
    kind: 'kpi_daily',
    viewId: { $in: viewIds },
    periodKey: { $gte: periodKeyFor(new Date(Date.now() - TREND_DAYS * DAY_MS)) },
  })
    .select('viewId periodKey value')
    .sort({ periodKey: 1 })
    .lean();
  for (const row of rows) {
    const key = String(row.viewId);
    if (!trends.has(key)) trends.set(key, []);
    trends.get(key).push({ period: row.periodKey, value: row.value });
  }
  return trends;
}

/** Runs as the report owner (same model as schedules/alerts); readers still need report access. */
async function captureOrganizationSnapshots(organizationId, views, periodKey) {
  return runWithOrganizationTenantContext(organizationId, async () => {
    const targetIds = views.map((v) => v.config?.display?.targetViewId).filter(Boolean);
    const targetViews = targetIds.length
      ? await AnalyticsReportView.find({ _id: { $in: targetIds }, organizationId, deletedAt: null }).lean()
      : [];
    const targetById = new Map(targetViews.map((v) => [String(v._id), v]));
    const reportIds = [...new Set([...views, ...targetViews].map((v) => String(v.reportId)))];
    const reports = await AnalyticsReport.find({
      _id: { $in: reportIds },
      organizationId,
      status: { $ne: 'archived' },
    }).lean();
    const reportById = new Map(reports.map((r) => [String(r._id), r]));
    const resultByReport = new Map();

    const totalFor = async (view) => {
      const report = reportById.get(String(view.reportId));
      if (!report) return null;
      const key = String(report._id);
      if (!resultByReport.has(key)) {
        const owner = await User.findById(report.ownerId);
        if (!owner) {
          resultByReport.set(key, null);
        } else {
          await materializeRuntimePermissionsOnUser(owner);
          const { result } = await runAnalyticsReportWithLogging(report, { organizationId, user: owner, preview: false });
          resultByReport.set(key, result);
        }
      }
      const result = resultByReport.get(key);
      return result ? measureTotals(result, view.config?.measures?.[0] || '__count').total : null;
    };

    for (const view of views) {
      try {
        let value = await totalFor(view);
        const display = view.config?.display || {};
        if (value !== null && display.valueFormat === 'ratio' && display.targetViewId) {
          const targetView = targetById.get(String(display.targetViewId));
          const target = targetView ? await totalFor(targetView) : null;
          value = target ? value / target : null;
        }
        if (value === null) continue;
        await AnalyticsSnapshot.updateOne(
          { organizationId, kind: 'kpi_daily', viewId: view._id, periodKey },
          { $set: { reportId: view.reportId, value, status: 'success', capturedAt: new Date() } },
          { upsert: true }
        );
      } catch (err) {
        console.warn('[analyticsKpiTrend] snapshot failed:', String(view._id), err?.message || err);
      }
    }
  });
}

async function runKpiSnapshotCapture() {
  const acquired = await acquireSchedulerLock('analytics-kpi-snapshot', 55 * 60 * 1000);
  if (!acquired) return;

  const periodKey = periodKeyFor(new Date());
  const dashboards = await AnalyticsDashboard.find({ status: { $ne: 'archived' } })
    .select('organizationId tiles.viewId')
    .lean();
  const viewIds = [...new Set(dashboards.flatMap((d) => (d.tiles || []).map((t) => String(t.viewId))))];
  if (!viewIds.length) return;

  const views = (await AnalyticsReportView.find({ _id: { $in: viewIds }, type: 'kpi', deletedAt: null }).lean())
    .filter((view) => kpiTrendMode(view)?.mode === 'snapshot');
  const captured = new Set(
    (await AnalyticsSnapshot.find({ kind: 'kpi_daily', periodKey, viewId: { $in: views.map((v) => v._id) } })
      .select('viewId')
      .lean()).map((s) => String(s.viewId))
  );

  const byOrg = new Map();
  for (const view of views) {
    if (captured.has(String(view._id))) continue;
    const orgKey = String(view.organizationId);
    if (!byOrg.has(orgKey)) byOrg.set(orgKey, []);
    byOrg.get(orgKey).push(view);
  }

  for (const [organizationId, orgViews] of byOrg) {
    try {
      await captureOrganizationSnapshots(organizationId, orgViews, periodKey);
    } catch (err) {
      console.warn('[analyticsKpiTrend] org capture failed:', organizationId, err?.message || err);
    }
  }
}

function startAnalyticsKpiSnapshotScheduler() {
  if (schedulerTimer) return;
  const run = () =>
    runKpiSnapshotCapture().catch((err) => console.error('[analyticsKpiTrend] run failed:', err?.message || err));
  schedulerTimer = setInterval(run, SNAPSHOT_INTERVAL_MS);
  if (typeof schedulerTimer.unref === 'function') schedulerTimer.unref();
  setTimeout(run, 60_000);
}

function stopAnalyticsKpiSnapshotScheduler() {
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
  }
}

module.exports = {
  measureTotals,
  kpiTrendMode,
  weeklyTrendReport,
  trendFromGroupedResult,
  loadSnapshotTrends,
  runKpiSnapshotCapture,
  startAnalyticsKpiSnapshotScheduler,
  stopAnalyticsKpiSnapshotScheduler,
};
