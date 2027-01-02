const express = require('express');
const { createSettingsAuditMiddleware } = require('../middleware/settingsAuditMiddleware');
const { protect } = require('../middleware/authMiddleware');
const { organizationIsolation, checkTrialStatus, checkFeatureAccess } = require('../middleware/organizationMiddleware');
const { checkAnalyticsPermission } = require('../middleware/analyticsPermissionMiddleware');
const { ANALYTICS_MODULE_KEYS } = require('../permissions/analyticsPermissions');
const {
  listDashboards,
  createDashboard,
  getDashboardById,
  updateDashboard,
  deleteDashboard,
  publishDashboard,
  executeDashboard,
  duplicateDashboard,
  getDefaultDashboard,
  certifyDashboard,
  uncertifyDashboard,
  pinAstraVisual,
  pinAstraReport,
} = require('../controllers/analyticsDashboardController');
const {
  addTiles,
  saveTiles,
  getDashboardData,
  duplicateToMine,
} = require('../controllers/analyticsReportViewController');
const {
  listDashboardEmbedTokens,
  createDashboardEmbedToken,
  revokeDashboardEmbedToken,
} = require('../controllers/analyticsEmbedController');

const router = express.Router();
const READ_ONLY_POST = /\/(preview|run|drill|data|execute)\/?$/;

router.use(protect);
router.use(organizationIsolation);
router.use(checkTrialStatus);
router.use(checkFeatureAccess('reports'));
router.use(
  createSettingsAuditMiddleware({
    surface: 'analytics',
    entityType: 'AnalyticsDashboard',
    skip: (req) => READ_ONLY_POST.test(req.path),
  })
);

router
  .route('/')
  .get(checkAnalyticsPermission(ANALYTICS_MODULE_KEYS.DASHBOARDS, 'read'), listDashboards)
  .post(checkAnalyticsPermission(ANALYTICS_MODULE_KEYS.DASHBOARDS, 'create'), createDashboard);

router.get(
  '/default',
  checkAnalyticsPermission(ANALYTICS_MODULE_KEYS.DASHBOARDS, 'read'),
  getDefaultDashboard
);

router.post(
  '/pin-astra-visual',
  checkAnalyticsPermission(ANALYTICS_MODULE_KEYS.DASHBOARDS, 'update'),
  pinAstraVisual
);

router.post(
  '/pin-astra-report',
  checkAnalyticsPermission(ANALYTICS_MODULE_KEYS.DASHBOARDS, 'update'),
  pinAstraReport
);

router
  .route('/:id')
  .get(checkAnalyticsPermission(ANALYTICS_MODULE_KEYS.DASHBOARDS, 'read'), getDashboardById)
  .put(checkAnalyticsPermission(ANALYTICS_MODULE_KEYS.DASHBOARDS, 'update'), updateDashboard)
  .delete(checkAnalyticsPermission(ANALYTICS_MODULE_KEYS.DASHBOARDS, 'delete'), deleteDashboard);

router.post(
  '/:id/publish',
  checkAnalyticsPermission(ANALYTICS_MODULE_KEYS.DASHBOARDS, 'update'),
  publishDashboard
);

router.post(
  '/:id/data',
  checkAnalyticsPermission(ANALYTICS_MODULE_KEYS.DASHBOARDS, 'read'),
  getDashboardData
);

router.post(
  '/:id/tiles',
  checkAnalyticsPermission(ANALYTICS_MODULE_KEYS.DASHBOARDS, 'update'),
  addTiles
);

router.put(
  '/:id/tiles',
  checkAnalyticsPermission(ANALYTICS_MODULE_KEYS.DASHBOARDS, 'update'),
  saveTiles
);

router.post(
  '/:id/duplicate-to-mine',
  checkAnalyticsPermission(ANALYTICS_MODULE_KEYS.DASHBOARDS, 'create'),
  duplicateToMine
);

router.post(
  '/:id/execute',
  checkAnalyticsPermission(ANALYTICS_MODULE_KEYS.DASHBOARDS, 'read'),
  executeDashboard
);

router.post(
  '/:id/duplicate',
  checkAnalyticsPermission(ANALYTICS_MODULE_KEYS.DASHBOARDS, 'create'),
  duplicateDashboard
);

router.get(
  '/:id/embed-tokens',
  checkAnalyticsPermission(ANALYTICS_MODULE_KEYS.DASHBOARDS, 'share'),
  listDashboardEmbedTokens
);

router.post(
  '/:id/embed-tokens',
  checkAnalyticsPermission(ANALYTICS_MODULE_KEYS.DASHBOARDS, 'share'),
  createDashboardEmbedToken
);

router.post(
  '/embed-tokens/:tokenId/revoke',
  checkAnalyticsPermission(ANALYTICS_MODULE_KEYS.DASHBOARDS, 'share'),
  revokeDashboardEmbedToken
);

router.post(
  '/:id/certify',
  checkAnalyticsPermission(ANALYTICS_MODULE_KEYS.ADMIN, 'certify'),
  certifyDashboard
);

router.post(
  '/:id/uncertify',
  checkAnalyticsPermission(ANALYTICS_MODULE_KEYS.ADMIN, 'certify'),
  uncertifyDashboard
);

module.exports = router;
