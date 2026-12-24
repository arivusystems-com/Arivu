<template>
  <div class="flex h-full min-h-0 w-full flex-col">
    <div v-if="loading" class="h-full min-h-[12rem] w-full animate-pulse rounded-xl bg-gray-100 dark:bg-gray-800" />
    <p v-else-if="errorMessage" class="m-auto text-sm text-red-600 dark:text-red-400">{{ errorMessage }}</p>
    <AnalyticsKpiCard
      v-else-if="view.type === 'kpi'"
      :result="shapedResult"
      :value-field="view.config.measures?.[0] || COUNT_MEASURE"
      :label="view.name"
      :thresholds="view.config.thresholds || null"
    />
    <AnalyticsChartView
      v-else-if="view.type === 'chart'"
      :result="shapedResult"
      :config="chartConfig"
      :theme-mode="themeMode"
      :interactive="interactive"
      fill-height
      @segment-click="onSegmentClick"
    />
    <ReportMatrixPreviewPanel
      v-else-if="view.type === 'matrix' && shapedResult?.meta?.matrixLayout"
      :result="shapedResult"
      :expanded-rows="{}"
      :empty-message="t('analytics.chartEmpty')"
    />
    <div v-else class="min-h-0 flex-1 overflow-auto">
      <ReportPreviewPanel
        :result="shapedResult"
        :empty-message="t('analytics.chartEmpty')"
        :interactive="interactive"
        @row-click="onRowClick"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import AnalyticsKpiCard from '@/components/analytics/AnalyticsKpiCard.vue';
import AnalyticsChartView from '@/components/analytics/AnalyticsChartView.vue';
import ReportMatrixPreviewPanel from '@/components/analytics/ReportMatrixPreviewPanel.vue';
import ReportPreviewPanel from '@/components/analytics/ReportPreviewPanel.vue';
import type { AnalyticsExecuteResult, AnalyticsReportView } from '@/types/analytics.types';
import type { WidgetChartConfig } from '@/platform/analytics/echarts/buildChartOption';
import type { AnalyticsChartThemeMode } from '@/platform/analytics/echarts/analyticsChartTheme';
import { COUNT_MEASURE } from '@/utils/reportViewMeasures';

const props = withDefaults(
  defineProps<{
    view: AnalyticsReportView;
    result: AnalyticsExecuteResult | null;
    loading?: boolean;
    errorMessage?: string | null;
    interactive?: boolean;
    themeMode?: AnalyticsChartThemeMode;
  }>(),
  { loading: false, errorMessage: null, interactive: false, themeMode: 'light' },
);

const emit = defineEmits<{
  (e: 'drill', payload: { field: string; value: unknown; label: string }): void;
}>();

const { t } = useI18n();

function toNumber(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

function aggregateResult(result: AnalyticsExecuteResult): AnalyticsExecuteResult {
  const { type, config } = props.view;
  if (type !== 'chart' && type !== 'kpi') return result;
  const measure = config.measures?.[0] || COUNT_MEASURE;
  const isCount = measure === COUNT_MEASURE;
  const measureLabel = isCount
    ? t('reports.countOfRecords')
    : result.columns.find((c) => c.key === measure)?.label || measure;
  const measureColumn = { key: measure, label: measureLabel, type: 'number' };

  if (type === 'kpi') {
    const value = isCount
      ? result.meta?.totalRows ?? result.rows.length
      : result.rows.reduce((sum, row) => sum + toNumber(row[measure]), 0);
    return { ...result, columns: [measureColumn], rows: [{ [measure]: value }] };
  }

  const dimension = config.dimensions?.[0];
  if (!dimension) return result;
  const totals = new Map<string, { raw: unknown; value: number }>();
  for (const row of result.rows) {
    const raw = row[dimension];
    const key = String(raw ?? '—');
    const entry = totals.get(key) || { raw: raw ?? '—', value: 0 };
    entry.value += isCount ? 1 : toNumber(row[measure]);
    totals.set(key, entry);
  }
  const dimensionColumn = result.columns.find((c) => c.key === dimension) || { key: dimension, label: dimension };
  return {
    ...result,
    columns: [dimensionColumn, measureColumn],
    rows: [...totals.values()].map(({ raw, value }) => ({ [dimension]: raw, [measure]: value })),
  };
}

const shapedResult = computed<AnalyticsExecuteResult | null>(() => {
  if (!props.result) return null;
  const result = aggregateResult(props.result);
  const { sort, limit } = props.view.config;
  if (!sort && !limit) return result;
  let rows = result.rows;
  if (sort?.field) {
    const dir = sort.dir === 'desc' ? -1 : 1;
    rows = [...rows].sort((a, b) => {
      const av = a[sort.field];
      const bv = b[sort.field];
      if (av === bv) return 0;
      if (av === null || av === undefined) return 1;
      if (bv === null || bv === undefined) return -1;
      return (av > bv ? 1 : -1) * dir;
    });
  }
  if (limit) rows = rows.slice(0, limit);
  return { ...result, rows };
});

const dimensionField = computed(
  () => props.view.config.dimensions?.[0] || props.result?.columns?.find((c) => c.type !== 'number')?.key || '',
);

const chartConfig = computed<WidgetChartConfig>(() => ({
  chartType: props.view.config.chartType || 'bar',
  columnMapping: {
    dimension: props.view.config.dimensions?.[0],
    metric: props.view.config.measures?.[0] || COUNT_MEASURE,
    series: props.view.config.series ? [{ field: props.view.config.series }] : undefined,
  },
  showLegend: true,
}));

function onSegmentClick({ label }: { label: string; value: unknown }) {
  const field = dimensionField.value;
  if (!field) return;
  const row = shapedResult.value?.rows.find((r) => String(r[field] ?? '—') === label);
  emit('drill', { field, value: row ? row[field] : label, label });
}

function onRowClick(row: Record<string, unknown>) {
  const field = dimensionField.value;
  if (!field || props.view.type === 'table') return;
  emit('drill', { field, value: row[field], label: String(row[field] ?? '—') });
}
</script>
