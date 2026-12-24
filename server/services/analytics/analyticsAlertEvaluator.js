const mongoose = require('mongoose');
const Notification = require('../../models/Notification');
const User = require('../../models/User');
const AnalyticsAlert = require('../../models/AnalyticsAlert');
const { ANALYTICS_ALERT_COOLDOWN_MS } = require('../../constants/analyticsAlert');
const { sendSystemEmail } = require('../emailService');
const {
  extractMetricFromResult,
  evaluateThresholdOperator,
  formatOperatorLabel,
} = require('./analyticsMetricUtils');

async function deliverAlertNotifications(alert, view, metricValue, organizationId) {
  const recipientIds = (alert.recipientUserIds || []).map((id) => String(id));
  if (!recipientIds.length) return;

  const users = await User.find({
    _id: { $in: recipientIds },
    organizationId,
  })
    .select('_id email firstName lastName')
    .lean();

  const widgetName = view?.name || 'Widget';
  const opLabel = formatOperatorLabel(alert.operator);
  const title = `Analytics alert: ${alert.name}`;
  const body = `${widgetName} metric is ${metricValue} (threshold ${opLabel} ${alert.threshold}).`;

  for (const user of users) {
    if (alert.notifyInApp) {
      try {
        await Notification.create({
          userId: user._id,
          organizationId: new mongoose.Types.ObjectId(organizationId),
          appKey: 'PLATFORM',
          eventType: 'ANALYTICS_ALERT_TRIGGERED',
          title,
          body,
          channel: 'IN_APP',
          source: 'SYSTEM',
          entity: {
            type: 'analytics_alert',
            id: alert._id,
          },
        });
      } catch (err) {
        console.warn('[analyticsAlertEvaluator] Notification.create failed:', err?.message || err);
      }
    }

    if (alert.notifyEmail && user.email) {
      try {
        await sendSystemEmail({
          to: user.email,
          subject: title,
          text: body,
          html: `<p>${body}</p>`,
        });
      } catch (err) {
        console.warn('[analyticsAlertEvaluator] sendSystemEmail failed:', err?.message || err);
      }
    }
  }
}

async function evaluateAlertsForView({ organizationId, view, result }) {
  if (!organizationId || !view?._id || !result) return;

  const alerts = await AnalyticsAlert.find({ organizationId, viewId: view._id, status: 'active' }).lean();
  if (!alerts.length) return;

  const dimension = view.config?.dimensions?.[0];
  const measure = view.config?.measures?.[0];
  for (const alert of alerts) {
    const metricValue = measure === '__count'
      ? result?.meta?.totalRows ?? result?.rows?.length ?? 0
      : extractMetricFromResult(result, alert.metricField, { dimension, metric: measure }, measure);

    if (!evaluateThresholdOperator(metricValue, alert.operator, alert.threshold)) continue;

    if (
      alert.lastTriggeredAt &&
      Date.now() - new Date(alert.lastTriggeredAt).getTime() < ANALYTICS_ALERT_COOLDOWN_MS
    ) {
      continue;
    }

    await deliverAlertNotifications(alert, view, metricValue, organizationId);
    await AnalyticsAlert.updateOne(
      { _id: alert._id },
      { $set: { lastTriggeredAt: new Date(), lastTriggeredValue: metricValue } }
    );
  }
}

module.exports = {
  evaluateAlertsForView,
};
