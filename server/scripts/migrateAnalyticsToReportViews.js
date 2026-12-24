#!/usr/bin/env node
'use strict';

/**
 * Idempotent: drafts → published, report appKey backfill, default Table view per report,
 * widgets → report views, alerts + Platform Home items → views, dashboard layouts → tiles.
 *
 *   node scripts/migrateAnalyticsToReportViews.js
 *   node scripts/migrateAnalyticsToReportViews.js --dry-run
 */

require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const mongoose = require('mongoose');
const Organization = require('../models/Organization');
const dbConnectionManager = require('../utils/databaseConnectionManager');
const { runWithTenantContext } = require('../utils/tenantContext');

const dryRun = process.argv.includes('--dry-run');
const clamp = (n, min, max, fallback) => (Number.isFinite(Number(n)) ? Math.min(Math.max(Number(n), min), max) : fallback);

async function migrateTenant(organizationId) {
  const AnalyticsReport = require('../models/AnalyticsReport');
  const AnalyticsReportView = require('../models/AnalyticsReportView');
  const AnalyticsWidget = require('../models/AnalyticsWidget');
  const AnalyticsDashboard = require('../models/AnalyticsDashboard');
  const { listTenantAnalyticsModules } = require('../services/analytics/analyticsModuleCatalogService');
  const { createDefaultView, viewDocFromWidget } = require('../controllers/analyticsReportViewController');

  const stats = { published: 0, appKeys: 0, defaultViews: 0, widgetViews: 0, alerts: 0, homeLayouts: 0, dashboards: 0 };
  const status = { status: 'draft' };

  if (!dryRun) {
    stats.published += (await AnalyticsReport.updateMany({ organizationId, ...status }, { $set: { status: 'published' } })).modifiedCount;
    stats.published += (await AnalyticsDashboard.updateMany({ organizationId, ...status }, { $set: { status: 'published' } })).modifiedCount;
  }

  const appKeyByModule = new Map(
    (await listTenantAnalyticsModules(organizationId)).map((mod) => [mod.moduleKey, mod.appKey || null])
  );
  const reports = await AnalyticsReport.find({ organizationId }).select('_id organizationId primaryModule appKey ownerId createdBy').lean();
  const reportById = new Map();

  for (const report of reports) {
    const appKey = report.appKey || appKeyByModule.get(report.primaryModule) || null;
    if (appKey && !report.appKey) {
      stats.appKeys += 1;
      if (!dryRun) await AnalyticsReport.updateOne({ _id: report._id, organizationId }, { $set: { appKey } });
    }
    const normalized = { ...report, appKey };
    reportById.set(String(report._id), normalized);

    const hasDefault = await AnalyticsReportView.exists({ organizationId, reportId: report._id, isDefault: true, deletedAt: null });
    if (!hasDefault) {
      stats.defaultViews += 1;
      if (!dryRun) await createDefaultView(normalized, report.ownerId || report.createdBy);
    }
  }

  const viewByWidget = new Map(
    (await AnalyticsReportView.find({ organizationId, legacyWidgetId: { $ne: null } }).select('_id legacyWidgetId').lean()).map(
      (view) => [String(view.legacyWidgetId), view._id]
    )
  );
  const widgets = await AnalyticsWidget.find({ organizationId, status: { $ne: 'archived' }, reportId: { $ne: null } }).lean();

  for (const widget of widgets) {
    const report = reportById.get(String(widget.reportId));
    if (!report || viewByWidget.has(String(widget._id))) continue;
    stats.widgetViews += 1;
    if (dryRun) continue;
    const view = await AnalyticsReportView.create(viewDocFromWidget(widget, report, widget.ownerId || widget.createdBy));
    viewByWidget.set(String(widget._id), view._id);
  }

  const AnalyticsAlert = require('../models/AnalyticsAlert');
  const legacyAlerts = await AnalyticsAlert.collection
    .find({ organizationId, widgetId: { $exists: true }, viewId: { $exists: false } })
    .project({ _id: 1, widgetId: 1 })
    .toArray();
  for (const alert of legacyAlerts) {
    const viewId = viewByWidget.get(String(alert.widgetId));
    stats.alerts += 1;
    if (dryRun) continue;
    await AnalyticsAlert.collection.updateOne(
      { _id: alert._id, organizationId },
      viewId ? { $set: { viewId }, $unset: { widgetId: '' } } : { $set: { status: 'paused' }, $unset: { widgetId: '' } }
    );
  }

  const UserPreferences = require('../models/UserPreferences');
  const remapHomeItems = (items) => {
    let changed = false;
    const next = (items || []).flatMap((item) => {
      if (item.type !== 'analytics' || !item.widgetId) return [item];
      changed = true;
      const viewId = viewByWidget.get(String(item.widgetId));
      const { widgetId, ...rest } = item;
      return viewId ? [{ ...rest, viewId: String(viewId) }] : [];
    });
    return changed ? next : null;
  };
  const prefs = await UserPreferences.collection
    .find({ 'platformHomeLayout.items': { $elemMatch: { type: 'analytics', widgetId: { $type: 'string' } } } })
    .project({ _id: 1, 'platformHomeLayout.items': 1 })
    .toArray();
  for (const pref of prefs) {
    const items = remapHomeItems(pref.platformHomeLayout?.items);
    if (!items) continue;
    stats.homeLayouts += 1;
    if (!dryRun) await UserPreferences.collection.updateOne({ _id: pref._id }, { $set: { 'platformHomeLayout.items': items } });
  }
  const org = await Organization.collection.findOne({ _id: organizationId }, { projection: { 'settings.platformHomeDefaultLayout.items': 1 } });
  const orgItems = remapHomeItems(org?.settings?.platformHomeDefaultLayout?.items);
  if (orgItems) {
    stats.homeLayouts += 1;
    if (!dryRun) await Organization.collection.updateOne({ _id: organizationId }, { $set: { 'settings.platformHomeDefaultLayout.items': orgItems } });
  }

  const dashboards = await AnalyticsDashboard.find({
    organizationId,
    'layout.0': { $exists: true },
    $or: [{ tiles: { $exists: false } }, { tiles: { $size: 0 } }],
  })
    .select('_id layout')
    .lean();

  for (const dashboard of dashboards) {
    const tiles = (Array.isArray(dashboard.layout) ? dashboard.layout : [])
      .filter((item) => item && viewByWidget.has(String(item.widgetId)))
      .map((item) => ({
        viewId: viewByWidget.get(String(item.widgetId)),
        layout: {
          x: clamp(item.x, 0, 11, 0),
          y: clamp(item.y, 0, 10000, 0),
          w: clamp(item.w, 1, 12, 6),
          h: clamp(item.h, 1, 12, 4),
        },
        titleOverride: item.title || null,
      }));
    if (!tiles.length) continue;
    stats.dashboards += 1;
    if (!dryRun) await AnalyticsDashboard.updateOne({ _id: dashboard._id, organizationId }, { $set: { tiles } });
  }

  return stats;
}

async function main() {
  const uri = process.env.MONGODB_URI || process.env.MONGO_URI;
  if (!uri) {
    console.error('MONGODB_URI is not set');
    process.exit(1);
  }

  await mongoose.connect(uri);
  await dbConnectionManager.initializeMasterConnection();

  const tenants = await Organization.find({ isTenant: true, isActive: { $ne: false } }).select('_id name database').lean();

  for (const tenant of tenants) {
    const dbName = tenant.database?.initialized ? tenant.database.name : null;
    try {
      let stats;
      if (dbName) {
        const conn = await dbConnectionManager.getOrganizationConnection(dbName);
        if (conn.readyState !== 1) await conn.asPromise();
        stats = await runWithTenantContext(
          { organizationId: tenant._id, connection: conn, databaseName: dbName },
          () => migrateTenant(tenant._id)
        );
      } else {
        stats = await migrateTenant(tenant._id);
      }
      console.log(`${dryRun ? '[dry-run] ' : ''}${tenant.name || tenant._id}:`, stats);
    } catch (error) {
      console.error(`Failed ${tenant.name || tenant._id}:`, error.message);
    }
  }

  await mongoose.disconnect();
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { migrateTenant };
