<template>
  <div class="flex h-full min-h-0 w-full flex-col">
    <div v-if="loading" class="h-full min-h-[12rem] w-full animate-pulse rounded-xl bg-gray-100 dark:bg-gray-800" />
    <p v-else-if="errorMessage" class="m-auto text-sm text-red-600 dark:text-red-400">{{ errorMessage }}</p>

    <!-- Metric switcher tabs when multiple measures & metricSwitcher enabled -->
    <div v-else class="flex h-full min-h-0 w-full flex-col">
      <div
        v-if="showMetricSwitcher"
        class="mb-3 flex flex-wrap items-center gap-1.5"
      >
        <button
          v-for="m in measureOptions"
          :key="m.key"
          type="button"
          class="rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors"
          :class="
            activeMeasure === m.key
              ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:border-indigo-400 dark:bg-indigo-500/15 dark:text-indigo-300'
              : 'border-gray-200 bg-white text-gray-600 hover:bg-gray-50 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-300'
          "
          @click="selectedMeasure = m.key"
        >
          {{ m.label }}
        </button>
      </div>

      <!-- KPI: modern stat widget if variant set, else classic AnalyticsKpiCard -->
      <AnalyticsStatWidget
        v-if="view.type === 'kpi' && isModernKpiVariant"
        :result="kpiResult"
        :sparkline-result="sparklineResult"
        :value-field="activeMeasure"
        :dimension-field="view.config.dimensions?.[0] || (kpiResult?.meta?.trend ? TREND_PERIOD_KEY : null)"
        :label="view.name"
        :variant="view.config.variant"
        :display="view.config.display || null"
        :theme-mode="themeMode"
        :embedded="embedded"
      />
      <AnalyticsKpiCard
        v-else-if="view.type === 'kpi'"
        :result="kpiResult"
        :value-field="activeMeasure"
        :label="view.name"
        :prefix="view.config.display?.prefix || null"
        :suffix="view.config.display?.suffix || null"
        :thresholds="view.config.thresholds || null"
      />

      <!-- Composite summary tile (Phase 3): KPI + Chart + List in one card -->
      <div
        v-else-if="view.type === 'summary' && view.config.variant === 'composite'"
        class="grid h-full min-h-0 grid-cols-1 gap-4 lg:grid-cols-12"
      >
        <div class="flex flex-col gap-4 lg:col-span-5">
          <AnalyticsStatWidget
            :result="kpiResult"
            :value-field="activeMeasure"
            :label="view.name"
            variant="delta"
            :display="view.config.display || null"
            :theme-mode="themeMode"
          />
          <AnalyticsStatListCard
            :result="shapedResult"
            :dimension-field="dimensionField"
            :value-field="activeMeasure"
            :label="t('reports.breakdown')"
            variant="stat-list"
            :display="view.config.display || null"
            :colors="view.config.colors || []"
            :interactive="interactive"
            :empty-message="t('analytics.chartEmpty')"
            @row-click="onSegmentClick"
          />
        </div>
        <div class="min-h-[14rem] lg:col-span-7">
          <AnalyticsChartView
            :result="shapedResult"
            :config="chartConfig"
            :theme-mode="themeMode"
            :interactive="interactive"
            fill-height
            @segment-click="onSegmentClick"
          />
        </div>
      </div>

      <!-- Summary list widgets (stat-list, progress-list, ring-list, ranked-list, comparison-split) -->
      <AnalyticsStatListCard
        v-else-if="view.type === 'summary' && isListVariant"
        :result="shapedResult"
        :dimension-field="dimensionField"
        :value-field="activeMeasure"
        :secondary-field="view.config.measures?.[1] || null"
        :label="view.name"
        :variant="view.config.variant"
        :display="view.config.display || null"
        :colors="view.config.colors || []"
        :interactive="interactive"
        :embedded="embedded"
        :empty-message="t('analytics.chartEmpty')"
        @row-click="onSegmentClick"
      />

      <!-- Charts -->
      <AnalyticsChartView
        v-else-if="view.type === 'chart'"
        :result="shapedResult"
        :config="chartConfig"
        :theme-mode="themeMode"
        :interactive="interactive"
        fill-height
        @segment-click="onSegmentClick"
      />

      <!-- Matrix -->
      <ReportMatrixPreviewPanel
        v-else-if="view.type === 'matrix' && shapedResult?.meta?.matrixLayout"
        :result="shapedResult"
        :expanded-rows="{}"
        :empty-message="t('analytics.chartEmpty')"
      />

      <!-- Table (with optional columnFormats) -->
      <div v-else class="min-h-0 flex-1 overflow-auto">
        <ReportPreviewPanel
          :result="shapedResult"
          :empty-message="t('analytics.chartEmpty')"
          :interactive="interactive"
          :column-formats="view.config.display?.columnFormats || null"
          @row-click="onRowClick"
        />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import AnalyticsKpiCard from '@/components/analytics/AnalyticsKpiCard.vue';
