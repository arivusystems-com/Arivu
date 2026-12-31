<template>
  <div v-if="embedded" class="flex h-full min-h-0 w-full flex-col gap-2">
    <p v-if="subtitle" class="truncate text-xs text-neutral-500 dark:text-neutral-400">{{ subtitle }}</p>
    <div v-if="showEmbeddedTrend" class="min-h-[2.5rem] w-full flex-1">
      <AnalyticsChartView :result="sparklineResult" :config="sparklineConfig" :theme-mode="themeMode" fill-height />
    </div>
    <div
      v-else-if="trendPending"
      class="flex min-h-[2.5rem] flex-1 items-center justify-center rounded-lg border border-dashed border-neutral-200 text-[11px] text-neutral-400 dark:border-neutral-700 dark:text-neutral-500"
    >
      {{ t('reports.collectingTrendData') }}
    </div>
    <div v-if="variant === 'kpi-progress' && progressPct !== null" class="flex min-h-0 flex-1 items-end justify-center">
      <div class="relative w-full max-w-[160px]">
        <svg class="w-full" viewBox="0 0 120 66">
          <path d="M 10 60 A 50 50 0 0 1 110 60" fill="none" stroke-width="10" stroke-linecap="round" class="stroke-neutral-100 dark:stroke-neutral-800" />
          <path
            d="M 10 60 A 50 50 0 0 1 110 60"
            fill="none"
            stroke-width="10"
            stroke-linecap="round"
            pathLength="100"
            stroke-dasharray="100"
            :stroke-dashoffset="progressArcOffset"
            class="transition-[stroke-dashoffset] duration-700 ease-out"
            :class="progressRingStrokeClass"
          />
        </svg>
        <div class="absolute inset-x-0 bottom-0 flex flex-col items-center leading-none">
          <span class="text-lg font-semibold tabular-nums text-neutral-900 dark:text-white">{{ progressPct }}%</span>
          <span class="mt-1 text-[10px] uppercase tracking-wide text-neutral-400 dark:text-neutral-500">{{ t('reports.ofTarget') }}</span>
        </div>
      </div>
    </div>
    <p v-if="variant === 'callout'" class="mt-auto text-sm leading-relaxed text-neutral-700 dark:text-neutral-200">
      {{ calloutText }}
    </p>
    <div v-else class="mt-auto flex flex-wrap items-baseline justify-between gap-2">
      <p
        class="min-w-0 truncate text-[1.75rem] font-semibold leading-tight tracking-tight tabular-nums text-neutral-900 dark:text-white"
        :title="formattedValue"
      >
        {{ formattedValue }}
      </p>
      <span
        v-if="variant === 'kpi-progress' && targetValue !== null"
        class="shrink-0 text-xs tabular-nums text-neutral-400 dark:text-neutral-500"
      >
        / {{ formatMeasureValue(targetValue, display) }}
      </span>
      <span v-else-if="deltaText !== null" class="inline-flex shrink-0 items-center gap-0.5 rounded-full px-1.5 py-0.5 text-xs font-medium tabular-nums" :class="deltaBadgeClass">
        <component :is="deltaIcon" v-if="deltaIcon" class="h-3.5 w-3.5" />
        {{ deltaText }}
      </span>
    </div>
  </div>
  <div v-else class="flex h-full w-full items-center justify-center">
    <div
      :class="['relative flex w-full max-w-sm flex-col gap-4 overflow-hidden rounded-2xl border bg-white p-5 shadow-xs transition-shadow hover:shadow-sm dark:bg-neutral-900/90', accentBorderClass]"
    >
      <div class="flex items-start justify-between gap-2">
        <div class="min-w-0">
          <p class="truncate text-sm font-semibold text-neutral-900 dark:text-white">
            {{ label }}
          </p>
          <p v-if="subtitle" class="mt-0.5 truncate text-xs text-neutral-500 dark:text-neutral-400">
            {{ subtitle }}
          </p>
        </div>
        <span v-if="iconComponent" class="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl" :class="iconBadgeClass">
          <component :is="iconComponent" class="h-5 w-5" />
        </span>
      </div>

      <p v-if="variant === 'callout'" class="text-sm leading-relaxed text-neutral-700 dark:text-neutral-200">
        {{ calloutText }}
      </p>

      <div v-else class="flex flex-wrap items-center gap-x-2 gap-y-1">
        <p
          class="truncate text-3xl font-semibold tabular-nums tracking-tight text-neutral-900 dark:text-white"
          :title="formattedValue"
        >
          {{ formattedValue }}
        </p>
        <span
          v-if="deltaText !== null"
          class="inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-xs font-medium tabular-nums"
          :class="deltaBadgeClass"
        >
          <component :is="deltaIcon" v-if="deltaIcon" class="h-3.5 w-3.5" />
          {{ deltaText }}
        </span>
      </div>

      <div v-if="isSparkline && sparklineResult" class="h-24 w-full">
        <AnalyticsChartView
          :result="sparklineResult"
          :config="sparklineConfig"
          :theme-mode="themeMode"
          fill-height
        />
      </div>

      <div v-if="variant === 'kpi-progress' && progressPct !== null" class="flex flex-col gap-1.5">
        <div class="h-2 w-full overflow-hidden rounded-full bg-neutral-100 dark:bg-neutral-800">
          <div class="h-full rounded-full" :class="progressBarClass" :style="{ width: `${Math.min(100, progressPct)}%` }" />
        </div>
        <p class="flex justify-between text-xs tabular-nums text-neutral-500 dark:text-neutral-400">
          <span>{{ progressPct }}%</span>
          <span>{{ formatMeasureValue(targetValue ?? 0, display) }}</span>
        </p>
      </div>
    </div>
  </div>
