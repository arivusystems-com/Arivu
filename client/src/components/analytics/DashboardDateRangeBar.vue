<template>
  <div :class="compact ? 'flex flex-wrap items-center gap-2' : 'flex flex-wrap items-end gap-3'">
    <label :class="compact ? 'flex items-center gap-2 text-sm' : 'block min-w-[12rem] text-sm'">
      <span :class="compact ? 'shrink-0 text-xs font-medium text-neutral-600 dark:text-neutral-300' : 'mb-1.5 block text-neutral-700 dark:text-neutral-300'">
        {{ t('analytics.dashboardDateRangeLabel') }}
      </span>
      <HeadlessSelect
        :model-value="preset"
        :options="presetOptions"
        :wrapper-class="compact ? 'min-w-[9.5rem]' : undefined"
        :button-class="compact ? '!py-1.5' : undefined"
        teleport
        @update:model-value="onPresetChange"
      />
    </label>
    <template v-if="preset === 'custom'">
      <div :class="compact ? 'flex items-center gap-2 text-sm' : 'block min-w-[10rem] text-sm'">
        <span :class="compact ? 'shrink-0 text-xs text-neutral-600 dark:text-neutral-400' : 'mb-1.5 block text-neutral-600 dark:text-neutral-400'">{{ t('analytics.dateFrom') }}</span>
        <DatePicker :model-value="fromDate" :max="toDate || undefined" @update:model-value="onFromChange" />
      </div>
      <div :class="compact ? 'flex items-center gap-2 text-sm' : 'block min-w-[10rem] text-sm'">
        <span :class="compact ? 'shrink-0 text-xs text-neutral-600 dark:text-neutral-400' : 'mb-1.5 block text-neutral-600 dark:text-neutral-400'">{{ t('analytics.dateTo') }}</span>
        <DatePicker :model-value="toDate" :min="fromDate || undefined" @update:model-value="onToChange" />
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import DatePicker from '@/components/common/DatePicker.vue';
import HeadlessSelect from '@/components/ui/HeadlessSelect.vue';
import {
  ANALYTICS_DATE_RANGE_PRESETS,
  resolveDateRange,
  type AnalyticsDateRangePreset,
  type AnalyticsDateRangeValue,
} from '@/utils/analyticsDateRange';
import { getZonedDayBounds, toZonedYmd } from '@/utils/dateFilterOptions';

const props = defineProps<{
  modelValue: AnalyticsDateRangeValue;
  compact?: boolean;
}>();

const emit = defineEmits<{
  (e: 'update:modelValue', value: AnalyticsDateRangeValue): void;
}>();

const { t } = useI18n();

const PRESET_LABEL_KEYS: Record<AnalyticsDateRangePreset, string> = {
  today: 'datePresetToday',
  yesterday: 'datePresetYesterday',
  thisWeek: 'datePresetThisWeek',
  lastWeek: 'datePresetLastWeek',
  last7days: 'datePresetLast7',
  last30days: 'datePresetLast30',
  last90days: 'datePresetLast90',
  thisMonth: 'datePresetThisMonth',
  lastMonth: 'datePresetLastMonth',
  thisQuarter: 'datePresetThisQuarter',
  lastQuarter: 'datePresetLastQuarter',
  thisYear: 'datePresetThisYear',
  lastYear: 'datePresetLastYear',
  allTime: 'datePresetAllTime',
  custom: 'datePresetCustom',
};

const presetOptions = computed(() =>
  ANALYTICS_DATE_RANGE_PRESETS.map((value) => ({ value, label: t(`analytics.${PRESET_LABEL_KEYS[value]}`) }))
);

const preset = computed(() => props.modelValue.preset || 'last30days');

const fromDate = computed(() => toZonedYmd(props.modelValue.from));
const toDate = computed(() => toZonedYmd(props.modelValue.to));

function onPresetChange(value: string | number | null) {
  const next = String(value || 'last30days') as AnalyticsDateRangePreset;
  if (next !== 'custom') {
    emit('update:modelValue', { ...props.modelValue, preset: next });
    return;
  }
  const seeded = resolveDateRange(props.modelValue);
  emit('update:modelValue', { ...props.modelValue, preset: 'custom', from: seeded.from, to: seeded.to });
}

function onFromChange(value: string) {
  emit('update:modelValue', {
    ...props.modelValue,
    preset: 'custom',
    from: getZonedDayBounds(value)?.from.toISOString(),
  });
}

function onToChange(value: string) {
  emit('update:modelValue', {
    ...props.modelValue,
    preset: 'custom',
    to: getZonedDayBounds(value)?.to.toISOString(),
  });
}
</script>
