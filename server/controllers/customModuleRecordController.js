'use strict';

const mongoose = require('mongoose');
const ModuleDefinition = require('../models/ModuleDefinition');
const CustomModuleRecord = require('../models/CustomModuleRecord');
const { appendRecordActivityLog, appendFieldChangeLogs } = require('../utils/recordActivityLogger');

const RESERVED_KEYS = new Set([
  '_id', 'id', '__v', 'organizationId', 'moduleKey', 'recordNumber', 'createdBy', 'modifiedBy',
  'createdAt', 'updatedAt', 'deletedAt', 'deletedBy', 'descriptionVersions', 'customFields',
]);
const DESCRIPTION_VERSION_RETENTION_DAYS = 365;
const SORTABLE_SYSTEM_KEYS = new Set(['createdAt', 'updatedAt', 'recordNumber']);
const MAX_LIMIT = 200;

const fieldKeyOf = (field) => String(field?.key || field?.name || '').trim();

function isWritableField(field) {
  const key = fieldKeyOf(field);
  if (!key || RESERVED_KEYS.has(key) || key.startsWith('$') || key.includes('.')) return false;
  if (field.system === true || field.readonly === true) return false;
  return String(field.type || '').toLowerCase() !== 'auto-number';
}

/** Cheap pre-auth gate so unknown /api paths keep returning 404 instead of 401. */
async function requireKnownCustomModuleKey(req, res, next) {
  try {
    const key = String(req.params.moduleKey || '').toLowerCase().trim();
    if (!/^[a-z0-9_-]{1,64}$/.test(key)) return next('router');
    const exists = await ModuleDefinition.exists({ key, type: 'custom', organizationId: { $ne: null } });
    return next(exists ? undefined : 'router');
  } catch (error) {
    return next(error);
  }
}

/** Resolves the tenant's custom module for `:moduleKey`; anything else falls through to the 404 handler. */
async function resolveCustomModule(req, res, next) {
  try {
    const moduleKey = String(req.params.moduleKey || '').toLowerCase().trim();
    const definition = await ModuleDefinition.findOne({
      organizationId: req.user.organizationId,
      key: moduleKey,
      type: 'custom',
    })
      .select('key fields label')
      .lean();
    if (!definition) return next('router');

    const fields = Array.isArray(definition.fields) ? definition.fields : [];
    req.customModule = {
      moduleKey,
      fields,
      writableKeys: new Set(fields.filter(isWritableField).map(fieldKeyOf)),
    };
    return next();
  } catch (error) {
    return next(error);
  }
}

function pickWritableValues(body, writableKeys) {
  const values = {};
  for (const [key, value] of Object.entries(body || {})) {
    if (writableKeys.has(key)) values[key] = value;
  }
  if (body?.customFields && typeof body.customFields === 'object' && !Array.isArray(body.customFields)) {
    for (const [key, value] of Object.entries(body.customFields)) {
      if (writableKeys.has(key)) values[key] = value;
    }
  }
  if (Array.isArray(body?.tags)) {
    values.tags = [...new Set(body.tags.map((tag) => String(tag ?? '').trim()).filter(Boolean))]
      .map((tag) => tag.slice(0, 100))
      .slice(0, 100);
  }
  return values;
}

function scopedQuery(req, extra = {}) {
  return {
    organizationId: req.user.organizationId,
    moduleKey: req.customModule.moduleKey,
    deletedAt: null,
    ...extra,
  };
}

function parseRecordId(req, res) {
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    res.status(404).json({ success: false, message: 'Record not found' });
    return null;
  }
  return id;
}

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

exports.requireKnownCustomModuleKey = requireKnownCustomModuleKey;
exports.resolveCustomModule = resolveCustomModule;

/** List query shared by the list endpoint and "delete all matching" so both see the same rows. */
function buildCustomRecordListQuery({ organizationId, moduleKey, fields, search }) {
  const query = { organizationId, moduleKey, deletedAt: null };
  const term = String(search || '').trim();
  if (term) {
    const pattern = new RegExp(escapeRegex(term.slice(0, 100)), 'i');
    const textKeys = (fields || [])
      .filter((f) => isWritableField(f) && /text|email|phone|url|picklist/i.test(String(f.type || 'text')))
      .map(fieldKeyOf)
      .slice(0, 20);
    query.$or = [{ recordNumber: pattern }, ...textKeys.map((key) => ({ [key]: pattern }))];
  }
  return query;
}

exports.buildCustomRecordListQuery = buildCustomRecordListQuery;

exports.listRecords = async (req, res) => {
  try {
    const { moduleKey, fields, writableKeys } = req.customModule;
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 25, 1), MAX_LIMIT);
    const query = buildCustomRecordListQuery({
      organizationId: req.user.organizationId,
      moduleKey,
      fields,
      search: req.query.search,
    });

    const sortBy = String(req.query.sortBy || 'createdAt');
    const sortField = SORTABLE_SYSTEM_KEYS.has(sortBy) || writableKeys.has(sortBy) ? sortBy : 'createdAt';
    const sortOrder = String(req.query.sortOrder).toLowerCase() === 'asc' ? 1 : -1;

    const [data, total] = await Promise.all([
      CustomModuleRecord.find(query)
        .sort({ [sortField]: sortOrder, _id: sortOrder })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      CustomModuleRecord.countDocuments(query),
    ]);

    res.json({
      success: true,
      data,
      pagination: {
        currentPage: page,
        totalPages: Math.max(Math.ceil(total / limit), 1),
        totalRecords: total,
        total,
        limit,
      },
    });
  } catch (error) {
    console.error('[customModuleRecord] list error:', error);
    res.status(500).json({ success: false, message: 'Error loading records' });
  }
};

