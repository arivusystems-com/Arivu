/**
 * Seed dashboard templates for A4 catalog (client designer quick-start).
 */
const ANALYTICS_DASHBOARD_TEMPLATES = Object.freeze([
  {
    templateKey: 'sales_pipeline',
    name: 'Sales Pipeline',
    description: 'Pipeline stages, open deals KPI, and deal trends',
    category: 'team',
    icon: 'chart-bar',
    suggestedWidgets: ['pipeline_by_stage', 'open_deals_kpi'],
  },
  {
    templateKey: 'sales_overview',
    name: 'Sales Overview',
    description: 'Revenue, pipeline, forecast vs target, pipeline health, rep performance and activity',
    category: 'team',
    appKey: 'SALES',
    icon: 'presentation-chart-line',
    suggestedWidgets: [],
  },
  {
    templateKey: 'helpdesk_sla',
    name: 'Helpdesk SLA',
    description: 'Cases by priority and support workload overview',
    category: 'app',
    appKey: 'HELPDESK',
    icon: 'lifebuoy',
    suggestedWidgets: ['cases_by_priority'],
  },
  {
    templateKey: 'executive_summary',
    name: 'Executive Summary',
    description: 'High-level KPIs and charts for leadership reviews',
    category: 'executive',
    icon: 'presentation-chart-line',
    suggestedWidgets: ['open_deals_kpi', 'pipeline_by_stage', 'cases_by_priority'],
  },
]);

const rule = (fieldKey, operator, value) => ({ fieldKey, operator, value });
const and = (...children) => ({ logic: 'AND', children });
const WON = rule('status', 'eq', 'Won');
const LOST = rule('status', 'eq', 'Lost');
const OPEN = rule('status', 'eq', 'Open');
const NO_DATE = 'none';

/**
 * Sales Overview built purely from reports + views. Measure labels are snake_case so
 * calculated-field formulas can reference them. Tiles use a 12-column grid.
 */