</template>

<script lang="ts">
import type { Component } from 'vue';
import {
  ChartBarIcon,
  CurrencyDollarIcon,
  UsersIcon,
  ShoppingBagIcon,
  BoltIcon,
  ClockIcon,
  CheckCircleIcon,
  SparklesIcon,
  BriefcaseIcon,
  TicketIcon,
  GlobeAltIcon,
  ArrowTrendingUpIcon,
  ArrowTrendingDownIcon,
} from '@heroicons/vue/24/outline';
import type { AnalyticsWidgetAccent, AnalyticsWidgetIcon } from '@/types/analytics.types';

export const STAT_ICON_MAP: Record<AnalyticsWidgetIcon, Component> = {
  chart: ChartBarIcon,
  currency: CurrencyDollarIcon,
  users: UsersIcon,
  shopping: ShoppingBagIcon,
  bolt: BoltIcon,
  clock: ClockIcon,
  check: CheckCircleIcon,
  sparkles: SparklesIcon,
  briefcase: BriefcaseIcon,
  ticket: TicketIcon,
  globe: GlobeAltIcon,
  trending: ArrowTrendingUpIcon,
};

export const STAT_ICON_BADGE: Record<AnalyticsWidgetAccent, string> = {
  primary: 'bg-indigo-50 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300',
  success: 'bg-emerald-50 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-300',
  warning: 'bg-amber-50 text-amber-600 dark:bg-amber-500/15 dark:text-amber-300',
  danger: 'bg-rose-50 text-rose-600 dark:bg-rose-500/15 dark:text-rose-300',
  info: 'bg-sky-50 text-sky-600 dark:bg-sky-500/15 dark:text-sky-300',
  neutral: 'bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300',
};
</script>

<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { formatMeasureValue } from '@/utils/reportViewMeasures';
import AnalyticsChartView from '@/components/analytics/AnalyticsChartView.vue';
import { extractKpiValue, type WidgetChartConfig } from '@/platform/analytics/echarts/buildChartOption';
import type { AnalyticsChartThemeMode } from '@/platform/analytics/echarts/analyticsChartTheme';
import type {
  AnalyticsExecuteResult,
  AnalyticsViewVariant,
  AnalyticsWidgetDisplayConfig,
} from '@/types/analytics.types';

const { t } = useI18n();
const ICON_MAP = STAT_ICON_MAP;
const ICON_BADGE = STAT_ICON_BADGE;

const ACCENT_BORDER: Record<AnalyticsWidgetAccent, string> = {
  primary: 'border-neutral-200/80 border-b-2 border-b-indigo-500 dark:border-neutral-700 dark:border-b-indigo-400',
  success: 'border-neutral-200/80 border-b-2 border-b-emerald-500 dark:border-neutral-700 dark:border-b-emerald-400',
  warning: 'border-neutral-200/80 border-b-2 border-b-amber-500 dark:border-neutral-700 dark:border-b-amber-400',
  danger: 'border-neutral-200/80 border-b-2 border-b-rose-500 dark:border-neutral-700 dark:border-b-rose-400',
  info: 'border-neutral-200/80 border-b-2 border-b-sky-500 dark:border-neutral-700 dark:border-b-sky-400',
  neutral: 'border-neutral-200/80 dark:border-neutral-700',
};