exports.getRecord = async (req, res) => {
  const id = parseRecordId(req, res);
  if (!id) return;
  try {
    const record = await CustomModuleRecord.findOne(scopedQuery(req, { _id: id }))
      .populate([{ path: 'createdBy', select: 'firstName lastName email' }, { path: 'modifiedBy', select: 'firstName lastName email' }])
      .lean();
    if (!record) return res.status(404).json({ success: false, message: 'Record not found' });
    res.json({ success: true, data: record });
  } catch (error) {
    console.error('[customModuleRecord] get error:', error);
    res.status(500).json({ success: false, message: 'Error loading record' });
  }
};

exports.createRecord = async (req, res) => {
  try {
    const { moduleKey, writableKeys } = req.customModule;
    const record = await CustomModuleRecord.create({
      ...pickWritableValues(req.body, writableKeys),
      organizationId: req.user.organizationId,
      moduleKey,
      createdBy: req.user._id,
      modifiedBy: req.user._id,
    });
    await appendRecordActivityLog({
      organizationId: req.user.organizationId,
      moduleKey,
      recordId: record._id,
      authorId: req.user._id,
      action: 'created',
      message: 'Record created',
    }).catch((err) => console.error('[customModuleRecord] activity log error:', err?.message || err));
    res.status(201).json({ success: true, data: record.toObject() });
  } catch (error) {
    console.error('[customModuleRecord] create error:', error);
    res.status(500).json({ success: false, message: 'Error creating record' });
  }
};

exports.updateRecord = async (req, res) => {
  const id = parseRecordId(req, res);
  if (!id) return;
  try {
    const { moduleKey, fields, writableKeys } = req.customModule;
    const updates = pickWritableValues(req.body, writableKeys);
    const current = await CustomModuleRecord.findOne(scopedQuery(req, { _id: id }))
      .select('description')
      .lean();
    if (!current) return res.status(404).json({ success: false, message: 'Record not found' });

    const update = { $set: { ...updates, modifiedBy: req.user._id } };
    const previousDescription = typeof current.description === 'string' ? current.description : '';
    if ('description' in updates && String(updates.description ?? '') !== previousDescription) {
      const retentionCutoff = new Date(Date.now() - DESCRIPTION_VERSION_RETENTION_DAYS * 86400000);
      update.$push = {
        descriptionVersions: {
          $each: [{ content: previousDescription, createdAt: new Date(), createdBy: req.user._id }],
        },
      };
      await CustomModuleRecord.updateOne(
        { _id: id, organizationId: req.user.organizationId },
        { $pull: { descriptionVersions: { createdAt: { $lt: retentionCutoff } } } }
      );
    }

    const previous = await CustomModuleRecord.findOneAndUpdate(
      scopedQuery(req, { _id: id }),
      update,
      { new: false, strict: false }
    ).lean();
    if (!previous) return res.status(404).json({ success: false, message: 'Record not found' });

    const updated = await CustomModuleRecord.findById(id).lean();
    await appendFieldChangeLogs({
      organizationId: req.user.organizationId,
      moduleKey,
      recordId: id,
      authorId: req.user._id,
      previous,
      updated,
      updateDataKeys: Object.keys(updates),
      fieldLabels: fields,
    }).catch((err) => console.error('[customModuleRecord] activity log error:', err?.message || err));
    res.json({ success: true, data: updated });
  } catch (error) {
    console.error('[customModuleRecord] update error:', error);
    res.status(500).json({ success: false, message: 'Error updating record' });
  }
};

exports.deleteRecord = async (req, res) => {
  const id = parseRecordId(req, res);
  if (!id) return;
  try {
    const { moduleKey } = req.customModule;
    const deletionService = require('../services/deletionService');
    const result = await deletionService.moveToTrash({
      moduleKey,
      recordId: id,
      organizationId: req.user.organizationId,
      userId: req.user._id,
      reason: req.body?.reason,
    });
    if (!result.ok) {
      return res.status(404).json({ success: false, message: result.message || 'Record not found' });
    }
    await appendRecordActivityLog({
      organizationId: req.user.organizationId,
      moduleKey,
      recordId: id,
      authorId: req.user._id,
      action: 'deleted',
      message: 'Record deleted',
    }).catch((err) => console.error('[customModuleRecord] activity log error:', err?.message || err));
    res.json({ success: true, message: 'Record deleted' });
  } catch (error) {
    console.error('[customModuleRecord] delete error:', error);
    res.status(500).json({ success: false, message: 'Error deleting record' });
  }
};
