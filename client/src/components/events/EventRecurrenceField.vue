<template>
  <div>
    <HeadlessSelect
      :id="inputId"
      :model-value="frequency"
      :options="frequencyOptions"
      :disabled="disabled"
      :searchable="false"
      teleport
      @update:model-value="onFrequencyChange"
    />

    <div
      v-if="isRecurring"
      class="mt-3 space-y-4 rounded-lg border border-gray-200 bg-gray-50/60 p-4 dark:border-gray-700 dark:bg-gray-900/40"
    >
      <!-- Interval -->
      <div>
        <div class="flex items-center gap-1.5">
          <span :class="subLabelClass">{{ t('events.recurrenceEvery') }}</span>
          <div class="group relative inline-flex" tabindex="0">
            <InformationCircleIcon
              class="h-3.5 w-3.5 text-gray-400 dark:text-gray-500 cursor-help"
              aria-hidden="true"
            />
            <span class="sr-only">{{ intervalHelpText }}</span>
            <div
              role="tooltip"
              class="absolute bottom-full left-1/2 z-20 mb-2 w-60 -translate-x-1/2 rounded-lg bg-gray-900 dark:bg-gray-800 p-2 text-xs font-normal text-white opacity-0 pointer-events-none transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
            >
              {{ intervalHelpText }}
            </div>
          </div>
        </div>
        <div class="mt-1.5 flex items-center gap-2">
          <input
            type="number"
            min="1"
            max="99"
            :value="currentRule.interval"
            :disabled="disabled"
            :class="[inputClass, 'w-20']"
            @input="patchRule({ interval: clampInt(($event.target as HTMLInputElement).value, 1, 99) })"
          />
          <span class="text-sm text-gray-600 dark:text-gray-400">{{ intervalUnitLabel }}</span>
        </div>
      </div>

      <!-- Weekly: days -->
      <div v-if="frequency === 'Weekly'">
        <span :class="subLabelClass">{{ t('events.recurrenceOnDays') }}</span>
        <div class="mt-1.5 grid grid-cols-7 gap-1.5">
          <button
            v-for="day in weekdayOrder"
            :key="day"
            type="button"
            :disabled="disabled"
            :aria-pressed="selectedDays.includes(day)"
            :class="[segmentClass(selectedDays.includes(day)), 'px-0 py-2 text-xs']"
            @click="toggleDay(day)"
          >
            {{ weekdayName(day, 'short') }}
          </button>
        </div>
      </div>

      <!-- Monthly: by date / by day -->
      <div v-if="frequency === 'Monthly'" class="space-y-3">
        <div class="grid grid-cols-2 gap-2">
          <button
            type="button"
            :disabled="disabled"
            :aria-pressed="currentRule.monthlyMode !== 'day'"
            :class="segmentClass(currentRule.monthlyMode !== 'day')"
            @click="patchRule({ monthlyMode: 'date' })"
          >
            {{ t('events.recurrenceMonthlyByDate') }}
          </button>
          <button
            type="button"
            :disabled="disabled"
            :aria-pressed="currentRule.monthlyMode === 'day'"
            :class="segmentClass(currentRule.monthlyMode === 'day')"
            @click="patchRule({ monthlyMode: 'day' })"
          >
            {{ t('events.recurrenceMonthlyByDay') }}
          </button>
        </div>
        <HeadlessSelect
          v-if="currentRule.monthlyMode !== 'day'"
          :model-value="currentRule.dayOfMonth ?? null"
          :options="dayOptions(31)"
          :disabled="disabled"
          :searchable="false"
          teleport
          @update:model-value="patchRule({ dayOfMonth: Number($event) })"
        />
        <div v-else class="grid grid-cols-2 gap-2">
          <HeadlessSelect
            :model-value="currentRule.weekOfMonth ?? null"
            :options="ordinalOptions"
            :disabled="disabled"
            :searchable="false"
            teleport
            @update:model-value="patchRule({ weekOfMonth: toWeekOfMonth($event) })"
          />
          <HeadlessSelect
            :model-value="currentRule.weekday ?? null"
            :options="weekdayOptions"
            :disabled="disabled"
            :searchable="false"
            teleport
            @update:model-value="patchRule({ weekday: Number($event) })"
          />
        </div>
      </div>

      <!-- Yearly: month + date -->
      <div v-if="frequency === 'Yearly'">
        <span :class="subLabelClass">{{ t('events.recurrenceOn') }}</span>
        <div class="mt-1.5 grid grid-cols-2 gap-2">
          <HeadlessSelect
            :model-value="currentRule.month ?? null"
            :options="monthOptions"
            :disabled="disabled"
            :searchable="false"
            teleport
            @update:model-value="onYearlyMonthChange(Number($event))"
          />
          <HeadlessSelect
            :model-value="currentRule.dayOfMonth ?? null"
            :options="dayOptions(daysInYearlyMonth)"
            :disabled="disabled"
            :searchable="false"
            teleport
            @update:model-value="patchRule({ dayOfMonth: Number($event) })"
          />
        </div>
      </div>

      <!-- Ends -->
      <div class="space-y-3">
        <div>
          <span :class="subLabelClass">{{ t('events.recurrenceEnds') }}</span>
          <div class="mt-1.5 grid grid-cols-3 gap-2">
            <button
              v-for="opt in endTypeOptions"
              :key="opt.value"
              type="button"
              :disabled="disabled"
              :aria-pressed="currentRule.endType === opt.value"
              :class="segmentClass(currentRule.endType === opt.value)"
              @click="onEndTypeChange(opt.value)"
            >
              {{ opt.label }}
            </button>
          </div>
        </div>
        <DatePicker
          v-if="currentRule.endType === 'on'"
          :model-value="currentRule.endDate || ''"
          :min="startDateIso"
          :disabled="disabled"
          :input-class="dateInputClass"
          @update:model-value="patchRule({ endDate: String($event || '') || defaultEndDate })"
        />
        <div v-else-if="currentRule.endType === 'after'" class="flex items-center gap-2">
          <input
            type="number"
            min="1"
            :max="MAX_OCCURRENCES"
            :value="currentRule.occurrences || ''"
            :disabled="disabled"
            :class="[inputClass, 'w-24']"
            @input="patchRule({ occurrences: clampInt(($event.target as HTMLInputElement).value, 1, MAX_OCCURRENCES) })"
          />
          <span class="text-sm text-gray-600 dark:text-gray-400">{{ t('events.recurrenceOccurrences') }}</span>
        </div>
      </div>

      <p class="flex items-start gap-1.5 border-t border-gray-200 pt-3 text-xs text-gray-500 dark:border-gray-700 dark:text-gray-400">
        <ArrowPathIcon class="mt-px h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{{ summary }}</span>
      </p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted } from 'vue';
