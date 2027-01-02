const AnalyticsReport = require('../../models/AnalyticsReport');
const AnalyticsReportView = require('../../models/AnalyticsReportView');
const AnalyticsDashboard = require('../../models/AnalyticsDashboard');
const { ANALYTICS_WIDGET_TEMPLATES } = require('../../constants/analyticsWidgetTemplates');
const { SALES_OVERVIEW_TEMPLATE } = require('../../constants/analyticsDashboardTemplates');
const {
  createDefaultView,
  viewDocFromWidget,
  sanitizeViewConfig,
} = require('../../controllers/analyticsReportViewController');

function slugify(name, fallback = 'asset') {
  return String(name || fallback)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 80);
}

async function ensureUniqueApiName(organizationId, base, model) {
  let apiName = base;
  let suffix = 1;
  while (suffix < 50) {
    const exists = await model.findOne({ organizationId, apiName, status: { $ne: 'archived' } })
      .select('_id')
      .lean();
    if (!exists) return apiName;
    apiName = `${base}_${suffix}`;
    suffix += 1;
  }
  return `${base}_${Date.now()}`;
}

async function createPublishedReportFromPreset(organizationId, userId, preset, suffix = '') {
  const apiName =
    preset.apiName ||
    (await ensureUniqueApiName(organizationId, slugify(`${preset.name}${suffix}`), AnalyticsReport));

  const report = await AnalyticsReport.create({
    organizationId,
    name: preset.name,
    apiName,
    type: preset.type || 'summary',
    primaryModule: preset.primaryModule,
    relatedModules: preset.relatedModules || [],
    selectedFields: preset.selectedFields || [],
    rowGroups: preset.rowGroups || null,
    aggregations: preset.aggregations || null,
    filterTree: preset.filterTree || null,
    calculatedFields: preset.calculatedFields || null,
    appKey: preset.appKey || null,
    filterLogic: 'AND',
    status: 'published',
    version: 1,
    publishedAt: new Date(),
    visibility: 'organization',
    ownerId: userId,
    createdBy: userId,
  });

  return report;
}

/**
 * Lazy-seed default HELPDESK app dashboard when none exists (A8 migration).
 */
async function ensureDefaultAppDashboard(organizationId, userId, appKey) {
  const normalizedAppKey = String(appKey || '').trim().toUpperCase();
  if (!normalizedAppKey) return null;

  const existing = await AnalyticsDashboard.findOne({
    organizationId,
    status: 'published',
    category: 'app',
    appKey: normalizedAppKey,
  })
    .sort({ isDefault: -1, updatedAt: -1 })
    .lean();

  if (existing) return existing;

  if (normalizedAppKey !== 'HELPDESK' && normalizedAppKey !== 'SALES') return null;

  const templateKeys =
    normalizedAppKey === 'SALES'
      ? ['pipeline_by_stage', 'open_deals_kpi']
      : ['cases_by_priority', 'cases_by_status'];

  const tiles = [];
  for (const preset of templateKeys.map((key) => ANALYTICS_WIDGET_TEMPLATES.find((t) => t.templateKey === key))) {
    if (!preset?.reportPreset) continue;
    const report = await createPublishedReportFromPreset(organizationId, userId, {
      ...preset.reportPreset,
      appKey: normalizedAppKey,
    });
    await createDefaultView(report, userId);
    const view = await AnalyticsReportView.create(viewDocFromWidget(preset, report, userId));
    const index = tiles.length;
    tiles.push({ viewId: view._id, layout: { x: (index % 2) * 6, y: Math.floor(index / 2) * 4, w: 6, h: 4 } });
  }

  if (!tiles.length) return null;

  const apiName = await ensureUniqueApiName(
    organizationId,
    normalizedAppKey === 'SALES' ? 'sales_app_dashboard' : 'helpdesk_app_dashboard',
    AnalyticsDashboard
  );

  const dashboard = await AnalyticsDashboard.create({
    organizationId,
    name: normalizedAppKey === 'SALES' ? 'Sales Analytics' : 'Helpdesk Analytics',
    apiName,
    description:
      normalizedAppKey === 'SALES'
        ? 'Default Sales app dashboard (platform analytics)'
        : 'Default Helpdesk app dashboard (platform analytics)',
    category: 'app',
    appKey: normalizedAppKey,
    templateKey: normalizedAppKey === 'SALES' ? 'sales_pipeline' : 'helpdesk_sla',
    layout: [],
    tiles,
    variables: [
      {
        key: 'dateRange',
        type: 'dateRange',
        label: 'Date range',
        default: { preset: 'last30days' },
      },
    ],
    isDefault: true,
    status: 'published',
    version: 1,
    publishedAt: new Date(),
    visibility: 'organization',
    allowViewerDateChange: true,
    ownerId: userId,
    createdBy: userId,
    widgetCount: tiles.length,
  });

  return dashboard.toObject();
}

