<template>
  <div
    :class="
      embedded
        ? 'flex h-full min-h-0 flex-col px-1'
        : 'flex h-full min-h-0 flex-col rounded-2xl border border-neutral-200/80 bg-white p-5 dark:border-neutral-700 dark:bg-neutral-900/90'
    "
  >
    <div v-if="!embedded || subtitle" class="flex items-start justify-between gap-2" :class="embedded ? 'mb-2' : 'mb-4'">
      <div class="min-w-0">
        <p v-if="!embedded" class="truncate text-sm font-semibold text-neutral-900 dark:text-white">{{ label }}</p>
        <p v-if="subtitle" class="truncate text-xs text-neutral-500 dark:text-neutral-400" :class="embedded ? '' : 'mt-0.5'">{{ subtitle }}</p>
      </div>
    </div>

    <p v-if="!items.length" class="m-auto text-sm text-neutral-400 dark:text-neutral-500">
      {{ emptyMessage }}
    </p>

    <!-- 2-way comparison split bar (Sales Overview style) -->
    <div v-else-if="variant === 'comparison-split'" class="flex flex-1 flex-col justify-center gap-4">
      <div class="grid grid-cols-2 gap-4">
        <div v-for="(item, idx) in items.slice(0, 2)" :key="item.label" :class="idx === 1 ? 'text-right' : ''">
          <p class="truncate text-xs font-medium text-neutral-500 dark:text-neutral-400">{{ item.label }}</p>
          <p class="mt-1 text-xl font-bold tabular-nums text-neutral-900 dark:text-white">{{ item.sharePct }}%</p>
          <p class="text-xs tabular-nums text-neutral-500 dark:text-neutral-400">{{ item.formattedValue }}</p>
        </div>
      </div>
      <div class="flex h-2.5 w-full overflow-hidden rounded-full bg-neutral-100 dark:bg-neutral-800">
        <div
          v-for="(item, idx) in items.slice(0, 2)"
          :key="item.label"
          class="h-full transition-all"
          :style="{ width: `${item.sharePct}%`, backgroundColor: item.color }"
        />
      </div>
    </div>

    <ul v-else-if="variant === 'bar-list' || variant === 'step-conversion'" class="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
      <li
        v-for="item in items"
        :key="item.label"
        :class="interactive ? 'cursor-pointer rounded-lg px-1 py-0.5 hover:bg-neutral-50 dark:hover:bg-neutral-800/60' : ''"
        @click="interactive && emit('row-click', { label: item.label, value: item.rawValue })"
      >
        <div class="mb-1 flex items-center justify-between gap-2 text-sm">
          <span class="truncate font-medium text-neutral-900 dark:text-white">{{ item.label }}</span>
          <span class="flex shrink-0 items-center gap-2 tabular-nums">
            <span class="font-semibold text-neutral-900 dark:text-white">{{ item.formattedValue }}</span>
            <span
              v-if="variant === 'step-conversion' && item.stepPct !== null"
              class="rounded px-1.5 py-0.5 text-xs font-semibold"
              :class="item.isBiggestDrop ? 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300' : 'bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300'"
            >
              {{ item.stepPct }}%
            </span>
          </span>
        </div>
        <div class="h-2 overflow-hidden rounded-full bg-neutral-100 dark:bg-neutral-800">
          <div class="h-full rounded-full" :style="{ width: `${item.barPct}%`, backgroundColor: item.color }" />
        </div>
      </li>
    </ul>

    <!-- Stat / Progress / Ring / Ranked lists -->
    <ul v-else class="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
      <li
        v-for="item in items"
        :key="item.label"
        class="flex items-center justify-between gap-3"
        :class="interactive ? 'cursor-pointer rounded-lg px-1 py-0.5 hover:bg-neutral-50 dark:hover:bg-neutral-800/60' : ''"
        @click="interactive && emit('row-click', { label: item.label, value: item.rawValue })"
      >
        <div class="flex min-w-0 items-center gap-3">
          <!-- Inline SVG ring for ring-list -->
          <svg v-if="variant === 'ring-list'" class="h-9 w-9 shrink-0 -rotate-90" viewBox="0 0 36 36" aria-hidden="true">
            <circle cx="18" cy="18" r="14" fill="none" stroke="currentColor" stroke-width="3.5" class="text-neutral-200 dark:text-neutral-700" />
            <circle
              cx="18"
              cy="18"
              r="14"
              fill="none"
              :stroke="item.color"
              stroke-width="3.5"
              stroke-linecap="round"
              :stroke-dasharray="`${(item.sharePct / 100) * 87.96} 87.96`"
            />
          </svg>
          <!-- Initial badge for stat-list / ranked-list / progress-list -->
          <span
            v-else
            class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-xs font-bold text-white"
            :style="{ backgroundColor: item.color }"
          >
            {{ item.initial }}
          </span>
          <div class="min-w-0">
            <p class="truncate text-sm font-medium text-neutral-900 dark:text-white">{{ item.label }}</p>
            <p v-if="item.secondaryValue" class="truncate text-xs text-neutral-500 dark:text-neutral-400">
              {{ item.secondaryValue }}
            </p>
          </div>
        </div>

        <!-- Right side varies by variant -->
        <div v-if="variant === 'progress-list'" class="flex w-36 shrink-0 items-center gap-2">
          <div class="h-2 flex-1 overflow-hidden rounded-full bg-neutral-100 dark:bg-neutral-800">
            <div class="h-full rounded-full" :style="{ width: `${item.sharePct}%`, backgroundColor: item.color }" />
          </div>
          <span class="w-10 text-right text-xs font-semibold tabular-nums text-neutral-700 dark:text-neutral-200">
            {{ item.sharePct }}%
          </span>
        </div>

        <div v-else class="flex shrink-0 items-center gap-2">
          <span class="text-sm font-semibold tabular-nums text-neutral-900 dark:text-white">
            {{ item.formattedValue }}
          </span>
          <span
            v-if="item.deltaText"
            class="rounded px-1.5 py-0.5 text-xs font-semibold tabular-nums"
            :class="item.deltaClass"
          >
            {{ item.deltaText }}
          </span>
        </div>
      </li>
    </ul>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { formatMeasureValue } from '@/utils/reportViewMeasures';
