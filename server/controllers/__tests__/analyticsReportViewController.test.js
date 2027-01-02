const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ORG = '507f1f77bcf86cd799439001';
const USER = { _id: '507f1f77bcf86cd799439011', organizationId: ORG };
const state = { report: null, views: [], reports: [], dashboard: null, runs: [], pushed: null };

const lean = (value) => ({ lean: async () => value });
function stub(relPath, exports) {
  const file = require.resolve(path.join(__dirname, '..', '..', relPath));
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}

stub('models/AnalyticsReport', {
  findOne: () => lean(state.report),
  find: () => lean(state.reports),
});
stub('models/AnalyticsReportView', { find: () => lean(state.views) });
stub('models/AnalyticsDashboard', {
  findOne: () => lean(state.dashboard),
  findOneAndUpdate: (_q, update) => {
    state.pushed = update.$push.tiles.$each;
    return lean({ ...state.dashboard, tiles: state.pushed });
  },
});
stub('services/analytics/analyticsReportAccessService', {
  canViewReport: async () => true,
  assertReportViewAccess: async () => {},
  assertReportEditAccess: async () => {},
  passesVisibility: () => true,
  buildReportAccessContext: async () => ({}),
  buildReportListVisibilityFilter: async () => ({}),
  userBypassesReportSharing: () => true,
});
stub('services/analytics/analyticsExecutionService', {
  runAnalyticsReportCore: async (report, ctx) => {
    state.runs.push({ report, ctx });
    return { columns: [], rows: [] };
  },
});

const { drillReport, addTiles, viewDocFromWidget } = require('../analyticsReportViewController');

function mockRes() {
  const res = { statusCode: 200, body: null };
  res.status = (code) => ((res.statusCode = code), res);
  res.json = (body) => ((res.body = body), res);
  return res;
}

