const mongoose = require('mongoose');
const { wrapTenantModel } = require('../utils/tenantModelProxy');

const { Schema } = mongoose;

const ExportJobSchema = new Schema({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  requestedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  module: { type: String, required: true },
  status: {
    type: String,
    enum: ['queued', 'processing', 'completed', 'failed', 'expired'],
    default: 'queued',
  },
  // EJSON-serialized Mongo filter, already scoped to the tenant and the requester's visibility.
  query: { type: String, required: true },
  stats: {
    total: { type: Number, default: 0 },
    processed: { type: Number, default: 0 },
  },
  fileName: { type: String, required: true },
  storageRef: { type: String, default: null },
  fileSize: { type: Number, default: 0 },
  error: { type: String, default: null },
  startedAt: { type: Date, default: null },
  completedAt: { type: Date, default: null },
  expiresAt: { type: Date, default: null },
}, { timestamps: true });

ExportJobSchema.index({ organizationId: 1, requestedBy: 1, createdAt: -1 });
ExportJobSchema.index({ status: 1, expiresAt: 1 });

module.exports = wrapTenantModel(mongoose.model('ExportJob', ExportJobSchema));
