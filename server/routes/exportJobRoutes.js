const express = require('express');
const { protect } = require('../middleware/authMiddleware');
const { organizationIsolation } = require('../middleware/organizationMiddleware');
const {
  getExportJobStatus,
  createDownloadLink,
  downloadExportFile,
} = require('../services/export/exportJobService');

const router = express.Router();

const handle = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (error) {
    console.error('[exportJobRoutes]', error);
    if (!res.headersSent) res.status(500).json({ success: false, message: 'Export request failed' });
  }
};

// Signed short-lived token (issued to the requester) authorizes the native browser download.
router.get('/download', handle(downloadExportFile));

router.use(protect);
router.use(organizationIsolation);

router.get('/:id', handle(getExportJobStatus));
router.post('/:id/download-link', handle(createDownloadLink));

module.exports = router;
