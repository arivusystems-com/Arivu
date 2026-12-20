const mongoose = require('mongoose');
const { wrapTenantModel } = require('../utils/tenantModelProxy');
const Schema = mongoose.Schema;

const ImportErrorSchema = new Schema({
  organizationId: {
    type: Schema.Types.ObjectId,
    ref: 'Organization',
    required: true,
  },
  importHistoryId: {
    type: Schema.Types.ObjectId,
    ref: 'ImportHistory',
    required: true,
  },
  row: {
    type: Number,
    required: true,
  },
  error: {
    type: String,
    required: true,
  },
}, {
  timestamps: { createdAt: true, updatedAt: false },
});

ImportErrorSchema.index({ organizationId: 1, importHistoryId: 1, row: 1 }, { unique: true });
ImportErrorSchema.index({ organizationId: 1, importHistoryId: 1, createdAt: 1 });

module.exports = wrapTenantModel(mongoose.model('ImportError', ImportErrorSchema));