import AnalyticsStatWidget from '@/components/analytics/AnalyticsStatWidget.vue';
import AnalyticsStatListCard from '@/components/analytics/AnalyticsStatListCard.vue';
import AnalyticsChartView from '@/components/analytics/AnalyticsChartView.vue';
import ReportMatrixPreviewPanel from '@/components/analytics/ReportMatrixPreviewPanel.vue';
import ReportPreviewPanel from '@/components/analytics/ReportPreviewPanel.vue';
import type { AnalyticsExecuteResult, AnalyticsReportView } from '@/types/analytics.types';
import type { WidgetChartConfig } from '@/platform/analytics/echarts/buildChartOption';
import type { AnalyticsChartThemeMode } from '@/platform/analytics/echarts/analyticsChartTheme';
import { COUNT_MEASURE } from '@/utils/reportViewMeasures';

const LIST_VARIANTS = new Set([
  'stat-list',
  'progress-list',
  'ring-list',
  'ranked-list',
  'comparison-split',
  'bar-list',
  'step-conversion',
]);

const TREND_PERIOD_KEY = '__period';

const MODERN_KPI_VARIANTS = new Set([
  'delta',
  'sparkline-bar',
  'sparkline-area',
  'sparkline-line',
  'callout',
  'kpi-progress',
]);

const props = withDefaults(
  defineProps<{
    view: AnalyticsReportView;
    result: AnalyticsExecuteResult | null;
    loading?: boolean;
    errorMessage?: string | null;
    interactive?: boolean;
    embedded?: boolean;
    themeMode?: AnalyticsChartThemeMode;
  }>(),
  { loading: false, errorMessage: null, interactive: false, embedded: false, themeMode: 'light' },
);

const emit = defineEmits<{
  (e: 'drill', payload: { field: string; value: unknown; label: string }): void;
}>();

const { t } = useI18n();

const selectedMeasure = ref<string>('');

watch(
  () => props.view._id,
  () => {
    selectedMeasure.value = '';
  },
);

const measureOptions = computed(() => {
  const list = props.view.config.measures?.length ? props.view.config.measures : [COUNT_MEASURE];
  return list.map((key) => ({
    key,
    label:
      key === COUNT_MEASURE
        ? t('reports.countOfRecords')
        : props.result?.columns.find((c) => c.key === key)?.label || key,
  }));
});

const showMetricSwitcher = computed(
  () =>
    Boolean(props.view.config.display?.metricSwitcher) &&
    measureOptions.value.length > 1 &&
    (props.view.type === 'chart' || props.view.type === 'kpi'),
);

const activeMeasure = computed(() => {
  if (selectedMeasure.value && measureOptions.value.some((m) => m.key === selectedMeasure.value)) {
    return selectedMeasure.value;
  }
  return measureOptions.value[0]?.key || COUNT_MEASURE;
});

const isModernKpiVariant = computed(() =>
  Boolean(props.view.config.variant && MODERN_KPI_VARIANTS.has(props.view.config.variant)),
);

