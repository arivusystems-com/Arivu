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

const IncomingWebhookSchema = new mongoose.Schema(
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
    moduleKey: { type: String, required: true, trim: true, lowercase: true },
    action: {
      type: String,
      enum: ['create', 'update', 'upsert', 'delete'],
      default: 'create'
    },
    matchField: { type: String, trim: true, default: 'email' },
    fieldMappings: { type: [FieldMappingSchema], default: [] },
    webhookKey: { type: String, required: true, trim: true, unique: true, index: true },
    secretHash: { type: String, required: true },
    allowedIps: { type: [String], default: [] },
    ownerUserId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null }
  },
  { timestamps: true }
);

IncomingWebhookSchema.index({ organizationId: 1, enabled: 1 });

module.exports = wrapTenantModel(mongoose.model('IncomingWebhook', IncomingWebhookSchema));