import { useI18n } from 'vue-i18n';
import { ArrowPathIcon, InformationCircleIcon } from '@heroicons/vue/24/outline';
import HeadlessSelect from '@/components/ui/HeadlessSelect.vue';
import DatePicker from '@/components/common/DatePicker.vue';

export type Frequency = 'One Time' | 'Daily' | 'Weekly' | 'Monthly' | 'Yearly';
type WeekOfMonth = 1 | 2 | 3 | 4 | -1;

export interface EventRecurrenceRule {
  interval: number;
  daysOfWeek?: number[];
  monthlyMode?: 'date' | 'day';
  dayOfMonth?: number;
  weekOfMonth?: WeekOfMonth;
  weekday?: number;
  month?: number;
  endType: 'never' | 'on' | 'after';
  endDate?: string;
  occurrences?: number;
  timezone: string;
}

const MAX_OCCURRENCES = 500;
const FREQUENCIES: Frequency[] = ['One Time', 'Daily', 'Weekly', 'Monthly', 'Yearly'];

const props = defineProps<{
  frequency: string | null;
  rule?: Partial<EventRecurrenceRule> | null;
  startDateTime?: string | Date | null;
  disabled?: boolean;
  inputId?: string;
}>();

const emit = defineEmits<{
  'update:frequency': [value: Frequency];
  'update:rule': [value: EventRecurrenceRule | null];
}>();

const { t, locale } = useI18n();

const inputClass =
  'block rounded-lg border border-gray-200 bg-white px-3 py-2.5 text-sm text-gray-900 transition-[border-color,box-shadow] focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-gray-600 dark:bg-gray-900/80 dark:text-white dark:focus:border-indigo-400 dark:focus:ring-indigo-400/20 disabled:cursor-not-allowed disabled:opacity-60';
