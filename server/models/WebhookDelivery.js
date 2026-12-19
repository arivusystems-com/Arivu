'use strict';

const mongoose = require('mongoose');
const { wrapTenantModel } = require('../utils/tenantModelProxy');

const WebhookDeliverySchema = new mongoose.Schema(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
      index: true
    },
    direction: { type: String, enum: ['incoming', 'outgoing'], required: true, index: true },
    webhookId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    webhookName: { type: String, trim: true, default: '' },
    deliveryKey: { type: String, trim: true, default: null, index: true },
    eventType: { type: String, trim: true, default: '' },
    status: {
      type: String,
      enum: ['queued', 'success', 'failed', 'duplicate'],
      default: 'queued',
      index: true
    },
    httpStatus: { type: Number, default: null },
    attempt: { type: Number, default: 1 },
    error: { type: String, default: '' },
    requestPreview: { type: mongoose.Schema.Types.Mixed, default: null },
    responsePreview: { type: String, default: '' },
    recordId: { type: String, default: null }
  },
  { timestamps: true }
);

WebhookDeliverySchema.index({ organizationId: 1, createdAt: -1 });
WebhookDeliverySchema.index(
  { organizationId: 1, webhookId: 1, deliveryKey: 1 },
  { unique: true, partialFilterExpression: { deliveryKey: { $type: 'string' } } }
);

module.exports = wrapTenantModel(mongoose.model('WebhookDelivery', WebhookDeliverySchema));
