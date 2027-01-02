import type {
  AnalyticsExecuteResult,
  AnalyticsViewVariant,
  AnalyticsWidgetDisplayConfig,
} from '@/types/analytics.types';
import { formatUserDate } from '@/utils/localeFormat';
import { formatMeasureValue } from '@/utils/reportViewMeasures';
import {
  ANALYTICS_CHART_PALETTE,
  ANALYTICS_CHART_TOKENS,
  type AnalyticsChartThemeMode,
} from './analyticsChartTheme';
import {
  buildCategoryAxis,
  buildChartAnimationBase,
  buildIndexedBarItemStyle,
  buildLineSeriesOptions,
  buildPieSeriesOptions,
  buildPieSliceColor,
  buildFunnelSliceColor,
  buildPremiumGrid,
  buildPremiumTooltip,
  buildValueAxis,
  seriesColorAt,
  seriesPieColorAt,
} from './chartStyles';

export interface WidgetColumnMapping {
  dimension?: string;
  metric?: string;
  series?: Array<{ field: string; label?: string }>;
}

export interface WidgetChartConfig {
  chartType: string;
  variant?: AnalyticsViewVariant | null;
  display?: AnalyticsWidgetDisplayConfig | null;
  columnMapping?: WidgetColumnMapping;
  orientation?: 'horizontal' | 'vertical';
  stacked?: boolean;
  smooth?: boolean;
  showLegend?: boolean;
  showDataLabels?: boolean;
}

const CHART_TYPE_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  stacked_bar: 'bar',
  horizontal_bar: 'bar',
  stacked_area: 'area',
  step: 'line',
});

function columnKeys(result: AnalyticsExecuteResult): string[] {
  return (result.columns || []).map((col) => col.key);
}

function resolveFieldKey(result: AnalyticsExecuteResult, preferred?: string | null): string | null {
  const keys = columnKeys(result);
  if (preferred && keys.includes(preferred)) return preferred;
  return keys[0] || null;
}

function resolveMetricKey(result: AnalyticsExecuteResult, mapping?: WidgetColumnMapping): string | null {
  const keys = columnKeys(result);
  if (mapping?.metric && keys.includes(mapping.metric)) {
    return mapping.metric;
  }

  const typedNumeric = (result.columns || [])
    .filter((col) => col.type === 'number')
    .map((col) => col.key);
  const countLike = typedNumeric.find((key) =>
    /(?:^|_)(count|total|sum|amount|value|metric)(?:_|$)/i.test(key),
  );
  if (countLike) return countLike;

  const numeric = keys.find((key) => {
    const sample = result.rows?.[0]?.[key];
    return typeof sample === 'number';
  });
  return numeric || keys[keys.length - 1] || null;
}

function isNumericColumn(result: AnalyticsExecuteResult, key: string): boolean {
  const meta = (result.columns || []).find((col) => col.key === key);
  if (meta?.type === 'number') return true;
  const sample = result.rows?.[0]?.[key];
  return typeof sample === 'number';
}

function rowLabel(row: Record<string, unknown>, dimensionKey: string | null): string {
  if (!dimensionKey) return '';
  const value = row[dimensionKey];
  if (value === null || value === undefined) return '—';
  return String(value);
}

