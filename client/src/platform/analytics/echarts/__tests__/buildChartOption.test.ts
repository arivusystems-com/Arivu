import { describe, expect, it } from 'vitest';
import type { AnalyticsExecuteResult } from '@/types/analytics.types';
import { buildChartOption } from '../buildChartOption';

const result: AnalyticsExecuteResult = {
  columns: [
    { key: 'status', label: 'Status' },
    { key: 'priority', label: 'Priority' },
    { key: 'count', label: 'Count', type: 'number' },
  ],
  rows: [
    { status: 'Open', priority: 'High', count: 4 },
    { status: 'Closed', priority: 'Low', count: 9 },
    { status: 'Pending', priority: 'High', count: 2 },
  ],
  meta: { totalRows: 3, truncated: false, executionMs: 1, reportId: 'r1', reportVersion: 1 },
};

const columnMapping = { dimension: 'status', metric: 'count' };
const CHART_TYPES = [
  'bar', 'stacked_bar', 'horizontal_bar', 'line', 'area', 'stacked_area', 'step', 'combo', 'pie', 'donut', 'funnel',
  'treemap', 'sunburst', 'waterfall', 'histogram', 'boxplot', 'scatter', 'bubble', 'heatmap', 'sankey', 'gauge', 'radar',
] as const;

function seriesOf(option: Record<string, unknown> | null): Array<Record<string, unknown>> {
  const series = option?.series;
  return Array.isArray(series) ? series : series ? [series as Record<string, unknown>] : [];
}

describe('buildChartOption', () => {
  it.each(CHART_TYPES)('builds a renderable option for %s', (chartType) => {
    const series = seriesOf(buildChartOption(result, { chartType, columnMapping: { ...columnMapping, series: 'priority' } }));
    expect(series.length).toBeGreaterThan(0);
  });

  it('returns null without rows', () => {
    expect(buildChartOption({ ...result, rows: [] }, { chartType: 'bar', columnMapping })).toBeNull();
  });

  it('aliases stacked and step variants', () => {
    expect(seriesOf(buildChartOption(result, { chartType: 'stacked_bar', columnMapping }))[0]?.type).toBe('bar');
    expect(seriesOf(buildChartOption(result, { chartType: 'step', columnMapping }))[0]?.step).toBeTruthy();
  });

  it('bins histogram values without losing rows', () => {
    const data = seriesOf(buildChartOption(result, { chartType: 'histogram', columnMapping }))[0]?.data as number[];
    expect(data.reduce((sum, n) => sum + n, 0)).toBe(result.rows.length);
  });

  it('builds modern widget variants (sparkline, proportion-bar, donut-center, semicircle/segmented gauge)', () => {
    const spark = buildChartOption(result, { chartType: 'area', variant: 'sparkline-area', columnMapping });
    expect((spark?.xAxis as Record<string, unknown>)?.show).toBe(false);

    const propBar = buildChartOption(result, { chartType: 'bar', variant: 'proportion-bar', columnMapping });
    expect(seriesOf(propBar).length).toBe(result.rows.length);

    const donutCenter = buildChartOption(result, { chartType: 'donut', variant: 'donut-center', columnMapping });
    expect((donutCenter?.title as Record<string, unknown>)?.text).toBe('15');

    const semiGauge = buildChartOption(result, { chartType: 'gauge', variant: 'gauge-semicircle', display: { targetValue: 10 }, columnMapping });
    expect(seriesOf(semiGauge)[0]?.startAngle).toBe(180);

    const segGauge = buildChartOption(result, { chartType: 'gauge', variant: 'gauge-segmented', columnMapping });
    expect((seriesOf(segGauge)[0]?.splitLine as Record<string, unknown>)?.show).toBe(true);
  });
});
