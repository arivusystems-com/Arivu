const AnalyticsDashboard = require('../models/AnalyticsDashboard');
const AnalyticsReport = require('../models/AnalyticsReport');
const { ANALYTICS_DASHBOARD_TEMPLATES } = require('../constants/analyticsDashboardTemplates');
const {
  ensureDefaultAppDashboard,
  seedSalesOverviewDashboard,
} = require('../services/analytics/analyticsAppDashboardSeedService');
const { canCertifyAnalyticsAssets } = require('../services/analytics/analyticsCertificationService');
const { recordDashboardView } = require('../services/analytics/analyticsUsageService');
const {
  buildReportListVisibilityFilter,
  userBypassesReportSharing,
  assertReportEditAccess,
} = require('../services/analytics/analyticsReportAccessService');
const {
  canViewDashboard,
  canEditDashboard,
  computeTileData,
  buildDateRangeRuntimeFilters,
} = require('./analyticsReportViewController');

function slugifyApiName(name) {
  return String(name || 'dashboard')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 80);
}

async function ensureUniqueDashboardApiName(organizationId, apiName, excludeId = null) {
  const query = { organizationId, apiName, status: { $ne: 'archived' } };
  if (excludeId) query._id = { $ne: excludeId };
  const existing = await AnalyticsDashboard.findOne(query).select('_id').lean();
  if (existing) {
    const err = new Error('apiName already exists for this organization');
    err.code = 'DUPLICATE_API_NAME';
    err.statusCode = 409;
    throw err;
  }
}

function handleError(res, error, fallbackMessage) {
  const status = error.statusCode || (error.code === 'DUPLICATE_API_NAME' ? 409 : 400);
  console.error(fallbackMessage, error);
  return res.status(status).json({
    success: false,
    message: error.message || fallbackMessage,
    code: error.code,
  });
}

const DEFAULT_VARIABLES = Object.freeze([
  {
    key: 'dateRange',
    type: 'dateRange',
    label: 'Date range',
    default: { preset: 'last30days' },
  },
]);

