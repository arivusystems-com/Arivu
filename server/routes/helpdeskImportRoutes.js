const express = require('express');
const { protect } = require('../middleware/authMiddleware');
const { resolveAppContext } = require('../middleware/resolveAppContextMiddleware');
const { requireAppEntitlement } = require('../middleware/requireAppEntitlementMiddleware');
const { requireHelpdeskApp } = require('../middleware/requireHelpdeskAppMiddleware');
const { organizationIsolation, checkTrialStatus } = require('../middleware/organizationMiddleware');
const { checkPermission } = require('../middleware/permissionMiddleware');
const { importUploadOptional, importUploadSingle } = require('../middleware/importUploadMiddleware');
const {
  stageCsvUploadRoute,
  checkCaseDuplicates,
  importCases,
} = require('../controllers/csvController');

/** CSV import for Helpdesk-owned modules; same pipeline as /api/csv under Helpdesk app context. */
const router = express.Router();

router.use(protect);
router.use(resolveAppContext);
router.use(requireAppEntitlement);
router.use(requireHelpdeskApp);
router.use(organizationIsolation);
router.use(checkTrialStatus);

router.post('/staging',
  checkPermission('imports', 'create'),
  importUploadSingle,
  stageCsvUploadRoute
);

router.post('/check-duplicates/cases',
  checkPermission('cases', 'view'),
  checkCaseDuplicates
);

router.post('/import/cases',
  checkPermission('imports', 'create'),
  checkPermission('cases', 'create'),
  importUploadOptional,
  importCases
);

module.exports = router;
