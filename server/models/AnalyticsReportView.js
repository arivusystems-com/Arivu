const mongoose = require('mongoose');
const { wrapTenantModel } = require('../utils/tenantModelProxy');
const {
  ANALYTICS_REPORT_VIEW_TYPES,
  ANALYTICS_CHART_TYPES,
  ANALYTICS_VIEW_VARIANTS,
} = require('../constants/analytics');

const { Schema } = mongoose;

const AnalyticsReportViewSchema = new Schema(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    reportId: { type: Schema.Types.ObjectId, ref: 'AnalyticsReport', required: true },
    appKey: { type: String, trim: true, default: null },
    name: { type: String, required: true, trim: true },
    type: { type: String, enum: ANALYTICS_REPORT_VIEW_TYPES, required: true, default: 'table' },
    config: {
      chartType: { type: String, enum: ANALYTICS_CHART_TYPES, default: null },
      variant: { type: String, enum: ANALYTICS_VIEW_VARIANTS, default: null },
      dimensions: { type: [String], default: [] },
      measures: { type: [String], default: [] },
      series: { type: String, default: null },
      axes: { type: Schema.Types.Mixed, default: null },
      colors: { type: [String], default: [] },
      thresholds: { type: Schema.Types.Mixed, default: null },
      display: { type: Schema.Types.Mixed, default: null },
      limit: { type: Number, default: null, min: 1, max: 500 },
      sort: { type: Schema.Types.Mixed, default: null },
    },
    isDefault: { type: Boolean, default: false },
    legacyWidgetId: { type: Schema.Types.ObjectId, default: null },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    deletedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

AnalyticsReportViewSchema.index({ organizationId: 1, reportId: 1, deletedAt: 1 });
AnalyticsReportViewSchema.index({ organizationId: 1, appKey: 1, deletedAt: 1, updatedAt: -1 });
AnalyticsReportViewSchema.index(
  { organizationId: 1, legacyWidgetId: 1 },
  { unique: true, partialFilterExpression: { legacyWidgetId: { $type: 'objectId' } } }
);

module.exports = wrapTenantModel(mongoose.model('AnalyticsReportView', AnalyticsReportViewSchema));