const isListVariant = computed(() =>
  Boolean(props.view.config.variant && LIST_VARIANTS.has(props.view.config.variant)),
);

function toNumber(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

function aggregateByDimension(
  result: AnalyticsExecuteResult,
  dimension: string,
  measures: string[],
): AnalyticsExecuteResult {
  const activeMeasures = measures.length ? measures : [COUNT_MEASURE];
  const buckets = new Map<string, Record<string, unknown>>();

  for (const row of result.rows) {
    const raw = row[dimension];
    const key = String(raw ?? '—');
    let entry = buckets.get(key);
    if (!entry) {
      entry = { [dimension]: raw ?? '—' };
      for (const m of activeMeasures) entry[m] = 0;
      buckets.set(key, entry);
    }
    for (const m of activeMeasures) {
      entry[m] = toNumber(entry[m]) + (m === COUNT_MEASURE ? 1 : toNumber(row[m]));
    }
  }

  const dimCol = result.columns.find((c) => c.key === dimension) || { key: dimension, label: dimension };
  const measureCols = activeMeasures.map((m) => ({
    key: m,
    label: m === COUNT_MEASURE ? t('reports.countOfRecords') : result.columns.find((c) => c.key === m)?.label || m,
    type: 'number',
  }));

  return {
    ...result,
    columns: [dimCol, ...measureCols],
    rows: [...buckets.values()],
  };
}

const kpiResult = computed<AnalyticsExecuteResult | null>(() => {
  if (!props.result) return null;
  const measure = activeMeasure.value;
  const isCount = measure === COUNT_MEASURE;
  const label = isCount
    ? t('reports.countOfRecords')
    : props.result.columns.find((c) => c.key === measure)?.label || measure;
  const value = isCount
    ? props.result.meta?.totalRows ?? props.result.rows.length
    : props.result.rows.reduce((sum, row) => sum + toNumber(row[measure]), 0);
  return {
    ...props.result,
    columns: [{ key: measure, label, type: 'number' }],
    rows: [{ [measure]: value }],
  };
});

const sparklineResult = computed<AnalyticsExecuteResult | null>(() => {
  if (!props.result || props.view.type !== 'kpi') return null;
  const dim = props.view.config.dimensions?.[0];
  if (dim) return aggregateByDimension(props.result, dim, [activeMeasure.value]);
  const trend = props.result.meta?.trend;
  if (!trend) return null;
  return {
    ...props.result,
    columns: [
      { key: TREND_PERIOD_KEY, label: '', type: 'string' },
      { key: activeMeasure.value, label: '', type: 'number' },
    ],
    rows: trend.map((point) => ({ [TREND_PERIOD_KEY]: point.period, [activeMeasure.value]: point.value })),
  };
});

const shapedResult = computed<AnalyticsExecuteResult | null>(() => {
  if (!props.result) return null;
  const { type, config } = props.view;
  let result = props.result;

  if (type === 'chart' || (type === 'summary' && (isListVariant.value || config.variant === 'composite'))) {
    const dim = config.dimensions?.[0];
    if (dim) {
      const measuresToAggregate =
        showMetricSwitcher.value || !config.measures?.length
          ? [activeMeasure.value]
          : config.measures;
      result = aggregateByDimension(props.result, dim, measuresToAggregate);
    }
  }

  const { sort, limit } = config;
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

const chartConfig = computed<WidgetChartConfig>(() => {
  const measures = props.view.config.measures || [];
  const multiSeries =
    !showMetricSwitcher.value && measures.length > 1
      ? measures.map((field) => ({
          field,
          label: props.result?.columns.find((c) => c.key === field)?.label || field,
        }))
      : props.view.config.series
        ? [{ field: props.view.config.series }]
        : undefined;

  return {
    chartType: props.view.config.chartType || 'bar',
    variant: props.view.config.variant || null,
    display: props.view.config.display || null,
    columnMapping: {
      dimension: props.view.config.dimensions?.[0],
      metric: activeMeasure.value,
      series: multiSeries,
    },
    showLegend: true,
  };
});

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
