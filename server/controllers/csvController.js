const mongoose = require('mongoose');
const { respondWithExport } = require('../services/export/exportJobService');
const {
  getExportModule,
  resolveExportName,
  buildExportBaseQuery,
  LEARNING_EXPORT_MODULE_KEYS,
} = require('../services/export/exportModules');
const { applyListSharingToQuery } = require('../utils/sharingQueryUtils');

function parseExportIds(req, key = 'ids') {
  let raw = req.body?.[key];
  if (!raw && typeof req.query?.[key] === 'string') {
    raw = req.query[key].split(',');
  }
  if (!Array.isArray(raw)) return null;
  const valid = raw
    .map((id) => String(id || '').trim())
    .filter((id) => mongoose.Types.ObjectId.isValid(id));
  return valid.length > 0 ? valid : null;
}
const { assignResolvedSource } = require('../services/sourceResolver');
const {
  mapRowToPeopleImportPayload,
  buildPeopleCreatePayload,
  buildPeopleUpdateSet,
} = require('../utils/peopleImportMapper');

const { parseCSV } = require('../services/import/importCsvParser');
const { stageCsvUpload, submitImportJob } = require('../services/import/importJobService');
const { runDuplicateCheck } = require('../services/import/importDuplicateCheckService');

function normalizeImportRequestBody(req) {
  if (typeof req.body?.config === 'string') {
    try {
      return { ...req.body, ...JSON.parse(req.body.config) };
    } catch {
      const error = new Error('Invalid import config JSON');
      error.statusCode = 400;
      throw error;
    }
  }
  return req.body;
}

async function stageCsvUploadHandler(req, res) {
  try {
    const data = await stageCsvUpload({
      organizationId: req.user.organizationId,
      importedBy: req.user._id,
      file: req.file,
    });
    res.status(201).json({ success: true, data });
  } catch (error) {
    console.error('Stage CSV upload error:', error);
    res.status(error.statusCode || 500).json({
      success: false,
      code: error.code,
      message: error.message || 'Error staging CSV upload',
    });
  }
}

function createImportHandler(module) {
  return async (req, res) => {
    try {
      req.body = normalizeImportRequestBody(req);
      await submitImportJob({ req, res, module });
    } catch (error) {
      console.error(`Import ${module} handler error:`, error);
      if (!res.headersSent) {
        res.status(error.statusCode || 500).json({
          success: false,
          code: error.code,
          message: error.message || `Error importing ${module}`,
        });
      }
    }
  };
}

// @desc    Parse CSV file and return preview
// @route   POST /api/csv/parse
// @access  Private
const parseCSVFile = async (req, res) => {
  try {
    if (!req.body.csvData) {
      return res.status(400).json({
        success: false,
        message: 'No CSV data provided'
      });
    }

    const { headers, rows } = parseCSV(req.body.csvData);
    
    // Return first 5 rows as preview
    const preview = rows.slice(0, 5);

    res.status(200).json({
      success: true,
      data: {
        headers,
        preview,
        totalRows: rows.length
      }
    });
  } catch (error) {
    console.error('Parse CSV error:', error);
    res.status(500).json({
      success: false,
      message: 'Error parsing CSV file',
      error: error.message
    });
  }
};

// @desc    Check for duplicate people before import
// @route   POST /api/csv/check-duplicates/contacts
// @access  Private
const checkContactDuplicates = (req, res) => runDuplicateCheck(req, res, 'contacts');

// @desc    Check for duplicate deals before import
// @route   POST /api/csv/check-duplicates/deals
// @access  Private
const checkDealDuplicates = (req, res) => runDuplicateCheck(req, res, 'deals');

// @desc    Check for duplicate tasks before import
// @route   POST /api/csv/check-duplicates/tasks
// @access  Private
const checkTaskDuplicates = (req, res) => runDuplicateCheck(req, res, 'tasks');

// @desc    Check for duplicate organizations before import
// @route   POST /api/csv/check-duplicates/organizations
// @access  Private
const checkOrganizationDuplicates = (req, res) => runDuplicateCheck(req, res, 'organizations');