import { ANALYTICS_CHART_PALETTE } from '@/platform/analytics/echarts/analyticsChartTheme';
import type {
  AnalyticsExecuteResult,
  AnalyticsViewVariant,
  AnalyticsWidgetDisplayConfig,
} from '@/types/analytics.types';

const props = withDefaults(
  defineProps<{
    result: AnalyticsExecuteResult | null;
    dimensionField?: string | null;
    valueField?: string | null;
    secondaryField?: string | null;
    label?: string | null;
    variant?: AnalyticsViewVariant | null;
    display?: AnalyticsWidgetDisplayConfig | null;
    colors?: string[];
    interactive?: boolean;
    embedded?: boolean;
    emptyMessage?: string;
  }>(),
  {
    dimensionField: null,
    valueField: null,
    secondaryField: null,
    label: '',
    variant: 'stat-list',
    display: null,
    colors: () => [],
    interactive: false,
    embedded: false,
    emptyMessage: 'No data',
  },
);

const emit = defineEmits<{
  (e: 'row-click', payload: { label: string; value: unknown }): void;
}>();

const subtitle = computed(() => props.display?.subtitle || '');

function toNumber(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
}

const items = computed(() => {
  const rows = props.result?.rows || [];
  if (!rows.length) return [];
  const dimKey = props.dimensionField || props.result?.columns?.[0]?.key || '';
  const valKey = props.valueField || props.result?.columns?.[1]?.key || '';
  if (!dimKey || !valKey) return [];

  const palette: readonly string[] = props.colors?.length ? props.colors : ANALYTICS_CHART_PALETTE.light;
  const total = rows.reduce((sum, r) => sum + Math.max(0, toNumber(r[valKey])), 0) || 1;
  const cmpByGroup = props.result?.meta?.comparison?.byGroup;
  const values = rows.map((r) => toNumber(r[valKey]));
  const isStep = props.variant === 'step-conversion';
  // Rows arrive in pipeline order; a deal at a later stage has passed every earlier one.
  const reached = isStep
    ? values.map((_, i) => values.slice(i).reduce((sum, v) => sum + Math.max(0, v), 0))
    : values;
  const max = Math.max(...reached, 0) || 1;
  const stepPcts = reached.map((v, i) => {
    const prev = i > 0 ? reached[i - 1] ?? 0 : 0;
    return isStep && prev > 0 ? Math.round((v / prev) * 100) : null;
  });
  const minStep = Math.min(...stepPcts.filter((p): p is number => p !== null));

  return rows.map((row, idx) => {
    const rawLabel = row[dimKey];
    const label = rawLabel === null || rawLabel === undefined ? '—' : String(rawLabel);
    const num = reached[idx] ?? 0;
    const sharePct = Math.round((Math.max(0, num) / total) * 100);
    const cmp = cmpByGroup?.[label];
    let deltaText: string | null = null;
    let deltaClass = 'bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300';

    if (cmp && typeof cmp.deltaPct === 'number' && Number.isFinite(cmp.deltaPct)) {
      deltaText = `${cmp.deltaPct > 0 ? '+' : ''}${cmp.deltaPct.toFixed(1)}%`;
      deltaClass =
        cmp.deltaPct > 0
          ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
          : cmp.deltaPct < 0
            ? 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300'
            : deltaClass;
    } else if (props.variant === 'stat-list' || props.variant === 'ring-list') {
      deltaText = `${sharePct}%`;
    }

    const secondaryRaw = props.secondaryField ? row[props.secondaryField] : null;
    return {
      label,
      rawValue: rawLabel,
      initial: label.trim().slice(0, 1).toUpperCase() || '#',
      formattedValue: formatMeasureValue(num, props.display),
      barPct: Math.round((Math.max(0, num) / max) * 100),
      stepPct: stepPcts[idx] ?? null,
      isBiggestDrop: stepPcts[idx] !== null && stepPcts[idx] === minStep && minStep < 100,
      secondaryValue: secondaryRaw != null ? String(secondaryRaw) : '',
      sharePct,
      color: palette[idx % palette.length],
      deltaText,
      deltaClass,
    };
  });
});
</script>
