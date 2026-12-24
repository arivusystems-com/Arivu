/**
 * CRUD for tenant-created custom modules at /api/:moduleKey (the client's default record path).
 * Mounted after every other /api route; non-custom keys fall through to the JSON 404 handler.
 */
const express = require('express');
const { protect } = require('../middleware/authMiddleware');
const { resolveAppContext } = require('../middleware/resolveAppContextMiddleware');
const { organizationIsolation } = require('../middleware/organizationMiddleware');
const { checkPermissionFromParam } = require('../middleware/permissionMiddleware');
const controller = require('../controllers/customModuleRecordController');

const router = express.Router();

router.use(
  '/:moduleKey',
  controller.requireKnownCustomModuleKey,
  protect,
  resolveAppContext,
  organizationIsolation,
  controller.resolveCustomModule
);

router
  .route('/:moduleKey')
  .get(checkPermissionFromParam('moduleKey', 'view'), controller.listRecords)
  .post(checkPermissionFromParam('moduleKey', 'create'), controller.createRecord);

router
  .route('/:moduleKey/:id')
  .get(checkPermissionFromParam('moduleKey', 'view'), controller.getRecord)
  .put(checkPermissionFromParam('moduleKey', 'edit'), controller.updateRecord)
  .patch(checkPermissionFromParam('moduleKey', 'edit'), controller.updateRecord)
  .delete(checkPermissionFromParam('moduleKey', 'delete'), controller.deleteRecord);

module.exports = router;