// @desc    Check for duplicate cases before import
// @route   POST /api/helpdesk/csv/check-duplicates/cases
// @access  Private
const checkCaseDuplicates = (req, res) => runDuplicateCheck(req, res, 'cases');
const checkItemDuplicates = (req, res) => runDuplicateCheck(req, res, 'items');

// @desc    Stage CSV for large imports (single upload, reused by import job)
// @route   POST /api/csv/staging
// @access  Private
const stageCsvUploadRoute = stageCsvUploadHandler;

// @desc    Import people from CSV (queued job)
// @route   POST /api/csv/import/contacts
// @access  Private
const importContacts = createImportHandler('contacts');

// @desc    Import deals from CSV (queued job)
// @route   POST /api/csv/import/deals
// @access  Private
const importDeals = createImportHandler('deals');

// @desc    Import organizations from CSV (queued job)
// @route   POST /api/csv/import/organizations
// @access  Private
const importOrganizations = createImportHandler('organizations');

// @desc    Import tasks from CSV (queued job)
// @route   POST /api/csv/import/tasks
// @access  Private
const importTasks = createImportHandler('tasks');

// @desc    Import cases from CSV (queued job)
// @route   POST /api/helpdesk/csv/import/cases
// @access  Private
const importCases = createImportHandler('cases');
const importItems = createImportHandler('items');

async function exportModuleRecords(req, res, moduleKey) {
  const label = String(moduleKey || '').toLowerCase();
  try {
    const module = await resolveExportName(label, req.user.organizationId);
    const def = getExportModule(module);
    const query = await buildExportBaseQuery(def, req.user);
    applyListSharingToQuery(query, req, def.moduleKey);
    const ids = parseExportIds(req);
    const excludedIds = parseExportIds(req, 'excludedIds');
    if (ids) query._id = { $in: ids };
    else if (excludedIds) query._id = { $nin: excludedIds };

    await respondWithExport(req, res, { module, query, label });
  } catch (error) {
    console.error(`Export ${label} error:`, error);
    if (!res.headersSent) {
      res.status(error.statusCode || 500).json({
        success: false,
        message: error.statusCode ? error.message : `Error exporting ${label}`,
      });
    } else {
      res.destroy(error);
    }
  }
}

const createExportHandler = (moduleKey) => (req, res) => exportModuleRecords(req, res, moduleKey);

// @route   GET|POST /api/modules/:moduleKey/export
const exportModule = (req, res) => exportModuleRecords(req, res, req.params.moduleKey);
// @route   GET|POST /api/csv/export/{contacts|deals|organizations|tasks|items|events}
const exportContacts = createExportHandler('people');
const exportDeals = createExportHandler('deals');
const exportOrganizations = createExportHandler('organizations');
const exportTasks = createExportHandler('tasks');
const exportItems = createExportHandler('items');
const exportEvents = createExportHandler('events');
// @route   GET|POST /api/audit/assignments/export
const exportAssignments = createExportHandler('assignments');

const exportLearningRecords = (req, res) => {
  const moduleKey = `learning_${String(req.params.entity || '').replace(/-/g, '_')}`;
  if (!LEARNING_EXPORT_MODULE_KEYS.includes(moduleKey)) {
    return res.status(404).json({ success: false, message: 'Unknown learning export' });
  }
  return exportModuleRecords(req, res, moduleKey);
};

module.exports = {
  parseCSVFile,
  stageCsvUploadRoute,
  checkContactDuplicates,
  checkDealDuplicates,
  checkTaskDuplicates,
  checkOrganizationDuplicates,
  checkCaseDuplicates,
  checkItemDuplicates,
  importContacts,
  importDeals,
  importTasks,
  importOrganizations,
  importCases,
  importItems,
  exportModule,
  exportAssignments,
  exportLearningRecords,
  exportContacts,
  exportDeals,
  exportTasks,
  exportOrganizations,
  exportItems,
  exportEvents
};