describe('analyticsReportViewController', () => {
  beforeEach(() => {
    state.report = { _id: 'r1', organizationId: ORG, rowGroups: ['status', 'priority'], appKey: 'HELPDESK' };
    state.runs = [];
    state.pushed = null;
  });

  describe('drillReport', () => {
    it('rejects drill fields outside the report grouping', async () => {
      const res = mockRes();
      await drillReport({ user: USER, params: { reportId: 'r1' }, body: { path: [{ field: 'salary', value: 1 }] } }, res);
      assert.equal(res.statusCode, 400);
      assert.equal(res.body.code, 'INVALID_DRILL_FIELD');
      assert.equal(state.runs.length, 0);
    });

    it('rejects an arbitrary nextField', async () => {
      const res = mockRes();
      await drillReport({ user: USER, params: { reportId: 'r1' }, body: { path: [], nextField: 'ssn' } }, res);
      assert.equal(res.body.code, 'INVALID_DRILL_FIELD');
    });

    it('drills into the next group level with server-built filters', async () => {
      const res = mockRes();
      await drillReport({ user: USER, params: { reportId: 'r1' }, body: { path: [{ field: 'status', value: 'open' }] } }, res);
      assert.equal(res.statusCode, 200);
      const { report, ctx } = state.runs[0];
      assert.deepEqual(report.rowGroups, ['priority']);
      assert.equal(ctx.organizationId, ORG);
      assert.deepEqual(ctx.runtimeFilters, { logic: 'AND', children: [{ fieldKey: 'status', operator: 'eq', value: 'open' }] });
      assert.equal(res.body.data.drill.level, 'group');
    });

    it('returns records at the last level and maps empty values to is_empty', async () => {
      const res = mockRes();
      const body = { path: [{ field: 'status', value: '' }, { field: 'priority', value: 'high' }] };
      await drillReport({ user: USER, params: { reportId: 'r1' }, body }, res);
      assert.equal(state.runs[0].report.type, 'tabular');
      assert.deepEqual(state.runs[0].ctx.runtimeFilters.children[0], { fieldKey: 'status', operator: 'is_empty' });
      assert.equal(res.body.data.drill.level, 'records');
    });
  });

  describe('addTiles', () => {
    const appDashboard = { _id: 'd1', organizationId: ORG, category: 'app', appKey: 'SALES', tiles: [] };

    it('blocks widgets from another app on an App dashboard', async () => {
      state.dashboard = appDashboard;
      state.views = [{ _id: 'v1', reportId: 'r1' }];
      state.reports = [{ _id: 'r1', appKey: 'HELPDESK' }];
      const res = mockRes();
      await addTiles({ user: USER, params: { id: 'd1' }, body: { viewIds: ['v1'] } }, res);
      assert.equal(res.body.code, 'APP_MISMATCH');
      assert.equal(state.pushed, null);
    });

    it('accepts widgets from any app on a custom dashboard', async () => {
      state.dashboard = { ...appDashboard, category: 'custom', appKey: null, ownerId: USER._id };
      state.views = [{ _id: 'v1', reportId: 'r1' }];
      state.reports = [{ _id: 'r1', appKey: 'HELPDESK' }];
      const res = mockRes();
      await addTiles({ user: USER, params: { id: 'd1' }, body: { viewIds: ['v1'] } }, res);
      assert.equal(res.statusCode, 200);
      assert.equal(state.pushed.length, 1);
    });
  });

  describe('viewDocFromWidget', () => {
    const report = { _id: 'r1', organizationId: ORG, appKey: 'SALES' };

    it('maps chart widgets and falls back for unknown chart types', () => {
      const doc = viewDocFromWidget({ _id: 'w1', name: 'By stage', chartType: 'map', columnMapping: { dimension: 'stage', metric: 'count' } }, report, USER._id);
      assert.equal(doc.type, 'chart');
      assert.equal(doc.config.chartType, 'bar');
      assert.deepEqual(doc.config.dimensions, ['stage']);
      assert.equal(doc.legacyWidgetId, 'w1');
    });

    it('maps KPI widgets', () => {
      const doc = viewDocFromWidget({ chartType: 'kpi', kpiValueField: 'count', columnMapping: {} }, report, USER._id);
      assert.equal(doc.type, 'kpi');
      assert.equal(doc.config.chartType, null);
      assert.deepEqual(doc.config.measures, ['count']);
      assert.equal(doc.legacyWidgetId, null);
    });
  });

  describe('sanitizeViewConfig (security & validation)', () => {
    const { sanitizeViewConfig } = require('../analyticsReportViewController');

    it('accepts valid radar chartType, variant, and display config', () => {
      const out = sanitizeViewConfig({
        chartType: 'radar',
        variant: 'donut-center',
        display: {
          subtitle: 'Last 6 months',
          accent: 'primary',
          icon: 'chart',
          comparisonPeriod: 'previous_month',
          targetValue: 100,
          columnFormats: { status: 'badge', amount: 'signedCurrency' },
        },
      });
      assert.equal(out.chartType, 'radar');
      assert.equal(out.variant, 'donut-center');
      assert.equal(out.display.accent, 'primary');
      assert.equal(out.display.columnFormats.status, 'badge');
    });

    it('rejects invalid variant and unknown display keys', () => {
      assert.throws(() => sanitizeViewConfig({ variant: 'evil-widget' }), { code: 'INVALID_VIEW_VARIANT' });
      assert.throws(() => sanitizeViewConfig({ display: { html: '<script>x</script>' } }), { code: 'INVALID_VIEW_CONFIG' });
    });

    it('rejects prototype-polluting keys', () => {
      const malicious = JSON.parse('{"display":{"__proto__":{"polluted":true}}}');
      assert.throws(() => sanitizeViewConfig(malicious), { code: 'INVALID_VIEW_CONFIG' });
    });

    it('accepts sales widget keys and rejects unsafe values', () => {
      const id = '64b000000000000000000001';
      const out = sanitizeViewConfig({
        variant: 'kpi-progress',
        display: {
          valueFormat: 'ratio',
          messageTemplate: '{value} stuck',
          targetViewId: id,
          tabViewIds: [id, id],
          dashboardDateField: 'actualCloseDate',
          comparisonDateField: 'actualCloseDate',
        },
      });
      assert.deepEqual(out.display.tabViewIds, [id]);
      const bad = (display) => assert.throws(() => sanitizeViewConfig({ display }), { code: 'INVALID_VIEW_CONFIG' });
      bad({ valueFormat: 'html' });
      bad({ targetViewId: { $ne: null } });
      bad({ tabViewIds: [id, id, id, id, id].map((v, i) => v.slice(0, -1) + i) });
      bad({ dashboardDateField: '$where' });
      bad({ comparisonDateField: 'a b' });
      bad({ messageTemplate: 'x'.repeat(201) });
    });
  });
});