const dateInputClass = `${inputClass} w-full cursor-pointer`;
const subLabelClass = 'block text-xs font-medium text-gray-600 dark:text-gray-400';

function segmentClass(active: boolean): string {
  return [
    'rounded-lg border px-2 py-2 text-center text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50',
    active
      ? 'border-indigo-600 bg-indigo-50 text-indigo-700 dark:border-indigo-500 dark:bg-indigo-950/40 dark:text-indigo-300'
      : 'border-gray-200 bg-white text-gray-700 hover:border-gray-300 dark:border-gray-600 dark:bg-gray-900/80 dark:text-gray-300 dark:hover:border-gray-500',
  ].join(' ');
}

const frequency = computed<Frequency>(() => {
  const raw = String(props.frequency || '').toLowerCase();
  return FREQUENCIES.find((f) => f.toLowerCase() === raw) || 'One Time';
});
const isRecurring = computed(() => frequency.value !== 'One Time');

const startDate = computed(() => {
  const d = props.startDateTime ? new Date(props.startDateTime) : new Date();
  return Number.isNaN(d.getTime()) ? new Date() : d;
});

function toIsoDate(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const startDateIso = computed(() => toIsoDate(startDate.value));
const defaultEndDate = computed(() => {
  const d = new Date(startDate.value);
  d.setMonth(d.getMonth() + 3);
  return toIsoDate(d);
});

function defaultRule(freq: Frequency): EventRecurrenceRule {
  const d = startDate.value;
  const base: EventRecurrenceRule = {
    interval: 1,
    endType: 'never',
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  };
  if (freq === 'Weekly') base.daysOfWeek = [d.getDay()];
  if (freq === 'Monthly') {
    base.monthlyMode = 'date';
    base.dayOfMonth = d.getDate();
    base.weekOfMonth = Math.min(Math.ceil(d.getDate() / 7), 4) as WeekOfMonth;
    base.weekday = d.getDay();
  }
  if (freq === 'Yearly') {
    base.month = d.getMonth() + 1;
    base.dayOfMonth = d.getDate();
  }
  return base;
}

const currentRule = computed<EventRecurrenceRule>(() => ({
  ...defaultRule(frequency.value),
  ...(props.rule || {}),
}));

const selectedDays = computed(() => currentRule.value.daysOfWeek || []);

function patchRule(patch: Partial<EventRecurrenceRule>) {
  emit('update:rule', { ...currentRule.value, ...patch });
}

function onFrequencyChange(value: unknown) {
  const next = FREQUENCIES.find((f) => f === value) || 'One Time';
  emit('update:frequency', next);
  emit('update:rule', next === 'One Time' ? null : defaultRule(next));
}

function toggleDay(day: number) {
  const days = selectedDays.value.includes(day)
    ? selectedDays.value.filter((d) => d !== day)
    : [...selectedDays.value, day];
  if (!days.length) return;
  patchRule({ daysOfWeek: days.sort((a, b) => a - b) });
}

function clampInt(raw: string, min: number, max: number): number {
  const n = Math.round(Number(raw));
  if (!Number.isFinite(n)) return min;
  return Math.min(Math.max(n, min), max);
}

const daysInYearlyMonth = computed(() => new Date(2024, currentRule.value.month || 1, 0).getDate());

function onYearlyMonthChange(month: number) {
  const maxDay = new Date(2024, month, 0).getDate();
  patchRule({ month, dayOfMonth: Math.min(currentRule.value.dayOfMonth || 1, maxDay) });
}

// Monday-first display order (0 = Sunday)
const weekdayOrder = [1, 2, 3, 4, 5, 6, 0];

function weekdayName(day: number, style: 'short' | 'long'): string {
  // 2024-01-07 is a Sunday
  return new Intl.DateTimeFormat(locale.value, { weekday: style }).format(new Date(2024, 0, 7 + day));
}

function monthName(month: number): string {
  return new Intl.DateTimeFormat(locale.value, { month: 'long' }).format(new Date(2024, month - 1, 1));
}

const frequencyOptions = computed(() => [
  { value: 'One Time', label: t('events.recurrenceOneTime') },
  { value: 'Daily', label: t('events.recurrenceDaily') },
  { value: 'Weekly', label: t('events.recurrenceWeekly') },
  { value: 'Monthly', label: t('events.recurrenceMonthly') },
  { value: 'Yearly', label: t('events.recurrenceYearly') },
]);

const WEEK_OF_MONTH_VALUES: WeekOfMonth[] = [1, 2, 3, 4, -1];

function toWeekOfMonth(value: unknown): WeekOfMonth {
  return WEEK_OF_MONTH_VALUES.find((w) => w === Number(value)) ?? 1;
}

function dayOptions(count: number) {
  return Array.from({ length: count }, (_, i) => ({ value: i + 1, label: String(i + 1) }));
}

const weekdayOptions = computed(() => weekdayOrder.map((day) => ({ value: day, label: weekdayName(day, 'long') })));
const monthOptions = computed(() => Array.from({ length: 12 }, (_, i) => ({ value: i + 1, label: monthName(i + 1) })));

const endTypeOptions = computed<{ value: EventRecurrenceRule['endType']; label: string }[]>(() => [
  { value: 'never', label: t('events.recurrenceEndNever') },
  { value: 'on', label: t('events.recurrenceEndOn') },
  { value: 'after', label: t('events.recurrenceEndAfter') },
]);

function onEndTypeChange(endType: EventRecurrenceRule['endType']) {
  if (endType === 'on') patchRule({ endType, endDate: currentRule.value.endDate || defaultEndDate.value });
  else if (endType === 'after') patchRule({ endType, occurrences: currentRule.value.occurrences || 10 });
  else patchRule({ endType });
}

const ordinalOptions = computed(() => [
  { value: 1, label: t('events.recurrenceOrdinalFirst') },
  { value: 2, label: t('events.recurrenceOrdinalSecond') },
  { value: 3, label: t('events.recurrenceOrdinalThird') },
  { value: 4, label: t('events.recurrenceOrdinalFourth') },
  { value: -1, label: t('events.recurrenceOrdinalLast') },
]);

const intervalUnitLabel = computed(() => {
  const keys: Record<Exclude<Frequency, 'One Time'>, string> = {
    Daily: 'events.recurrenceUnitDays',
    Weekly: 'events.recurrenceUnitWeeks',
    Monthly: 'events.recurrenceUnitMonths',
    Yearly: 'events.recurrenceUnitYears',
  };
  return frequency.value === 'One Time' ? '' : t(keys[frequency.value]);
});

const intervalHelpText = computed(() => {
  const keys: Record<Exclude<Frequency, 'One Time'>, string> = {
    Daily: 'events.recurrenceEveryHelpDaily',
    Weekly: 'events.recurrenceEveryHelpWeekly',
    Monthly: 'events.recurrenceEveryHelpMonthly',
    Yearly: 'events.recurrenceEveryHelpYearly',
  };
  return frequency.value === 'One Time' ? '' : t(keys[frequency.value]);
});

const summary = computed(() => {
  const r = currentRule.value;
  const n = r.interval || 1;
  let text = '';
  if (frequency.value === 'Daily') text = t('events.recurrenceSummaryDaily', { n });
  if (frequency.value === 'Weekly') {
    const days = weekdayOrder.filter((d) => selectedDays.value.includes(d)).map((d) => weekdayName(d, 'short'));
    text = t('events.recurrenceSummaryWeekly', { n, days: days.join(', ') });
  }
  if (frequency.value === 'Monthly') {
    text = r.monthlyMode === 'day'
      ? t('events.recurrenceSummaryMonthlyDay', {
          n,
          ordinal: ordinalOptions.value.find((o) => o.value === r.weekOfMonth)?.label || '',
          weekday: weekdayName(r.weekday ?? 1, 'long'),
        })
      : t('events.recurrenceSummaryMonthlyDate', { n, day: r.dayOfMonth });
  }
  if (frequency.value === 'Yearly') {
    text = t('events.recurrenceSummaryYearly', { n, month: monthName(r.month || 1), day: r.dayOfMonth });
  }
  if (r.endType === 'on' && r.endDate) text += t('events.recurrenceSummaryUntil', { date: r.endDate });
  if (r.endType === 'after' && r.occurrences) text += t('events.recurrenceSummaryCount', { count: r.occurrences });
  return text;
});

onMounted(() => {
  if (isRecurring.value && !props.rule) {
    emit('update:rule', defaultRule(frequency.value));
  }
});
</script>