const TEMPLATE_REF_KEYS = ['targetViewRef', 'tabViewRefs'];

function withoutTemplateRefs(display) {
  if (!display) return display;
  const out = { ...display };
  for (const key of TEMPLATE_REF_KEYS) delete out[key];
  return out;
}

/**
 * Idempotent: returns the existing Sales Overview dashboard, otherwise reuses reports seeded
 * under the template apiName prefix (safe to re-run after a partial failure).
 */
async function seedSalesOverviewDashboard(organizationId, userId) {
  const template = SALES_OVERVIEW_TEMPLATE;
  const existing = await AnalyticsDashboard.findOne({
    organizationId,
    templateKey: template.templateKey,
    status: { $ne: 'archived' },
  }).lean();
  if (existing) return existing;

  const viewByRef = new Map();
  const pendingRefs = [];
  for (const preset of template.reports) {
    const apiName = `${template.templateKey}_${preset.key}`;
    let report = await AnalyticsReport.findOne({ organizationId, apiName, status: { $ne: 'archived' } });
    if (!report) {
      report = await createPublishedReportFromPreset(organizationId, userId, {
        ...preset,
        apiName,
        appKey: 'SALES',
      });
      await createDefaultView(report, userId);
    }
    for (const viewPreset of preset.views) {
      const ref = `${preset.key}.${viewPreset.key}`;
      const config = { ...viewPreset.config, display: withoutTemplateRefs(viewPreset.config.display) };
      const view =
        (await AnalyticsReportView.findOne({ organizationId, reportId: report._id, name: viewPreset.name, deletedAt: null })) ||
        (await AnalyticsReportView.create({
          organizationId,
          reportId: report._id,
          appKey: 'SALES',
          name: viewPreset.name,
          type: viewPreset.type,
          config: sanitizeViewConfig(config),
          createdBy: userId,
        }));
      viewByRef.set(ref, view);
      if (viewPreset.config.display?.targetViewRef || viewPreset.config.display?.tabViewRefs) {
        pendingRefs.push({ view, display: viewPreset.config.display });
      }
    }
  }

  const idOf = (ref) => {
    const view = viewByRef.get(ref);
    if (!view) throw new Error(`Unknown template view ref: ${ref}`);
    return String(view._id);
  };
  for (const { view, display } of pendingRefs) {
    view.config = sanitizeViewConfig({
      ...view.toObject().config,
      display: {
        ...withoutTemplateRefs(display),
        ...(display.targetViewRef ? { targetViewId: idOf(display.targetViewRef) } : {}),
        ...(display.tabViewRefs ? { tabViewIds: display.tabViewRefs.map(idOf) } : {}),
      },
    });
    await view.save();
  }

  const tiles = template.tiles.map((tile) => ({ viewId: viewByRef.get(tile.view)._id, layout: tile.layout }));
  const dashboard = await AnalyticsDashboard.create({
    organizationId,
    name: template.name,
    apiName: await ensureUniqueApiName(organizationId, template.templateKey, AnalyticsDashboard),
    description: 'Sales Overview built from reports and widgets',
    category: 'team',
    templateKey: template.templateKey,
    layout: [],
    tiles,
    variables: [{ key: 'dateRange', type: 'dateRange', label: 'Date range', default: { preset: 'last30days' } }],
    status: 'published',
    version: 1,
    publishedAt: new Date(),
    visibility: 'organization',
    allowViewerDateChange: true,
    ownerId: userId,
    createdBy: userId,
    widgetCount: tiles.length,
  });
  return dashboard.toObject();
}

module.exports = {
  ensureDefaultAppDashboard,
  seedSalesOverviewDashboard,
};
