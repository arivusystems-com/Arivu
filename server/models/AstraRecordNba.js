'use strict';

const mongoose = require('mongoose');
const { wrapTenantModel } = require('../utils/tenantModelProxy');

/**
 * Precomputed Astra Next Best Actions for one CRM record (tenant-scoped,
 * user-agnostic). Permission and per-user dismissal filtering happen on read.
 */
const NbaCardSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, maxlength: 160 },
    title: { type: String, required: true, maxlength: 160 },
    rationale: { type: String, default: '', maxlength: 400 },
    prompt: { type: String, required: true, maxlength: 1200 },
    recordId: { type: String, required: true, maxlength: 64 },
    refRecordIds: { type: [String], default: [] },
    risk: { type: String, enum: ['read', 'write'], default: 'read' },
    iconKey: { type: String, default: null, maxlength: 40 },
  },
  { _id: false },
);

const AstraRecordNbaSchema = new mongoose.Schema(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
      index: true,
    },
    moduleKey: { type: String, required: true, trim: true, maxlength: 60 },
    recordId: { type: String, required: true, trim: true, maxlength: 64 },
    cards: { type: [NbaCardSchema], default: [] },
    source: { type: String, enum: ['ai', 'rules'], default: 'rules' },
    status: { type: String, enum: ['ready', 'pending', 'failed'], default: 'pending' },
    contextHash: { type: String, default: null, maxlength: 64 },
    generatedAt: { type: Date, default: null },
    expiresAt: { type: Date, default: null, index: true },
    lastViewedAt: { type: Date, default: null },
    model: { type: String, default: null, maxlength: 120 },
    latencyMs: { type: Number, default: null },
    failureReason: { type: String, default: null, maxlength: 200 },
    dismissals: {
      type: [
        new mongoose.Schema(
          {
            userId: { type: String, required: true },
            cardKey: { type: String, required: true },
            at: { type: Date, default: Date.now },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
  },
  { timestamps: true },
);

AstraRecordNbaSchema.index({ organizationId: 1, moduleKey: 1, recordId: 1 }, { unique: true });
AstraRecordNbaSchema.index({ expiresAt: 1, lastViewedAt: 1 });

module.exports = wrapTenantModel(mongoose.model('AstraRecordNba', AstraRecordNbaSchema));
