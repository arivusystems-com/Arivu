'use strict';

const mongoose = require('mongoose');
const { wrapTenantModel } = require('../utils/tenantModelProxy');

const FieldMappingSchema = new mongoose.Schema(
  {
    source: { type: String, required: true, trim: true },
    target: { type: String, required: true, trim: true }
  },
  { _id: false }
);

const OutgoingWebhookSchema = new mongoose.Schema(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
      index: true
    },
    name: { type: String, required: true, trim: true },
    description: { type: String, trim: true, default: '' },
    enabled: { type: Boolean, default: true, index: true },
    url: { type: String, required: true, trim: true },
    moduleKey: { type: String, required: true, trim: true, lowercase: true },
    events: { type: [String], default: [] },
    fieldMappings: { type: [FieldMappingSchema], default: [] },
    secretEnc: { type: String, required: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null }
  },
  { timestamps: true }
);

OutgoingWebhookSchema.index({ organizationId: 1, enabled: 1, moduleKey: 1 });

module.exports = wrapTenantModel(mongoose.model('OutgoingWebhook', OutgoingWebhookSchema));
