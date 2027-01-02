<template>
  <div class="space-y-3">
    <div>
      <label class="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1">{{ t('process.settingsFrequencyHeading') }}</label>
      <HeadlessSelect
        :model-value="modelValue.preset"
        :options="presetOptions"
        :disabled="disabled"
        :button-class="buttonClass"
        @update:model-value="(preset) => patch({ preset })"
      />
    </div>

    <div v-if="modelValue.preset === 'weekly'">
      <p class="block text-[10px] text-gray-500 mb-1">{{ t('process.setupDayOfWeek') }}</p>
      <div class="flex flex-wrap gap-1">
        <button
          v-for="option in dayOfWeekOptions"
          :key="option.value"
          type="button"
          :disabled="disabled"
          :aria-pressed="recurrence.daysOfWeek.includes(option.value)"
          :class="toggleClass(recurrence.daysOfWeek.includes(option.value))"
          @click="toggle('daysOfWeek', option.value)"
        >
          {{ option.label }}
        </button>
      </div>
    </div>

    <div v-if="modelValue.preset === 'monthly'">
      <p class="block text-[10px] text-gray-500 mb-1">{{ t('process.setupDayOfMonth') }}</p>
      <div class="grid grid-cols-7 gap-1">
        <button
          v-for="day in 31"
          :key="day"
          type="button"
          :disabled="disabled"
          :aria-pressed="recurrence.daysOfMonth.includes(day)"
          :class="toggleClass(recurrence.daysOfMonth.includes(day))"
          @click="toggle('daysOfMonth', day)"
        >
          {{ day }}
        </button>
      </div>
      <p class="text-[10px] text-gray-500 mt-1">{{ t('process.setupDayOfMonthHint') }}</p>
    </div>

    <div v-if="modelValue.preset === 'yearly'">
      <p class="block text-[10px] text-gray-500 mb-1">{{ t('process.setupYearlyDates') }}</p>
      <div class="flex flex-wrap gap-1 mb-1">
        <span
          v-for="(entry, index) in recurrence.dates"
          :key="`${entry.month}-${entry.day}`"
          class="inline-flex items-center gap-1 rounded-md bg-gray-100 dark:bg-gray-700 px-2 py-1 text-xs text-gray-800 dark:text-gray-200"
        >
          {{ formatMonthDay(entry, locale) }}
          <button
            v-if="!disabled && recurrence.dates.length > 1"
            type="button"
            :aria-label="t('process.setupRemoveDate', { date: formatMonthDay(entry, locale) })"
            @click="removeDate(index)"
          >
            <XMarkIcon class="h-3 w-3" aria-hidden="true" />
          </button>
        </span>
      </div>
      <DatePicker model-value="" :disabled="disabled" :input-class="buttonClass" @update:model-value="addDate" />
      <p class="text-[10px] text-gray-500 mt-1">{{ t('process.setupYearlyDatesHint') }}</p>
    </div>

    <div v-if="modelValue.preset === 'once'">
      <p class="block text-[10px] text-gray-500 mb-1">{{ t('process.setupRunDate') }}</p>
      <DatePicker
        :model-value="recurrence.date"
        :disabled="disabled"
        :input-class="buttonClass"
        @update:model-value="(date) => date && patch({ date, completedAt: null })"
      />
    </div>

    <div v-if="modelValue.preset === 'hourly'">
      <label class="block text-[10px] text-gray-500 mb-1">{{ t('process.settingsMinuteHeading') }}</label>
      <input
        :value="modelValue.minute"
        type="number"
        min="0"
        max="59"
        :disabled="disabled"
        class="w-full px-2 py-1.5 text-sm rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900"
        @change="setMinute"
      />
    </div>

    <div v-else class="grid grid-cols-3 gap-2">
      <div>
        <label class="block text-[10px] text-gray-500 mb-1">{{ t('process.settingsHourHeading') }}</label>
        <HeadlessSelect
          :model-value="hour12"
          :options="hour12Options"
          :disabled="disabled"
          :button-class="buttonClass"
          @update:model-value="(value) => patch({ hour: toScheduleHour24(value, period), completedAt: null })"
        />
      </div>
      <div>
        <label class="block text-[10px] text-gray-500 mb-1">{{ t('process.settingsMinuteHeading') }}</label>
        <input
          :value="modelValue.minute"
          type="number"
          min="0"
          max="59"
          :disabled="disabled"
          class="w-full px-2 py-1.5 text-sm rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900"
          @change="setMinute"
        />
      </div>
      <div>
        <label class="block text-[10px] text-gray-500 mb-1">{{ t('process.setupPeriod') }}</label>
        <HeadlessSelect
          :model-value="period"
          :options="periodOptions"
          :disabled="disabled"
          :button-class="buttonClass"
          @update:model-value="(value) => patch({ hour: toScheduleHour24(hour12, value), completedAt: null })"
        />
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { XMarkIcon } from '@heroicons/vue/20/solid';
import HeadlessSelect from '@/components/ui/HeadlessSelect.vue';
import DatePicker from '@/components/common/DatePicker.vue';
import {
  formatMonthDay,
  getScheduleDayOfWeekOptions,
  getScheduleHour12Options,
  getSchedulePeriodOptions,
  getSchedulePresetOptions,
  scheduleRecurrence,
  toScheduleHour12,
  toScheduleHour24
} from '@/utils/processDesignerConstants';

const props = defineProps({
  modelValue: { type: Object, required: true },
  buttonClass: { type: String, required: true },
  disabled: { type: Boolean, default: false }
});
const emit = defineEmits(['update:modelValue']);
const { t, locale } = useI18n();

const recurrence = computed(() => scheduleRecurrence(props.modelValue));
const presetOptions = computed(() => getSchedulePresetOptions(t));
const dayOfWeekOptions = computed(() => getScheduleDayOfWeekOptions(t));
const hour12Options = computed(() => getScheduleHour12Options());
const periodOptions = computed(() => getSchedulePeriodOptions(t));
const hour12 = computed(() => toScheduleHour12(props.modelValue.hour));
const period = computed(() => (Number(props.modelValue.hour) >= 12 ? 'PM' : 'AM'));

function patch(changes) {
  emit('update:modelValue', { ...props.modelValue, ...changes });
}

/** At least one day always stays selected. */
function toggle(key, value) {
  const current = recurrence.value[key];
  const next = current.includes(value) ? current.filter((v) => v !== value) : [...current, value];
  if (next.length) patch({ [key]: next.sort((a, b) => a - b) });
}

function addDate(iso) {
  if (!iso) return;
  const [, month, day] = iso.split('-').map(Number);
  const dates = recurrence.value.dates;
  if (dates.some((d) => d.month === month && d.day === day)) return;
  patch({ dates: [...dates, { month, day }].sort((a, b) => a.month - b.month || a.day - b.day) });
}

function removeDate(index) {
  patch({ dates: recurrence.value.dates.filter((_, i) => i !== index) });
}

function setMinute(event) {
  const minute = Math.min(59, Math.max(0, Math.trunc(Number(event.target.value) || 0)));
  event.target.value = String(minute);
  patch({ minute, completedAt: null });
}

function toggleClass(selected) {
  return [
    'rounded-md border px-2 py-1 text-xs disabled:opacity-60',
    selected
      ? 'border-indigo-600 bg-indigo-600 text-white'
      : 'border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200'
  ];
}
</script>
