'use strict';

const express = require('express');
const { checkPermission } = require('../middleware/permissionMiddleware');
const controller = require('../controllers/crmWebhookController');

const router = express.Router();

router.get('/catalog', checkPermission('settings', 'view'), controller.getCatalog);

router.get('/incoming', checkPermission('settings', 'view'), controller.listIncoming);
router.post('/incoming', checkPermission('settings', 'edit'), controller.createIncoming);
router.put('/incoming/:id', checkPermission('settings', 'edit'), controller.updateIncoming);
router.post('/incoming/:id/rotate-secret', checkPermission('settings', 'edit'), controller.rotateIncomingSecret);
router.delete('/incoming/:id', checkPermission('settings', 'edit'), controller.deleteIncoming);

router.get('/outgoing', checkPermission('settings', 'view'), controller.listOutgoing);
router.post('/outgoing', checkPermission('settings', 'edit'), controller.createOutgoing);
router.put('/outgoing/:id', checkPermission('settings', 'edit'), controller.updateOutgoing);
router.post('/outgoing/:id/rotate-secret', checkPermission('settings', 'edit'), controller.rotateOutgoingSecret);
router.post('/outgoing/:id/test', checkPermission('settings', 'edit'), controller.testOutgoing);
router.delete('/outgoing/:id', checkPermission('settings', 'edit'), controller.deleteOutgoing);

router.get('/deliveries', checkPermission('settings', 'view'), controller.listDeliveries);
router.post('/deliveries/:id/replay', checkPermission('settings', 'edit'), controller.replayDelivery);

module.exports = router;
