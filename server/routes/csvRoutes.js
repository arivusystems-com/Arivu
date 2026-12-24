const express = require('express');
const router = express.Router();
const { protect } = require('../middleware/authMiddleware');
const { organizationIsolation, checkTrialStatus, checkFeatureAccess } = require('../middleware/organizationMiddleware');
const { checkPermission, applyExportSharingFilter } = require('../middleware/permissionMiddleware');
const { resolveAppContext } = require('../middleware/resolveAppContextMiddleware');
const { requireAppEntitlement } = require('../middleware/requireAppEntitlementMiddleware');
const { lazySalesInitialization } = require('../middleware/lazySalesInitializationMiddleware');
const { requireSalesApp } = require('../middleware/requireSalesAppMiddleware');
const {
  parseCSVFile,
  stageCsvUploadRoute,
  checkContactDuplicates,
  checkDealDuplicates,
  checkTaskDuplicates,
  checkOrganizationDuplicates,
  checkItemDuplicates,
  importContacts,
  importDeals,
  importTasks,
  importOrganizations,
  importItems,
  exportContacts,
  exportDeals,
  exportTasks,
  exportOrganizations,
  exportItems,
  exportEvents
} = require('../controllers/csvController');
const { importUploadOptional, importUploadSingle } = require('../middleware/importUploadMiddleware');

// Apply authentication to all routes
router.use(protect);
router.use(resolveAppContext); // After auth, resolve appKey from URL
router.use(requireAppEntitlement); // Check user's app entitlements
router.use(lazySalesInitialization); // Lazy initialize CRM if needed
router.use(requireSalesApp); // Enforce CRM-only access

// Parse CSV file (preview)
router.post('/parse', parseCSVFile);

// Stage large CSV uploads (headers, preview, row count) — avoids double upload at import time
router.post('/staging',
  organizationIsolation,
  checkTrialStatus,
  checkPermission('imports', 'create'),
  importUploadSingle,
  stageCsvUploadRoute
);

// Check for duplicates before import
router.post('/check-duplicates/contacts',
  organizationIsolation,
  checkTrialStatus,
  checkPermission('contacts', 'view'),
  checkContactDuplicates
);
// Alias for people
router.post('/check-duplicates/people',
  organizationIsolation,
  checkTrialStatus,
  checkPermission('people', 'view'),
  checkContactDuplicates
);

router.post('/check-duplicates/deals',
  organizationIsolation,
  checkTrialStatus,
  checkPermission('deals', 'view'),
  checkDealDuplicates
);

router.post('/check-duplicates/tasks',
  organizationIsolation,
  checkTrialStatus,
  checkPermission('tasks', 'view'),
  checkTaskDuplicates
);

router.post('/check-duplicates/organizations',
  organizationIsolation,
  checkTrialStatus,
  checkPermission('organizations', 'view'),
  checkOrganizationDuplicates
);

router.post('/check-duplicates/items',
  organizationIsolation,
  checkTrialStatus,
  checkFeatureAccess('items'),
  checkPermission('items', 'view'),
  checkItemDuplicates
);

// Import routes (require organization isolation and permissions)
router.post('/import/contacts', 
  organizationIsolation,
  checkTrialStatus,
  checkPermission('imports', 'create'),
  checkPermission('contacts', 'create'),
  importUploadOptional,
  importContacts
);
// Alias for people
router.post('/import/people', 
  organizationIsolation,
  checkTrialStatus,
  checkPermission('imports', 'create'),
  checkPermission('people', 'create'),
  importUploadOptional,
  importContacts
);

router.post('/import/deals',
  organizationIsolation,
  checkTrialStatus,
  checkPermission('imports', 'create'),
  checkPermission('deals', 'create'),
  importUploadOptional,
  importDeals
);

router.post('/import/tasks',
  organizationIsolation,
  checkTrialStatus,
  checkPermission('imports', 'create'),
  checkPermission('tasks', 'create'),
  importUploadOptional,
  importTasks
);

router.post('/import/organizations',
  organizationIsolation,
  checkTrialStatus,
  checkPermission('imports', 'create'),
  checkPermission('organizations', 'create'),
  importUploadOptional,
  importOrganizations
);

router.post('/import/items',
  organizationIsolation,
  checkTrialStatus,
  checkFeatureAccess('items'),
  checkPermission('imports', 'create'),
  checkPermission('items', 'create'),
  importUploadOptional,
  importItems
);

// Export routes (GET for full export, POST for bulk/selected IDs export)
const exportGuards = (moduleKey) => [
  organizationIsolation,
  checkPermission(moduleKey, 'export'),
  applyExportSharingFilter(moduleKey),
];
[
  ['contacts', 'people', exportContacts],
  ['people', 'people', exportContacts],
  ['deals', 'deals', exportDeals],
  ['tasks', 'tasks', exportTasks],
  ['organizations', 'organizations', exportOrganizations],
  ['items', 'items', exportItems],
  ['events', 'events', exportEvents],
].forEach(([path, moduleKey, handler]) => {
  router.route(`/export/${path}`)
    .get(...exportGuards(moduleKey), handler)
    .post(...exportGuards(moduleKey), handler);
});

module.exports = router;

