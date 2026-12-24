const AnalyticsAlert = require('../../models/AnalyticsAlert');
const AnalyticsReportView = require('../../models/AnalyticsReportView');
const AnalyticsReport = require('../../models/AnalyticsReport');
const User = require('../../models/User');
const { runAnalyticsReportWithLogging } = require('./analyticsExecutionService');
const { materializeRuntimePermissionsOnUser } = require('../runtimePermissionResolver');
const { runWithOrganizationTenantContext } = require('../../utils/runWithOrganizationTenant');
const { evaluateAlertsForView } = require('./analyticsAlertEvaluator');
const { acquireSchedulerLock } = require('../../lib/schedulerLock');

const ALERT_SCHEDULER_INTERVAL_MS = 15 * 60 * 1000;
let schedulerTimer = null;

async function evaluateAlertForSchedule(alert) {
  return runWithOrganizationTenantContext(alert.organizationId, async () => {
    const view = await AnalyticsReportView.findOne({
      _id: alert.viewId,
      organizationId: alert.organizationId,
      deletedAt: null,
    }).lean();
    if (!view) return;

    const report = await AnalyticsReport.findOne({
      _id: view.reportId,
      organizationId: alert.organizationId,
      status: 'published',
    }).lean();
    if (!report) return;

    const user = await User.findById(alert.ownerId);
    if (!user) return;
    await materializeRuntimePermissionsOnUser(user);

    const { result } = await runAnalyticsReportWithLogging(report, {
      organizationId: alert.organizationId,
      user,
      preview: false,
    });

    await evaluateAlertsForView({ organizationId: alert.organizationId, view, result });
  });
}

async function runScheduledAlertEvaluation() {
  const acquired = await acquireSchedulerLock('analytics-alert', 14 * 60 * 1000);
  if (!acquired) return;

  const alerts = await AnalyticsAlert.find({ status: 'active' })
    .select('_id organizationId viewId ownerId')
    .limit(200)
    .lean();

  for (const alert of alerts) {
    try {
      await evaluateAlertForSchedule(alert);
    } catch (err) {
      console.warn('[analyticsAlertScheduler] alert evaluation failed:', alert._id, err?.message || err);
    }
  }
}

function startAnalyticsAlertScheduler() {
  if (schedulerTimer) return;
  schedulerTimer = setInterval(() => {
    runScheduledAlertEvaluation().catch((err) => {
      console.error('[analyticsAlertScheduler] run failed:', err?.message || err);
    });
  }, ALERT_SCHEDULER_INTERVAL_MS);

  if (typeof schedulerTimer.unref === 'function') {
    schedulerTimer.unref();
  }

  setTimeout(() => {
    runScheduledAlertEvaluation().catch((err) => {
      console.error('[analyticsAlertScheduler] initial run failed:', err?.message || err);
    });
  }, 30_000);
}

function stopAnalyticsAlertScheduler() {
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
  }
}

module.exports = {
  runScheduledAlertEvaluation,
  startAnalyticsAlertScheduler,
  stopAnalyticsAlertScheduler,
};
