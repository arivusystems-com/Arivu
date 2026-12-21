'use strict';

const mongoose = require('mongoose');
const { wrapTenantModel } = require('../utils/tenantModelProxy');

const { Schema } = mongoose;

/**
 * Records of tenant-created (ModuleDefinition type 'custom') modules.
 * Field values live at the top level, keyed by the module's field keys.
 */
const CustomModuleRecordSchema = new Schema(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
      index: true
    },
    moduleKey: { type: String, required: true, trim: true, lowercase: true },
    recordNumber: { type: String, trim: true },
    customFields: { type: Schema.Types.Mixed, default: {} },
    description: { type: String },
    descriptionVersions: [
      {
        _id: false,
        content: { type: String, default: '' },
        createdAt: { type: Date, default: Date.now },
        createdBy: { type: Schema.Types.ObjectId, ref: 'User' }
      }
    ],
    tags: { type: [String], default: undefined },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    modifiedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    deletedAt: { type: Date, default: null, index: true },
    deletedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null }
  },
  { timestamps: true, strict: false, minimize: false }
);

CustomModuleRecordSchema.index({ organizationId: 1, moduleKey: 1, deletedAt: 1, createdAt: -1 });
CustomModuleRecordSchema.index(
  { organizationId: 1, moduleKey: 1, recordNumber: 1 },
  { unique: true, partialFilterExpression: { recordNumber: { $type: 'string' } } }
);

CustomModuleRecordSchema.pre('validate', async function assignRecordNumber(next) {
  if (this.recordNumber || !this.isNew) return next();
  try {
    const { assignModuleRecordNumber } = require('../utils/assignModuleRecordNumber');
    await assignModuleRecordNumber(this, { moduleKey: this.moduleKey, fieldKey: 'recordNumber' });
    return next();
  } catch (err) {
    return next(err);
  }
});

module.exports = wrapTenantModel(mongoose.model('CustomModuleRecord', CustomModuleRecordSchema));