const props = withDefaults(
  defineProps<{
    result: AnalyticsExecuteResult | null;
    sparklineResult?: AnalyticsExecuteResult | null;
    valueField?: string | null;
    dimensionField?: string | null;
    label?: string | null;
    variant?: AnalyticsViewVariant | null;
    display?: AnalyticsWidgetDisplayConfig | null;
    themeMode?: AnalyticsChartThemeMode;
    embedded?: boolean;
  }>(),
  {
    sparklineResult: null,
    valueField: null,
    dimensionField: null,
    label: '',
    variant: 'delta',
    display: null,
    themeMode: 'light',
    embedded: false,
  },
);

const accent = computed<AnalyticsWidgetAccent>(() => props.display?.accent || 'primary');
const subtitle = computed(() => props.display?.subtitle || '');
const iconComponent = computed(() => (props.display?.icon ? ICON_MAP[props.display.icon] : null));
const accentBorderClass = computed(() => ACCENT_BORDER[accent.value]);
const iconBadgeClass = computed(() => ICON_BADGE[accent.value]);

const measureValue = computed(() =>
  props.result ? extractKpiValue(props.result, props.valueField) : null,
);

const targetValue = computed<number | null>(() => {
  const target = props.result?.meta?.target ?? props.display?.targetValue;
  return typeof target === 'number' && target > 0 ? target : null;
});

/** `ratio` format shows value ÷ target (e.g. pipeline coverage 2.07x). */
const rawValue = computed<number | null>(() => {
  if (measureValue.value === null || props.display?.valueFormat !== 'ratio') return measureValue.value;
  return targetValue.value ? measureValue.value / targetValue.value : null;
});

const formattedValue = computed(() =>
  rawValue.value === null ? '—' : formatMeasureValue(rawValue.value, props.display),
);


const progressPct = computed<number | null>(() =>
  targetValue.value && measureValue.value !== null ? Math.round((measureValue.value / targetValue.value) * 100) : null,
);

const progressArcOffset = computed(() => 100 - Math.max(0, Math.min(100, progressPct.value ?? 0)));

const progressRingStrokeClass = computed(() => {
  const pct = progressPct.value ?? 0;
  return pct >= 100 ? 'stroke-emerald-500' : pct >= 70 ? 'stroke-indigo-500' : pct >= 40 ? 'stroke-amber-500' : 'stroke-rose-500';
});

const progressBarClass = computed(() => {
  const pct = progressPct.value ?? 0;
  return pct >= 100 ? 'bg-emerald-500' : pct >= 70 ? 'bg-indigo-500' : pct >= 40 ? 'bg-amber-500' : 'bg-rose-500';
});

const calloutText = computed(() =>
  (props.display?.messageTemplate || '{label}: {value}')
    .replace(/\{value\}/g, formattedValue.value)
    .replace(/\{label\}/g, props.label || '')
    .replace(/\{delta\}/g, deltaText.value ?? '—'),
);

const deltaPct = computed<number | null>(() => {
  const cmp = props.result?.meta?.comparison;
  if (!cmp || typeof cmp.deltaPct !== 'number' || !Number.isFinite(cmp.deltaPct)) return null;
  return cmp.deltaPct;
});

const deltaText = computed<string | null>(() => {
  if (deltaPct.value === null) return null;
  const sign = deltaPct.value > 0 ? '+' : '';
  return `${sign}${deltaPct.value.toFixed(1)}%`;
});

const deltaIcon = computed<Component | null>(() => {
  if (deltaPct.value === null || deltaPct.value === 0) return null;
  return deltaPct.value > 0 ? ArrowTrendingUpIcon : ArrowTrendingDownIcon;
});

const deltaBadgeClass = computed(() => {
  if (deltaPct.value === null) return '';
  if (deltaPct.value > 0) return 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300';
  if (deltaPct.value < 0) return 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300';
  return 'bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300';
});

const isSparkline = computed(
  () =>
    props.variant === 'sparkline-bar' ||
    props.variant === 'sparkline-area' ||
    props.variant === 'sparkline-line',
);

const trendPoints = computed(() => props.result?.meta?.trend ?? null);
const showEmbeddedTrend = computed(
  () => Boolean(props.sparklineResult) && (isSparkline.value || (trendPoints.value?.length ?? 0) >= 2),
);
const trendPending = computed(() => !isSparkline.value && trendPoints.value !== null && trendPoints.value.length < 2);

const sparklineConfig = computed<WidgetChartConfig>(() => ({
  chartType: props.variant === 'sparkline-bar' ? 'bar' : props.variant === 'sparkline-line' ? 'line' : 'area',
  variant: isSparkline.value ? props.variant : 'sparkline-area',
  display: props.display || undefined,
  columnMapping: {
    dimension: props.dimensionField || undefined,
    metric: props.valueField || undefined,
  },
  showLegend: false,
}));
</script>
