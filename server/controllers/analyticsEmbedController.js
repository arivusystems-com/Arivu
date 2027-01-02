const AnalyticsDashboard = require('../models/AnalyticsDashboard');
const { computeTileData, buildDateRangeRuntimeFilters } = require('./analyticsReportViewController');
const {
  listEmbedTokensForDashboard,
  createEmbedToken,
  revokeEmbedToken,
} = require('../services/analytics/analyticsEmbedTokenService');

function handleError(res, error, fallbackMessage) {
  console.error(fallbackMessage, error);
  const status = error.statusCode || 500;
  return res.status(status).json({
    success: false,
    message: error.message || fallbackMessage,
    code: error.code,
  });
}

async function executeEmbedDashboard(req, res) {
  try {
    const token = req.analyticsEmbedToken;
    const dashboard = await AnalyticsDashboard.findOne({
      _id: token.dashboardId,
      organizationId: req.user.organizationId,
      status: 'published',
    }).lean();

    if (!dashboard) {
      return res.status(404).json({ success: false, message: 'Dashboard not found or not published' });
    }

    const dateFilter = buildDateRangeRuntimeFilters(req.body?.variables?.dateRange);
    const filters = [dashboard.globalFilters, dateFilter].filter(Boolean);
    const tiles = await computeTileData(
      req,
      dashboard,
      filters.length > 1 ? { logic: 'AND', children: filters } : filters[0] || null
    );

    return res.json({
      success: true,
      data: {
        dashboard: {
          _id: dashboard._id,
          name: dashboard.name,
          tiles: dashboard.tiles || [],
          variables: dashboard.variables,
          allowViewerDateChange: dashboard.allowViewerDateChange,
        },
        tiles,
      },
    });
  } catch (error) {
    return handleError(res, error, 'Error executing embed dashboard');
  }
}

async function getEmbedDashboardMeta(req, res) {
  try {
    const token = req.analyticsEmbedToken;
    const dashboard = await AnalyticsDashboard.findOne({
      _id: token.dashboardId,
      organizationId: req.user.organizationId,
      status: 'published',
    })
      .select('name tiles variables allowViewerDateChange category appKey')
      .lean();

    if (!dashboard) {
      return res.status(404).json({ success: false, message: 'Dashboard not found' });
    }

    return res.json({ success: true, data: dashboard });
  } catch (error) {
    return handleError(res, error, 'Error fetching embed dashboard');
  }
}

async function listDashboardEmbedTokens(req, res) {
  try {
    const data = await listEmbedTokensForDashboard(req.params.id, req.user.organizationId);
    return res.json({ success: true, data });
  } catch (error) {
    return handleError(res, error, 'Error listing embed tokens');
  }
}

async function createDashboardEmbedToken(req, res) {
  try {
    const result = await createEmbedToken(
      req.user.organizationId,
      req.user,
      req.params.id,
      req.body || {}
    );
    return res.status(201).json({
      success: true,
      data: result.data,
      token: result.token,
      embedPath: result.embedPath,
      message: 'Copy the embed token now — it will not be shown again.',
    });
  } catch (error) {
    return handleError(res, error, 'Error creating embed token');
  }
}

async function revokeDashboardEmbedToken(req, res) {
  try {
    const data = await revokeEmbedToken(req.params.tokenId, req.user.organizationId, req.user);
    return res.json({ success: true, data });
  } catch (error) {
    return handleError(res, error, 'Error revoking embed token');
  }
}

module.exports = {
  executeEmbedDashboard,
  getEmbedDashboardMeta,
  listDashboardEmbedTokens,
  createDashboardEmbedToken,
  revokeDashboardEmbedToken,
};