const SALES_OVERVIEW_TEMPLATE = Object.freeze({
  templateKey: 'sales_overview',
  name: 'Sales Overview',
  reports: [
    {
      key: 'won_revenue',
      name: 'Won Revenue by Week',
      primaryModule: 'deals',
      filterTree: and(WON),
      rowGroups: [{ field: 'actualCloseDate', dateGranularity: 'week' }],
      aggregations: [{ fn: 'sum', field: 'amount', label: 'won_revenue' }],
      views: [
        {
          key: 'kpi',
          name: 'Total Revenue',
          type: 'kpi',
          config: {
            variant: 'sparkline-bar',
            dimensions: ['actualCloseDate'],
            measures: ['won_revenue'],
            display: {
              valueFormat: 'currency',
              icon: 'currency',
              accent: 'success',
              comparisonPeriod: 'previous_period',
              comparisonDateField: 'actualCloseDate',
              dashboardDateField: 'actualCloseDate',
            },
          },
        },
      ],
    },
    {
      key: 'targets',
      name: 'Current Period Targets',
      primaryModule: 'targets',
      filterTree: and(rule('isCurrentPeriod', 'eq', true), rule('lifecycleStatus', 'is_any_of', ['active', 'locked'])),
      aggregations: [
        { fn: 'sum', field: 'targetValue', label: 'target_total' },
        { fn: 'sum', field: 'achievedValue', label: 'achieved_total' },
        { fn: 'sum', field: 'forecastValue', label: 'forecast_total' },
      ],
      calculatedFields: [{ key: 'target_remaining', label: 'Target Remaining', expression: 'target_total - achieved_total' }],
      views: [
        { key: 'target', name: 'Target', type: 'kpi', config: { measures: ['target_total'], display: { valueFormat: 'currency', dashboardDateField: NO_DATE } } },
        { key: 'remaining', name: 'Target Remaining', type: 'kpi', config: { measures: ['target_remaining'], display: { valueFormat: 'currency', dashboardDateField: NO_DATE } } },
        {
          key: 'forecast_vs_target',
          name: 'Forecast vs Target',
          type: 'kpi',
          config: {
            variant: 'kpi-progress',
            measures: ['forecast_total'],
            display: { valueFormat: 'currency', icon: 'trending', targetViewRef: 'targets.target', dashboardDateField: NO_DATE },
          },
        },
      ],
    },
    {
      key: 'open_pipeline',
      name: 'Open Pipeline',
      primaryModule: 'deals',
      filterTree: and(OPEN),
      aggregations: [
        { fn: 'sum', field: 'amount', label: 'pipeline_value' },
        { fn: 'sum', expression: { type: 'product', fields: ['amount', 'probability'], scale: 0.01 }, label: 'weighted_forecast' },
        { fn: 'count', field: '_id', label: 'open_deals' },
      ],
      views: [
        { key: 'value', name: 'Pipeline Value', type: 'kpi', config: { variant: 'delta', measures: ['pipeline_value'], display: { valueFormat: 'currency', icon: 'briefcase', accent: 'primary', dashboardDateField: NO_DATE } } },
        { key: 'forecast', name: 'Forecast', type: 'kpi', config: { variant: 'delta', measures: ['weighted_forecast'], display: { valueFormat: 'currency', icon: 'chart', accent: 'info', subtitle: 'Probability-weighted', dashboardDateField: NO_DATE } } },
        {
          key: 'coverage',
          name: 'Pipeline Coverage',
          type: 'kpi',
          config: {
            variant: 'delta',
            measures: ['pipeline_value'],
            display: { valueFormat: 'ratio', icon: 'sparkles', accent: 'warning', subtitle: 'Open pipeline / remaining target', targetViewRef: 'targets.remaining', dashboardDateField: NO_DATE },
          },
        },
      ],
    },
    {
      key: 'win_rate',
      name: 'Win Rate',
      primaryModule: 'deals',
      aggregations: [
        { fn: 'count', field: '_id', where: [WON], label: 'won_deals' },
        { fn: 'count', field: '_id', where: [LOST], label: 'lost_deals' },
      ],
      calculatedFields: [{ key: 'win_rate', label: 'Win Rate', expression: 'won_deals / (won_deals + lost_deals) * 100' }],
      views: [
        { key: 'kpi', name: 'Win Rate', type: 'kpi', config: { variant: 'delta', measures: ['win_rate'], display: { valueFormat: 'percent', icon: 'check', accent: 'success', dashboardDateField: 'actualCloseDate' } } },
      ],
    },
    {
      key: 'sales_cycle',
      name: 'Sales Cycle',
      primaryModule: 'deals',
      filterTree: and(WON),
      aggregations: [{ fn: 'avg', expression: { type: 'date_diff_days', from: 'createdAt', to: 'actualCloseDate', nonNegative: true }, label: 'avg_cycle_days' }],
      views: [
        { key: 'kpi', name: 'Avg Sales Cycle', type: 'kpi', config: { variant: 'delta', measures: ['avg_cycle_days'], display: { valueFormat: 'days', icon: 'clock', accent: 'neutral', dashboardDateField: 'actualCloseDate' } } },
      ],
    },
    {
      key: 'pipeline_by_stage',
      name: 'Open Pipeline by Stage',
      primaryModule: 'deals',
      filterTree: and(OPEN),
      rowGroups: [{ field: 'stage' }],
      aggregations: [
        { fn: 'count', field: '_id', label: 'deals' },
        { fn: 'sum', field: 'amount', label: 'value' },
      ],
      views: [
        { key: 'health', name: 'Pipeline Health', type: 'summary', config: { variant: 'bar-list', dimensions: ['stage'], measures: ['deals'], display: { dashboardDateField: NO_DATE } } },
        { key: 'conversion', name: 'Stage Conversion', type: 'summary', config: { variant: 'step-conversion', dimensions: ['stage'], measures: ['deals'], display: { dashboardDateField: NO_DATE } } },
      ],
    },
    {
      key: 'stuck_deals',
      name: 'Stuck Deals',
      primaryModule: 'deals',
      filterTree: and(OPEN, rule('updatedAt', 'older_than_days', 14)),
      aggregations: [{ fn: 'count', field: '_id', label: 'stuck_deals' }],
      views: [
        {
          key: 'callout',
          name: 'Stuck Deals',
          type: 'kpi',
          config: {
            variant: 'callout',
            measures: ['stuck_deals'],
            display: { accent: 'warning', icon: 'bolt', messageTemplate: '{value} open deals have had no update in 14+ days.', dashboardDateField: NO_DATE },
          },
        },
      ],
    },
    {
      key: 'rep_performance',
      name: 'Rep Performance',
      primaryModule: 'deals',
      rowGroups: [{ field: 'assignedTo' }],
      aggregations: [
        { fn: 'sum', field: 'amount', where: [WON], label: 'revenue_won' },
        { fn: 'sum', field: 'amount', where: [OPEN], label: 'pipeline_open' },
        { fn: 'count', field: '_id', where: [WON], label: 'won' },
        { fn: 'count', field: '_id', where: [LOST], label: 'lost' },
      ],
      calculatedFields: [{ key: 'win_rate', label: 'Win Rate', expression: 'won / (won + lost) * 100' }],
      views: [
        {
          key: 'table',
          name: 'Rep Performance',
          type: 'table',
          config: {
            sort: { field: 'revenue_won', dir: 'desc' },
            display: { columnFormats: { assignedTo: 'avatar', revenue_won: 'currency', pipeline_open: 'currency', win_rate: 'progress' } },
          },
        },
        {
          key: 'forecast_by_rep',
          name: 'Open Pipeline by Rep',
          type: 'summary',
          config: { variant: 'ranked-list', dimensions: ['assignedTo'], measures: ['pipeline_open'], sort: { field: 'pipeline_open', dir: 'desc' }, limit: 8, display: { valueFormat: 'currency' } },
        },
      ],
    },
    {
      key: 'activities_weekly',
      name: 'Deal Activities by Week',
      primaryModule: 'deal_activities',
      rowGroups: [{ field: 'createdAt', dateGranularity: 'week' }, { field: 'activityType' }],
      aggregations: [{ fn: 'count', field: '_id', label: 'activities' }],
      views: [
        { key: 'trend', name: 'Activities', type: 'chart', config: { chartType: 'line', dimensions: ['createdAt'], measures: ['activities'], series: 'activityType', display: { tabViewRefs: ['pipeline_created.trend', 'activities_by_rep.list'] } } },
      ],
    },
    {
      key: 'pipeline_created',
      name: 'Pipeline Created by Week',
      primaryModule: 'deals',
      rowGroups: [{ field: 'createdAt', dateGranularity: 'week' }],
      aggregations: [{ fn: 'sum', field: 'amount', label: 'new_pipeline' }],
      views: [
        { key: 'trend', name: 'Pipeline Created', type: 'chart', config: { chartType: 'bar', dimensions: ['createdAt'], measures: ['new_pipeline'] } },
      ],
    },
    {
      key: 'activities_by_rep',
      name: 'Deal Activities by Rep',
      primaryModule: 'deal_activities',
      rowGroups: [{ field: 'ownerId' }],
      aggregations: [{ fn: 'count', field: '_id', label: 'activities' }],
      views: [
        { key: 'list', name: 'Activities by Rep', type: 'summary', config: { variant: 'ranked-list', dimensions: ['ownerId'], measures: ['activities'], sort: { field: 'activities', dir: 'desc' }, limit: 8 } },
      ],
    },
  ],
  tiles: [
    { view: 'won_revenue.kpi', layout: { x: 0, y: 0, w: 2, h: 3 } },
    { view: 'open_pipeline.value', layout: { x: 2, y: 0, w: 2, h: 3 } },
    { view: 'open_pipeline.forecast', layout: { x: 4, y: 0, w: 2, h: 3 } },
    { view: 'win_rate.kpi', layout: { x: 6, y: 0, w: 2, h: 3 } },
    { view: 'sales_cycle.kpi', layout: { x: 8, y: 0, w: 2, h: 3 } },
    { view: 'open_pipeline.coverage', layout: { x: 10, y: 0, w: 2, h: 3 } },
    { view: 'activities_weekly.trend', layout: { x: 0, y: 3, w: 8, h: 6 } },
    { view: 'pipeline_by_stage.health', layout: { x: 8, y: 3, w: 4, h: 6 } },
    { view: 'targets.forecast_vs_target', layout: { x: 0, y: 9, w: 4, h: 4 } },
    { view: 'stuck_deals.callout', layout: { x: 4, y: 9, w: 4, h: 4 } },
    { view: 'pipeline_by_stage.conversion', layout: { x: 8, y: 9, w: 4, h: 4 } },
    { view: 'rep_performance.table', layout: { x: 0, y: 13, w: 8, h: 6 } },
    { view: 'rep_performance.forecast_by_rep', layout: { x: 8, y: 13, w: 4, h: 6 } },
  ],
});

module.exports = { ANALYTICS_DASHBOARD_TEMPLATES, SALES_OVERVIEW_TEMPLATE };
