const express = require('express');
const { createSettingsAuditMiddleware } = require('../middleware/settingsAuditMiddleware');
const { protect } = require('../middleware/authMiddleware');
const { organizationIsolation, checkTrialStatus, checkFeatureAccess } = require('../middleware/organizationMiddleware');
const { checkAnalyticsPermission } = require('../middleware/analyticsPermissionMiddleware');
const { ANALYTICS_MODULE_KEYS } = require('../permissions/analyticsPermissions');
const {
  listReports,
  createReport,
  getReportById,
  updateReport,
  deleteReport,
  publishReport,
  executeReport,
  previewReport,
  getFieldValues,
  exportReport,
  duplicateReport,
  certifyReport,
  uncertifyReport,
} = require('../controllers/analyticsReportController');
const {
  listViews,
  createView,
  updateView,
  deleteView,
  listViewCatalog,
  runReport,
  runView,
  drillReport,
} = require('../controllers/analyticsReportViewController');

const router = express.Router();
const READ_ONLY_POST = /\/(preview|run|drill|data|execute)\/?$/;

router.use(protect);
router.use(organizationIsolation);
router.use(checkTrialStatus);
router.use(checkFeatureAccess('reports'));
router.use(
  createSettingsAuditMiddleware({
    surface: 'analytics',
    entityType: 'AnalyticsReport',
    skip: (req) => READ_ONLY_POST.test(req.path),
  })
);

router.post(
  '/preview',
  checkAnalyticsPermission(ANALYTICS_MODULE_KEYS.REPORTS, 'execute'),
  previewReport
);

router.get(
  '/field-values',
  checkAnalyticsPermission(ANALYTICS_MODULE_KEYS.REPORTS, 'execute'),
  getFieldValues
);

router.get(
  '/view-catalog',
  checkAnalyticsPermission(ANALYTICS_MODULE_KEYS.REPORTS, 'read'),
  listViewCatalog
);

router.post(
  '/views/:viewId/run',
  checkAnalyticsPermission(ANALYTICS_MODULE_KEYS.REPORTS, 'execute'),
  runView
);

router
  .route('/:reportId/views')
  .get(checkAnalyticsPermission(ANALYTICS_MODULE_KEYS.REPORTS, 'read'), listViews)
  .post(checkAnalyticsPermission(ANALYTICS_MODULE_KEYS.REPORTS, 'update'), createView);

router
  .route('/:reportId/views/:viewId')
  .put(checkAnalyticsPermission(ANALYTICS_MODULE_KEYS.REPORTS, 'update'), updateView)
  .delete(checkAnalyticsPermission(ANALYTICS_MODULE_KEYS.REPORTS, 'update'), deleteView);

router.post(
  '/:reportId/run',
  checkAnalyticsPermission(ANALYTICS_MODULE_KEYS.REPORTS, 'execute'),
  runReport
);

router.post(
  '/:reportId/drill',
  checkAnalyticsPermission(ANALYTICS_MODULE_KEYS.REPORTS, 'execute'),
  drillReport
);

router
  .route('/')
  .get(checkAnalyticsPermission(ANALYTICS_MODULE_KEYS.REPORTS, 'read'), listReports)
  .post(checkAnalyticsPermission(ANALYTICS_MODULE_KEYS.REPORTS, 'create'), createReport);

router
  .route('/:id')
  .get(checkAnalyticsPermission(ANALYTICS_MODULE_KEYS.REPORTS, 'read'), getReportById)
  .put(checkAnalyticsPermission(ANALYTICS_MODULE_KEYS.REPORTS, 'update'), updateReport)
  .delete(checkAnalyticsPermission(ANALYTICS_MODULE_KEYS.REPORTS, 'delete'), deleteReport);

router.post(
  '/:id/duplicate',
  checkAnalyticsPermission(ANALYTICS_MODULE_KEYS.REPORTS, 'create'),
  duplicateReport
);

router.post(
  '/:id/publish',
  checkAnalyticsPermission(ANALYTICS_MODULE_KEYS.REPORTS, 'update'),
  publishReport
);

router.post(
  '/:id/execute',
  checkAnalyticsPermission(ANALYTICS_MODULE_KEYS.REPORTS, 'execute'),
  executeReport
);

router.post(
  '/:id/export',
  checkAnalyticsPermission(ANALYTICS_MODULE_KEYS.REPORTS, 'export'),
  exportReport
);

router.post(
  '/:id/certify',
  checkAnalyticsPermission(ANALYTICS_MODULE_KEYS.ADMIN, 'certify'),
  certifyReport
);

router.post(
  '/:id/uncertify',
  checkAnalyticsPermission(ANALYTICS_MODULE_KEYS.ADMIN, 'certify'),
  uncertifyReport
);

module.exports = router;