function toNumber(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function resolveDimensionKey(
  result: AnalyticsExecuteResult,
  mapping?: WidgetColumnMapping,
): string | null {
  const keys = columnKeys(result);
  if (mapping?.dimension && keys.includes(mapping.dimension)) {
    return mapping.dimension;
  }

  const metricKey = resolveMetricKey(result, mapping);
  const candidates = keys.filter((key) => key !== metricKey);
  if (!candidates.length) return null;

  const stringCol = (result.columns || []).find(
    (col) => col.key !== metricKey && col.type === 'string',
  );
  if (stringCol) return stringCol.key;

  const nonNumeric = candidates.find((key) => !isNumericColumn(result, key));
  if (nonNumeric) return nonNumeric;

  let bestKey: string | null = null;
  let bestUnique = 0;
  for (const key of candidates) {
    const unique = new Set(
      (result.rows || []).map((row) => String(row[key] ?? '')),
    ).size;
    if (unique > bestUnique) {
      bestUnique = unique;
      bestKey = key;
    }
  }

  return bestKey;
}

function buildDistinctPieData(
  rows: Array<Record<string, unknown>>,
  dimensionKey: string | null,
  metricKey: string,
  palette: string[],
  themeMode: AnalyticsChartThemeMode,
) {
  const rim = themeMode === 'dark' ? '#111827' : '#ffffff';
  const seenNames = new Map<string, number>();

  return rows.map((row, index) => {
    let name = rowLabel(row, dimensionKey) || `Item ${index + 1}`;
    const seen = seenNames.get(name) ?? 0;
    seenNames.set(name, seen + 1);
    if (seen > 0) {
      name = `${name} (${seen + 1})`;
    }

    const color = seriesPieColorAt(palette, index);

    return {
      name,
      value: toNumber(row[metricKey]),
      itemStyle: {
        ...buildPieSliceColor(color),
        borderRadius: 10,
        borderColor: rim,
        borderWidth: 2,
      },
    };
  });
}

function buildLegend(themeMode: AnalyticsChartThemeMode, show: boolean): Record<string, unknown> | undefined {
  if (!show) return undefined;
  const tokens = ANALYTICS_CHART_TOKENS[themeMode];
  return {
    bottom: 0,
    icon: 'circle',
    itemWidth: 8,
    itemHeight: 8,
    itemGap: 16,
    textStyle: {
      color: tokens.textMuted,
      fontSize: 11,
    },
  };
}

export function buildChartOption(
  result: AnalyticsExecuteResult,
  config: WidgetChartConfig,
  themeMode: AnalyticsChartThemeMode = 'light',
): Record<string, unknown> | null {
  const rows = result.rows || [];
  if (rows.length === 0) return null;

  const palette = [...ANALYTICS_CHART_PALETTE[themeMode]];
  const mapping = config.columnMapping || {};
  const dimensionKey = resolveDimensionKey(result, mapping);
  const metricKey = resolveMetricKey(result, mapping);

  if (!metricKey) return null;

  const requestedType = String(config.chartType || 'bar').toLowerCase();
  const chartType = CHART_TYPE_ALIASES[requestedType] || requestedType;
  if (requestedType === 'stacked_bar' || requestedType === 'stacked_area') config = { ...config, stacked: true };
  if (requestedType === 'horizontal_bar') config = { ...config, orientation: 'horizontal' };
  const base = buildChartAnimationBase();
  const tooltipItem = buildPremiumTooltip(themeMode, 'item');

  if (chartType === 'treemap' || chartType === 'sunburst') {
    return {
      ...base,
      color: palette,
      tooltip: tooltipItem,
      series: [
        {
          type: chartType,
          roam: false,
          radius: chartType === 'sunburst' ? ['15%', '90%'] : undefined,
          breadcrumb: chartType === 'treemap' ? { show: false } : undefined,
          itemStyle: { borderRadius: 6, borderColor: themeMode === 'dark' ? '#111827' : '#ffffff', borderWidth: 2 },
          data: rows.map((row, index) => ({
            name: rowLabel(row, dimensionKey),
            value: toNumber(row[metricKey]),
            itemStyle: { color: seriesColorAt(palette, index) },
          })),
        },
      ],
    };
  }

  if (chartType === 'sankey') {
    const targetKey = resolveFieldKey(result, mapping.series?.[0]?.field);
    const links = rows
      .map((row) => ({ source: rowLabel(row, dimensionKey), target: rowLabel(row, targetKey), value: toNumber(row[metricKey]) }))
      .filter((link) => link.source && link.target && link.source !== link.target);
    const nodes = [...new Set(links.flatMap((link) => [link.source, link.target]))].map((name) => ({ name }));
    return {
      ...base,
      color: palette,
      tooltip: tooltipItem,
      series: [{ type: 'sankey', emphasis: { focus: 'adjacency' }, lineStyle: { color: 'gradient', curveness: 0.5 }, data: nodes, links }],
    };
  }

  if (chartType === 'boxplot') {
    const sorted = rows.map((row) => toNumber(row[metricKey])).sort((a, b) => a - b);
    const quantile = (q: number) => {
      const pos = (sorted.length - 1) * q;
      const low = sorted[Math.floor(pos)] ?? 0;
      return low + ((sorted[Math.ceil(pos)] ?? low) - low) * (pos - Math.floor(pos));
    };
    return {
      ...base,
      grid: buildPremiumGrid(),
      tooltip: tooltipItem,
      xAxis: buildCategoryAxis(themeMode, [metricKey]),
      yAxis: buildValueAxis(themeMode),
      series: [{ type: 'boxplot', itemStyle: { color: palette[0] }, data: [[sorted[0], quantile(0.25), quantile(0.5), quantile(0.75), sorted[sorted.length - 1]]] }],
    };
  }

  if (chartType === 'histogram') {
    const nums = rows.map((row) => toNumber(row[metricKey]));
    const min = Math.min(...nums);
    const max = Math.max(...nums);
    const binCount = Math.min(Math.max(Math.ceil(Math.sqrt(nums.length)), 1), 20);
    const width = (max - min) / binCount || 1;
    const bins = new Array<number>(binCount).fill(0);
    for (const n of nums) {
      const i = Math.min(Math.floor((n - min) / width), binCount - 1);
      bins[i] = (bins[i] ?? 0) + 1;
    }
    return {
      ...base,
      grid: buildPremiumGrid(),
      tooltip: buildPremiumTooltip(themeMode, 'axis'),
      xAxis: buildCategoryAxis(themeMode, bins.map((_, i) => `${Math.round(min + i * width)}–${Math.round(min + (i + 1) * width)}`)),
      yAxis: buildValueAxis(themeMode),
      series: [{ type: 'bar', barCategoryGap: '2%', itemStyle: { color: palette[0], borderRadius: [4, 4, 0, 0] }, data: bins }],
    };
  }

  if (chartType === 'waterfall') {
    const deltas = rows.map((row) => toNumber(row[metricKey]));
    const bases: number[] = [];
    let running = 0;
    for (const delta of deltas) {
      bases.push(delta >= 0 ? running : running + delta);
      running += delta;
    }
    return {
      ...base,
      grid: buildPremiumGrid(),
      tooltip: buildPremiumTooltip(themeMode, 'axis'),
      xAxis: buildCategoryAxis(themeMode, rows.map((row) => rowLabel(row, dimensionKey))),
      yAxis: buildValueAxis(themeMode),
      series: [
        { type: 'bar', stack: 'wf', silent: true, itemStyle: { color: 'transparent' }, data: bases },
        {
          type: 'bar',
          stack: 'wf',
          data: deltas.map((delta) => ({
            value: Math.abs(delta),
            itemStyle: { color: delta >= 0 ? palette[0] : palette[3] || palette[1], borderRadius: 4 },
          })),
        },
      ],
    };
  }

  if (chartType === 'bubble') {
    const numericKeys = columnKeys(result).filter((key) => isNumericColumn(result, key));
    const [xKey, yKey, sizeKey] = [numericKeys[0] || metricKey, numericKeys[1] || metricKey, numericKeys[2] || metricKey];
    const maxSize = Math.max(...rows.map((row) => toNumber(row[sizeKey])), 1);
    return {
      ...base,
      grid: buildPremiumGrid(),
      tooltip: tooltipItem,
      xAxis: buildValueAxis(themeMode),
      yAxis: buildValueAxis(themeMode),
      series: [
        {
          type: 'scatter',
          data: rows.map((row, index) => ({
            name: rowLabel(row, dimensionKey),
            value: [toNumber(row[xKey]), toNumber(row[yKey]), toNumber(row[sizeKey])],
            symbolSize: 8 + (toNumber(row[sizeKey]) / maxSize) * 40,
            itemStyle: { color: seriesColorAt(palette, index), opacity: 0.8 },
          })),
        },
      ],
    };
  }

  if (chartType === 'pie' || chartType === 'donut') {
    const isCenterDonut = chartType === 'donut' && config.variant === 'donut-center';
    const pieData = buildDistinctPieData(rows, dimensionKey, metricKey, palette, themeMode);
    const total = pieData.reduce((acc, item) => acc + toNumber(item.value), 0);
    const tokens = ANALYTICS_CHART_TOKENS[themeMode];
    return {
      ...base,
      color: palette,
      tooltip: buildPremiumTooltip(themeMode, 'item'),
      legend: buildLegend(themeMode, config.showLegend !== false),
      ...(isCenterDonut
        ? {
            title: {
              text: `${config.display?.prefix || ''}${total.toLocaleString()}${config.display?.suffix || ''}`,
              subtext: config.display?.subtitle || 'Total',
              left: 'center',
              top: '42%',
              itemGap: 4,
              textStyle: {
                fontSize: 20,
                fontWeight: 700,
                color: tokens.text,
              },
              subtextStyle: {
                fontSize: 11,
                color: tokens.textMuted,
              },
            },
          }
        : {}),
      series: [
        {
          ...buildPieSeriesOptions(chartType, themeMode),
          colorBy: 'data',
          data: pieData,
        },
      ],
    };
  }

  if (chartType === 'funnel') {
    return {
      ...base,
      color: palette,
      tooltip: buildPremiumTooltip(themeMode, 'item'),
      series: [
        {
          type: 'funnel',
          sort: 'descending',
          gap: 4,
          label: {
            color: ANALYTICS_CHART_TOKENS[themeMode].textMuted,
            fontSize: 11,
          },
          itemStyle: {
            borderRadius: 8,
            borderColor: themeMode === 'dark' ? '#111827' : '#ffffff',
            borderWidth: 2,
          },
          emphasis: {
            itemStyle: {
              shadowBlur: 14,
              shadowColor: 'rgba(96, 73, 231, 0.25)',
            },
          },
          data: rows.map((row, index) => ({
            name: rowLabel(row, dimensionKey),
            value: toNumber(row[metricKey]),
            itemStyle: {
              ...buildFunnelSliceColor(seriesColorAt(palette, index)),
              borderRadius: 8,
              borderColor: themeMode === 'dark' ? '#111827' : '#ffffff',
              borderWidth: 2,
            },
          })),
        },
      ],
    };
  }

  const categories = rows.map((row) => rowLabel(row, dimensionKey));
  const values = rows.map((row) => toNumber(row[metricKey]));
  const horizontal = config.orientation === 'horizontal';
  const primary = seriesColorAt(palette, 0);

  if (
    config.variant === 'sparkline-bar' ||
    config.variant === 'sparkline-area' ||
    config.variant === 'sparkline-line'
  ) {
    const isBar = config.variant === 'sparkline-bar';
    const isArea = config.variant === 'sparkline-area';
    const formatCategory = (raw: string) =>
      /^\d{4}-\d{2}-\d{2}/.test(raw) ? formatUserDate(raw) : raw;
    return {
      ...base,
      animationDuration: 350,
      grid: { left: 2, right: 2, top: 6, bottom: 2, containLabel: false },
      tooltip: {
        ...buildPremiumTooltip(themeMode, 'axis'),
        appendToBody: true,
        formatter: (params: unknown) => {
          const item = (Array.isArray(params) ? params[0] : params) as { axisValueLabel?: string; value?: unknown } | undefined;
          if (!item) return '';
          const label = formatCategory(String(item.axisValueLabel ?? ''));
          const val = formatMeasureValue(toNumber(item.value), config.display);
          return `<div style="font-size:11px;opacity:.75">${label}</div><div style="font-weight:600;margin-top:2px">${val}</div>`;
        },
      },
      xAxis: { type: 'category', data: categories, show: false, boundaryGap: isBar },
      yAxis: { type: 'value', show: false },
      series: [
        isBar
          ? {
              type: 'bar',
              data: values,
              barMaxWidth: 10,
              showBackground: true,
              backgroundStyle: {
                color: themeMode === 'dark' ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.06)',
                borderRadius: 4,
              },
              itemStyle: { color: primary, borderRadius: [4, 4, 4, 4] },
            }
          : {
              type: 'line',
              name: metricKey,
              smooth: true,
              symbol: 'none',
              lineStyle: { width: 2, color: primary },
              itemStyle: { color: primary },
              areaStyle: isArea ? { opacity: 0.18, color: primary } : undefined,
              data: values,
            },
      ],
    };
  }

  if (config.variant === 'proportion-bar') {
    const total = values.reduce((acc, v) => acc + Math.max(0, v), 0) || 1;
    return {
      ...base,
      grid: { left: 0, right: 0, top: 6, bottom: 6, containLabel: false },
      tooltip: {
        ...buildPremiumTooltip(themeMode, 'item'),
        formatter: '{a}: {c}%',
      },
      xAxis: { type: 'value', max: 100, show: false },
      yAxis: { type: 'category', data: [''], show: false },
      series: categories.map((cat, idx) => {
        const pct = Math.round((Math.max(0, values[idx] || 0) / total) * 1000) / 10;
        const isFirst = idx === 0;
        const isLast = idx === categories.length - 1;
        return {
          name: cat,
          type: 'bar',
          stack: 'proportion',
          barWidth: 28,
          data: [pct],
          itemStyle: {
            color: seriesColorAt(palette, idx),
            borderRadius: [
              isFirst ? 8 : 0,
              isLast ? 8 : 0,
              isLast ? 8 : 0,
              isFirst ? 8 : 0,
            ],
          },
          label: {
            show: pct >= 10,
            position: 'inside',
            formatter: `${pct}%`,
            color: '#ffffff',
            fontSize: 11,
            fontWeight: 600,
          },
        };
      }),
    };
  }

  if (chartType === 'radar') {
    const maxVal = Math.max(...values, 1) * 1.15;
    const rawSeries = Array.isArray(mapping.series) ? mapping.series : [];
    const seriesFields = rawSeries.map((s) => s.field).filter((f) => f && f !== dimensionKey);
    const radarSeriesData = seriesFields.length > 0
      ? seriesFields.map((field, idx) => ({
          name: rawSeries[idx]?.label || field,
          value: rows.map((row) => toNumber(row[field])),
          areaStyle: { opacity: 0.25 },
          itemStyle: { color: seriesColorAt(palette, idx) },
        }))
      : [
          {
            name: metricKey,
            value: values,
            areaStyle: { opacity: 0.25 },
            itemStyle: { color: primary },
          },
        ];
    return {
      ...base,
      color: palette,
      tooltip: buildPremiumTooltip(themeMode, 'item'),
      legend: buildLegend(themeMode, config.showLegend !== false && radarSeriesData.length > 1),
      radar: {
        indicator: categories.map((name) => ({ name, max: maxVal })),
        radius: '64%',
        splitNumber: 4,
        axisName: { color: ANALYTICS_CHART_TOKENS[themeMode].textMuted, fontSize: 11 },
      },
      series: [{ type: 'radar', data: radarSeriesData }],
    };
  }

  if (chartType === 'gauge') {
    const value = toNumber(rows[0]?.[metricKey]);
    const gaugeStyle =
      config.display?.gaugeStyle ||
      (config.variant === 'gauge-semicircle'
        ? 'semicircle'
        : config.variant === 'gauge-segmented'
          ? 'segmented'
          : 'default');
    const max = config.display?.targetValue || Math.max(value * 1.25, 100);
    const pct = Math.round((value / max) * 100);
    const suffix = config.display?.suffix || (config.display?.targetValue ? '%' : '');
    const displayVal = config.display?.targetValue ? pct : value;
    const isSemi = gaugeStyle === 'semicircle';
    const isSegmented = gaugeStyle === 'segmented';
    return {
      ...base,
      series: [
        {
          type: 'gauge',
          startAngle: isSemi ? 180 : 210,
          endAngle: isSemi ? 0 : -30,
          center: isSemi ? ['50%', '72%'] : ['50%', '55%'],
          radius: isSemi ? '95%' : '82%',
          min: 0,
          max: config.display?.targetValue ? 100 : max,
          splitNumber: isSegmented ? 20 : 5,
          progress: {
            show: true,
            width: isSegmented ? 14 : 12,
            roundCap: !isSegmented,
            itemStyle: { color: primary },
          },
          axisLine: {
            roundCap: !isSegmented,
            lineStyle: {
              width: isSegmented ? 14 : 12,
              color: [[1, themeMode === 'dark' ? '#1f2937' : '#e5e7eb']],
            },
          },
          axisTick: { show: false },
          splitLine: isSegmented
            ? {
                show: true,
                length: 14,
                distance: -14,
                lineStyle: { color: themeMode === 'dark' ? '#111827' : '#ffffff', width: 3 },
              }
            : { show: false },
          axisLabel: { show: false },
          pointer: { show: gaugeStyle === 'default', width: 4 },
          detail: {
            valueAnimation: true,
            offsetCenter: isSemi ? [0, '-10%'] : [0, '10%'],
            formatter: `${config.display?.prefix || ''}{value}${suffix}`,
            color: ANALYTICS_CHART_TOKENS[themeMode].text,
            fontSize: 22,
            fontWeight: 700,
          },
          data: [{ value: displayVal }],
        },
      ],
    };
  }

  if (chartType === 'scatter') {
    const xKey = resolveFieldKey(result, mapping.dimension) || metricKey;
    const yKey = resolveMetricKey(result, mapping) || metricKey;
    return {
      ...base,
      grid: buildPremiumGrid(),
      tooltip: buildPremiumTooltip(themeMode, 'item'),
      xAxis: buildValueAxis(themeMode),
      yAxis: buildValueAxis(themeMode),
      series: [
        {
          type: 'scatter',
          symbolSize: 10,
          data: rows.map((row, index) => ({
            value: [toNumber(row[xKey]), toNumber(row[yKey])],
            itemStyle: { color: seriesColorAt(palette, index) },
          })),
        },
      ],
    };
  }

  if (chartType === 'heatmap') {
    const xCategories = [...new Set(rows.map((row) => rowLabel(row, dimensionKey)))];
    const yCategories = [...new Set(rows.map((row) => rowLabel(row, resolveFieldKey(result, mapping.series?.[0]?.field))))];
    const heatData: Array<[number, number, number]> = [];
    rows.forEach((row) => {
      const xIndex = xCategories.indexOf(rowLabel(row, dimensionKey));
      const yIndex = yCategories.indexOf(
        rowLabel(row, resolveFieldKey(result, mapping.series?.[0]?.field)),
      );
      if (xIndex >= 0 && yIndex >= 0) {
        heatData.push([xIndex, yIndex, toNumber(row[metricKey])]);
      }
    });
    const maxVal = Math.max(...heatData.map((entry) => entry[2]), 1);
    return {
      ...base,
      tooltip: buildPremiumTooltip(themeMode, 'item'),
      grid: buildPremiumGrid(),
      xAxis: { type: 'category', data: xCategories, splitArea: { show: true } },
      yAxis: { type: 'category', data: yCategories, splitArea: { show: true } },
      visualMap: {
        min: 0,
        max: maxVal,
        calculable: true,
        orient: 'horizontal',
        left: 'center',
        bottom: 0,
      },
      series: [{ type: 'heatmap', data: heatData, label: { show: false } }],
    };
  }

  if (chartType === 'combo') {
    const seriesField = mapping.series?.[0]?.field;
    const lineKey = seriesField && columnKeys(result).includes(seriesField) ? seriesField : metricKey;
    return {
      ...base,
      color: palette,
      grid: buildPremiumGrid(),
      tooltip: buildPremiumTooltip(themeMode, 'axis'),
      legend: buildLegend(themeMode, config.showLegend !== false),
      xAxis: buildCategoryAxis(themeMode, categories),
      yAxis: buildValueAxis(themeMode),
      series: [
        {
          type: 'bar',
          name: metricKey,
          colorBy: 'data',
          data: values.map((value, index) => ({
            value,
            itemStyle: buildIndexedBarItemStyle(palette, index, false),
          })),
          barWidth: '42%',
        },
        {
          ...buildLineSeriesOptions(seriesColorAt(palette, 1), themeMode, { smooth: config.smooth }),
          name: lineKey,
          data: rows.map((row) => toNumber(row[lineKey])),
        },
      ],
    };
  }

  if (chartType === 'line' || chartType === 'area') {
    const seriesData = horizontal ? values.slice().reverse() : values;
    return {
      ...base,
      color: palette,
      grid: buildPremiumGrid(),
      tooltip: buildPremiumTooltip(themeMode, 'axis'),
      xAxis: horizontal ? buildValueAxis(themeMode) : buildCategoryAxis(themeMode, categories),
      yAxis: horizontal ? buildCategoryAxis(themeMode, categories, true) : buildValueAxis(themeMode),
      series: [
        {
          ...buildLineSeriesOptions(primary, themeMode, {
            smooth: config.smooth,
            area: chartType === 'area',
          }),
          step: requestedType === 'step' ? 'middle' : undefined,
          stack: config.stacked ? 'total' : undefined,
          data: seriesData,
        },
      ],
    };
  }

  const barData = horizontal ? values.slice().reverse() : values;

  return {
    ...base,
    color: palette,
    grid: buildPremiumGrid(),
    tooltip: buildPremiumTooltip(themeMode, 'axis'),
    xAxis: horizontal ? buildValueAxis(themeMode) : buildCategoryAxis(themeMode, categories),
    yAxis: horizontal ? buildCategoryAxis(themeMode, categories, true) : buildValueAxis(themeMode),
    series: [
      {
        type: 'bar',
        stack: config.stacked ? 'total' : undefined,
        colorBy: 'data',
        data: barData.map((value, index) => ({
          value,
          itemStyle: buildIndexedBarItemStyle(palette, index, horizontal),
        })),
        barWidth: '54%',
        barMaxWidth: 44,
        emphasis: {
          itemStyle: {
            opacity: 0.94,
            shadowBlur: 14,
          },
        },
        label: config.showDataLabels
          ? {
              show: true,
              position: horizontal ? 'right' : 'top',
              color: ANALYTICS_CHART_TOKENS[themeMode].textMuted,
              fontSize: 11,
              fontWeight: 500,
            }
          : undefined,
      },
    ],
  };
}

export function extractKpiValue(
  result: AnalyticsExecuteResult,
  valueField?: string | null,
): number | null {
  const row = result.rows?.[0];
  if (!row) return null;
  const key = resolveFieldKey(result, valueField) || resolveMetricKey(result, { metric: valueField || undefined });
  if (!key) return null;
  return toNumber(row[key]);
}

export function resolveKpiThresholdColor(
  value: number,
  thresholds?: Array<{ min: number | null; max: number | null; color: string }> | null,
): string | null {
  if (!thresholds?.length) return null;
  for (const band of thresholds) {
    const min = band.min ?? Number.NEGATIVE_INFINITY;
    const max = band.max ?? Number.POSITIVE_INFINITY;
    if (value >= min && value <= max) return band.color;
  }
  return null;
}