async function listDashboards(req, res) {
  try {
    const organizationId = req.user.organizationId;
    const visibility = await buildReportListVisibilityFilter(req.user, organizationId);
    const query = {
      organizationId,
      status: req.query.status || { $ne: 'archived' },
      $and: [{ $or: [{ category: 'app' }, ...(visibility.$or || [{}])] }],
    };

    if (req.query.category) query.category = req.query.category;
    const requestedAppKey = req.query.appKey ? String(req.query.appKey).trim() : '';
    if (requestedAppKey && requestedAppKey.toUpperCase() !== 'PLATFORM') {
      query.appKey = requestedAppKey;
    }
    if (req.query.mine === 'true') query.ownerId = req.user._id;
    if (req.query.shared === 'true') {
      query.ownerId = { $ne: req.user._id };
      query.category = { $ne: 'app' };
    }

    if (req.query.search) {
      const regex = new RegExp(String(req.query.search).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      query.$and.push({ $or: [{ name: regex }, { apiName: regex }, { tags: regex }] });
    }

    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const limit = Math.min(parseInt(req.query.limit, 10) || 50, 200);
    const skip = (page - 1) * limit;

    const [data, total, statusCounts] = await Promise.all([
      AnalyticsDashboard.find(query)
        .sort({ updatedAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate('ownerId', 'firstName lastName email')
        .lean(),
      AnalyticsDashboard.countDocuments(query),
      AnalyticsDashboard.aggregate([
        { $match: query },
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ]),
    ]);

    const byStatus = Object.fromEntries(
      (statusCounts || []).map((row) => [String(row._id || ''), row.count])
    );

    return res.json({
      success: true,
      data: data.map((d) => ({ ...d, canEdit: canEditDashboard(req, d) })),
      meta: { page, perPage: limit, total, totalPages: Math.ceil(total / limit) },
      pagination: {
        currentPage: page,
        totalPages: Math.ceil(total / limit) || 1,
        totalRecords: total,
        limit,
      },
      listStatistics: {
        totalDashboards: total,
        draft: byStatus.draft || 0,
        published: byStatus.published || 0,
        archived: byStatus.archived || 0,
      },
    });
  } catch (error) {
    return handleError(res, error, 'Error fetching analytics dashboards');
  }
}

async function createDashboard(req, res) {
  try {
    const organizationId = req.user.organizationId;
    if (req.body?.templateKey === 'sales_overview') {
      if (!userBypassesReportSharing(req.user)) {
        return res.status(403).json({ success: false, message: 'Only administrators can install this template' });
      }
      return res.status(201).json({ success: true, data: await seedSalesOverviewDashboard(organizationId, req.user._id) });
    }
    const name = String(req.body?.name || '').trim();
    if (!name) {
      return res.status(400).json({ success: false, message: 'name is required' });
    }

    const category = req.body?.category || 'personal';
    if (category === 'app') {
      if (!userBypassesReportSharing(req.user)) {
        return res.status(403).json({ success: false, message: 'Only administrators can create app dashboards' });
      }
      if (!req.body?.appKey) {
        return res.status(400).json({ success: false, message: 'appKey is required for app dashboards' });
      }
    }

    const apiName = String(req.body?.apiName || slugifyApiName(name)).trim();
    await ensureUniqueDashboardApiName(organizationId, apiName);

    const dashboard = await AnalyticsDashboard.create({
      name,
      apiName,
      description: req.body?.description || null,
      category,
      appKey: category === 'app' ? String(req.body.appKey).toUpperCase() : null,
      templateKey: req.body?.templateKey || null,
      variables: req.body?.variables ?? DEFAULT_VARIABLES,
      visibility: req.body?.visibility || 'private',
      organizationId,
      ownerId: req.user._id,
      createdBy: req.user._id,
      status: 'published',
      version: 1,
    });

    const populated = await AnalyticsDashboard.findById(dashboard._id)
      .populate('ownerId', 'firstName lastName email');

    return res.status(201).json({ success: true, data: populated });
  } catch (error) {
    return handleError(res, error, 'Error creating analytics dashboard');
  }
}

async function getDashboardById(req, res) {
  try {
    const dashboard = await AnalyticsDashboard.findOne({
      _id: req.params.id,
      organizationId: req.user.organizationId,
    })
      .populate('ownerId', 'firstName lastName email')
      .lean();

    if (!dashboard) {
      return res.status(404).json({ success: false, message: 'Dashboard not found' });
    }
    if (!(await canViewDashboard(req, { ...dashboard, ownerId: dashboard.ownerId?._id || dashboard.ownerId }))) {
      return res.status(403).json({ success: false, message: 'You do not have access to this dashboard' });
    }

    return res.json({ success: true, data: dashboard });
  } catch (error) {
    return handleError(res, error, 'Error fetching analytics dashboard');
  }
}

async function updateDashboard(req, res) {
  try {
    const dashboard = await AnalyticsDashboard.findOne({
      _id: req.params.id,
      organizationId: req.user.organizationId,
    });

    if (!dashboard) {
      return res.status(404).json({ success: false, message: 'Dashboard not found' });
    }

    if (dashboard.status === 'archived') {
      return res.status(400).json({ success: false, message: 'Archived dashboards cannot be edited' });
    }
    if (!canEditDashboard(req, dashboard)) {
      return res.status(403).json({ success: false, message: 'You do not have permission to edit this dashboard' });
    }

    const blocked = [
      '_id',
      'organizationId',
      'createdBy',
      'createdAt',
      'widgetCount',
      'viewCount',
      'lastViewedAt',
      'ownerId',
      'category',
      'appKey',
      'tiles',
      'layout',
      'sourceDashboardId',
    ];

    for (const [key, value] of Object.entries(req.body || {})) {
      if (blocked.includes(key)) continue;
      dashboard[key] = value;
    }

    if (req.body?.apiName && req.body.apiName !== dashboard.apiName) {
      await ensureUniqueDashboardApiName(req.user.organizationId, req.body.apiName, dashboard._id);
      dashboard.apiName = req.body.apiName;
    }

    dashboard.updatedBy = req.user._id;
    await dashboard.save();

    const updated = await AnalyticsDashboard.findById(dashboard._id)
      .populate('ownerId', 'firstName lastName email');

    return res.json({ success: true, data: updated });
  } catch (error) {
    return handleError(res, error, 'Error updating analytics dashboard');
  }
}

async function deleteDashboard(req, res) {
  try {
    const dashboard = await AnalyticsDashboard.findOne({
      _id: req.params.id,
      organizationId: req.user.organizationId,
    });

    if (!dashboard) {
      return res.status(404).json({ success: false, message: 'Dashboard not found' });
    }
    if (!canEditDashboard(req, dashboard)) {
      return res.status(403).json({ success: false, message: 'You do not have permission to delete this dashboard' });
    }

    dashboard.status = 'archived';
    dashboard.archivedAt = new Date();
    dashboard.updatedBy = req.user._id;
    await dashboard.save();

    return res.json({ success: true, message: 'Dashboard archived' });
  } catch (error) {
    return handleError(res, error, 'Error archiving analytics dashboard');
  }
}

async function publishDashboard(req, res) {
  try {
    const dashboard = await AnalyticsDashboard.findOne({
      _id: req.params.id,
      organizationId: req.user.organizationId,
    });

    if (!dashboard) {
      return res.status(404).json({ success: false, message: 'Dashboard not found' });
    }

    if (!canEditDashboard(req, dashboard)) {
      return res.status(403).json({ success: false, message: 'You do not have permission to edit this dashboard' });
    }

    dashboard.status = 'published';
    dashboard.version = dashboard.publishedAt ? (dashboard.version || 1) + 1 : 1;
    dashboard.publishedAt = new Date();
    dashboard.updatedBy = req.user._id;
    await dashboard.save();

    return res.json({ success: true, data: dashboard });
  } catch (error) {
    return handleError(res, error, 'Error publishing analytics dashboard');
  }
}

async function executeDashboard(req, res) {
  try {
    const dashboard = await AnalyticsDashboard.findOne({
      _id: req.params.id,
      organizationId: req.user.organizationId,
      status: { $ne: 'archived' },
    }).lean();

    if (!dashboard) {
      return res.status(404).json({ success: false, message: 'Dashboard not found' });
    }
    if (!(await canViewDashboard(req, dashboard))) {
      return res.status(403).json({ success: false, message: 'You do not have access to this dashboard' });
    }

    const body = req.body || {};
    const filters = [
      dashboard.globalFilters,
      buildDateRangeRuntimeFilters(body.variables?.dateRange),
      body.drillFilters,
    ].filter(Boolean);
    const startedAt = Date.now();
    const tiles = await computeTileData(
      req,
      dashboard,
      filters.length > 1 ? { logic: 'AND', children: filters } : filters[0] || null
    );

    recordDashboardView(dashboard._id, req.user.organizationId, req.user._id).catch(() => {});

    return res.json({
      success: true,
      data: { dashboardId: dashboard._id, tiles, meta: { executionMs: Date.now() - startedAt } },
    });
  } catch (error) {
    return handleError(res, error, 'Error executing dashboard');
  }
}

async function duplicateDashboard(req, res) {
  try {
    const source = await AnalyticsDashboard.findOne({
      _id: req.params.id,
      organizationId: req.user.organizationId,
    }).lean();

    if (!source) {
      return res.status(404).json({ success: false, message: 'Dashboard not found' });
    }

    const {
      _id,
      __v,
      createdAt,
      updatedAt,
      publishedAt,
      archivedAt,
      viewCount,
      lastViewedAt,
      certified,
      certifiedBy,
      certifiedAt,
      ...rest
    } = source;

    const copyName = `${source.name} (Copy)`;
    let apiName = slugifyApiName(`${source.apiName}_copy`);
    let suffix = 1;
    while (suffix < 50) {
      try {
        await ensureUniqueDashboardApiName(req.user.organizationId, apiName);
        break;
      } catch (err) {
        if (err.code !== 'DUPLICATE_API_NAME') throw err;
        suffix += 1;
        apiName = slugifyApiName(`${source.apiName}_copy_${suffix}`);
      }
    }

    const dashboard = await AnalyticsDashboard.create({
      ...rest,
      name: copyName,
      apiName,
      tiles: (source.tiles || []).map(({ viewId, layout, titleOverride, filterOverride }) => ({
        viewId,
        layout,
        titleOverride,
        filterOverride,
      })),
      sourceDashboardId: source._id,
      status: 'published',
      version: 1,
      publishedAt: null,
      archivedAt: null,
      ownerId: req.user._id,
      createdBy: req.user._id,
      updatedBy: null,
      viewCount: 0,
      lastViewedAt: null,
      certified: false,
      certifiedBy: null,
      certifiedAt: null,
      isDefault: false,
    });

    const populated = await AnalyticsDashboard.findById(dashboard._id)
      .populate('ownerId', 'firstName lastName email');

    return res.status(201).json({ success: true, data: populated });
  } catch (error) {
    return handleError(res, error, 'Error duplicating analytics dashboard');
  }
}

async function getDefaultDashboard(req, res) {
  try {
    const organizationId = req.user.organizationId;
    const appKey = String(req.query.appKey || '').trim().toUpperCase();
    if (!appKey) {
      return res.status(400).json({ success: false, message: 'appKey is required' });
    }

    const baseQuery = {
      organizationId,
      status: 'published',
      category: 'app',
      appKey,
    };

    let dashboard = await AnalyticsDashboard.findOne({ ...baseQuery, isDefault: true })
      .sort({ updatedAt: -1 })
      .lean();

    if (!dashboard) {
      dashboard = await AnalyticsDashboard.findOne(baseQuery).sort({ updatedAt: -1 }).lean();
    }

    if (!dashboard) {
      dashboard = await ensureDefaultAppDashboard(organizationId, req.user._id, appKey);
    }

    if (!dashboard) {
      return res.status(404).json({ success: false, message: 'No published app dashboard found' });
    }

    return res.json({ success: true, data: dashboard });
  } catch (error) {
    return handleError(res, error, 'Error fetching default analytics dashboard');
  }
}

async function getDashboardTemplates(req, res) {
  try {
    return res.json({ success: true, data: ANALYTICS_DASHBOARD_TEMPLATES });
  } catch (error) {
    return handleError(res, error, 'Error fetching dashboard templates');
  }
}

async function certifyDashboard(req, res) {
  try {
    if (!canCertifyAnalyticsAssets(req.user)) {
      return res.status(403).json({
        success: false,
        message: 'Analytics admin permission required to certify dashboards',
        code: 'CERTIFY_FORBIDDEN',
      });
    }

    const dashboard = await AnalyticsDashboard.findOne({
      _id: req.params.id,
      organizationId: req.user.organizationId,
    });

    if (!dashboard) {
      return res.status(404).json({ success: false, message: 'Dashboard not found' });
    }

    if (dashboard.status !== 'published') {
      return res.status(400).json({ success: false, message: 'Only published dashboards can be certified' });
    }

    dashboard.certified = true;
    dashboard.certifiedBy = req.user._id;
    dashboard.certifiedAt = new Date();
    dashboard.updatedBy = req.user._id;
    await dashboard.save();

    return res.json({ success: true, data: dashboard });
  } catch (error) {
    return handleError(res, error, 'Error certifying analytics dashboard');
  }
}

async function uncertifyDashboard(req, res) {
  try {
    if (!canCertifyAnalyticsAssets(req.user)) {
      return res.status(403).json({
        success: false,
        message: 'Analytics admin permission required to uncertify dashboards',
        code: 'CERTIFY_FORBIDDEN',
      });
    }

    const dashboard = await AnalyticsDashboard.findOne({
      _id: req.params.id,
      organizationId: req.user.organizationId,
    });

    if (!dashboard) {
      return res.status(404).json({ success: false, message: 'Dashboard not found' });
    }

    dashboard.certified = false;
    dashboard.certifiedBy = null;
    dashboard.certifiedAt = null;
    dashboard.updatedBy = req.user._id;
    await dashboard.save();

    return res.json({ success: true, data: dashboard });
  } catch (error) {
    return handleError(res, error, 'Error uncertifying analytics dashboard');
  }
}

const { pinAstraVisualToDashboard, pinExistingReportToDashboard } = require('../services/analytics/pinAstraVisualToDashboard');

async function pinAstraVisual(req, res) {
  try {
    const organizationId = req.user.organizationId;
    const userId = req.user._id;
    const visual = req.body?.visual;
    if (!visual || typeof visual !== 'object') {
      return res.status(400).json({ success: false, message: 'visual is required' });
    }

    const result = await pinAstraVisualToDashboard({
      organizationId,
      userId,
      visual,
      dashboardId: String(req.body?.dashboardId || '').trim(),
      appKey: String(req.body?.appKey || req.appKey || 'SALES'),
      titleOverride: String(req.body?.title || '').trim(),
      bypassSharing: userBypassesReportSharing(req.user),
    });

    return res.status(201).json({ success: true, data: result });
  } catch (error) {
    const status = error.statusCode || 400;
    console.error('pinAstraVisual', error);
    return res.status(status).json({
      success: false,
      message: error.message || 'Failed to pin Astra visual',
      code: error.code,
    });
  }
}

async function pinAstraReport(req, res) {
  try {
    const organizationId = req.user.organizationId;
    const userId = req.user._id;
    const reportId = String(req.body?.reportId || '').trim();
    if (!reportId) {
      return res.status(400).json({ success: false, message: 'reportId is required' });
    }

    const report = await AnalyticsReport.findOne({
      _id: reportId,
      organizationId,
      status: { $ne: 'archived' },
    });
    if (!report) {
      return res.status(404).json({ success: false, message: 'Report not found' });
    }
    await assertReportEditAccess(req.user, report, organizationId);

    const result = await pinExistingReportToDashboard({
      organizationId,
      userId,
      report,
      dashboardId: String(req.body?.dashboardId || '').trim(),
      appKey: String(req.body?.appKey || req.appKey || 'SALES'),
      chartType: String(req.body?.chartType || 'bar'),
      titleOverride: String(req.body?.title || '').trim(),
      bypassSharing: userBypassesReportSharing(req.user),
    });

    return res.status(201).json({ success: true, data: result });
  } catch (error) {
    const status = error.statusCode || 400;
    console.error('pinAstraReport', error);
    return res.status(status).json({
      success: false,
      message: error.message || 'Failed to pin Astra report',
      code: error.code,
    });
  }
}

module.exports = {
  listDashboards,
  createDashboard,
  getDashboardById,
  updateDashboard,
  deleteDashboard,
  publishDashboard,
  executeDashboard,
  duplicateDashboard,
  getDefaultDashboard,
  getDashboardTemplates,
  certifyDashboard,
  uncertifyDashboard,
  pinAstraVisual,
  pinAstraReport,
};
