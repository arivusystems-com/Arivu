<template>
  <div class="flex min-h-0 flex-1 flex-col rounded-xl border border-gray-200 bg-white dark:border-gray-700 dark:bg-gray-900">
    <div class="flex items-center gap-2 border-b border-gray-200 px-3 dark:border-gray-700">
      <div class="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-2">
        <button
          v-for="view in views"
          :key="view._id"
          type="button"
          :class="[
            'inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors',
            view._id === activeView?._id
              ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300'
              : 'text-gray-600 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-gray-800',
          ]"
          @click="selectView(view._id)"
        >
          <component :is="VIEW_TYPE_ICONS[view.type]" class="h-4 w-4" />
          {{ view.name }}
        </button>
      </div>

      <Menu v-if="canEdit" as="div" class="relative shrink-0">
        <MenuButton class="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-sm font-medium text-gray-500 hover:bg-gray-100 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-white">
          <PlusIcon class="h-4 w-4" />
          {{ t('reports.addView') }}
        </MenuButton>
        <MenuItems class="absolute left-0 z-30 mt-1 w-48 rounded-xl border border-gray-200 bg-white p-1 shadow-lg focus:outline-none dark:border-gray-700 dark:bg-gray-800">
          <MenuItem v-for="option in addViewOptions" :key="option.type" v-slot="{ active }">
            <button
              type="button"
              :class="['flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm', active ? 'bg-gray-100 dark:bg-gray-700' : '', 'text-gray-700 dark:text-gray-200']"
              @click="addView(option.type)"
            >
              <component :is="VIEW_TYPE_ICONS[option.type]" class="h-4 w-4 text-gray-400" />
              {{ option.label }}
            </button>
          </MenuItem>
        </MenuItems>
      </Menu>

      <div v-if="activeView" class="flex shrink-0 items-center gap-1">
        <Popover v-if="canEdit" class="relative">
          <PopoverButton class="rounded-lg p-2 text-gray-500 hover:bg-gray-100 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-white" :title="t('reports.viewSettings')">
            <AdjustmentsHorizontalIcon class="h-5 w-5" />
          </PopoverButton>
          <PopoverPanel class="absolute right-0 z-20 mt-1 w-96 space-y-3 rounded-xl border border-gray-200 bg-white p-4 shadow-lg dark:border-gray-700 dark:bg-gray-800">
            <label class="block text-xs font-medium text-gray-500 dark:text-gray-400">
              {{ t('reports.viewName') }}
              <input
                v-model="draft.name"
                type="text"
                maxlength="80"
                class="mt-1 block w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
              />
            </label>
            <div v-if="draft.type === 'chart'">
              <span class="text-xs font-medium text-gray-500 dark:text-gray-400">{{ t('reports.chartType') }}</span>
              <HeadlessSelect v-model="draft.chartType" class="mt-1" :options="chartTypeOptions" />
            </div>
            <div v-if="draft.type === 'chart' || draft.type === 'kpi'" class="space-y-3">
              <div v-if="draft.type === 'chart'">
                <span class="text-xs font-medium text-gray-500 dark:text-gray-400">{{ t('reports.dimension') }}</span>
                <HeadlessSelect v-model="draft.dimension" class="mt-1" :options="columnOptions" />
              </div>
              <div>
                <span class="text-xs font-medium text-gray-500 dark:text-gray-400">{{ t('reports.measure') }}</span>
                <HeadlessSelect v-model="draft.measure" class="mt-1" :options="numericColumnOptions" />
              </div>
            </div>
            <div v-if="draft.type === 'chart' && SERIES_CHARTS.has(draft.chartType)">
              <span class="text-xs font-medium text-gray-500 dark:text-gray-400">{{ t('reports.series') }}</span>
              <HeadlessSelect v-model="draft.series" class="mt-1" :options="columnOptions" />
            </div>
            <div class="grid grid-cols-3 gap-2">
              <div class="col-span-2">
                <span class="text-xs font-medium text-gray-500 dark:text-gray-400">{{ t('reports.sortBy') }}</span>
                <HeadlessSelect v-model="draft.sortField" class="mt-1" :options="[{ value: '', label: t('reports.none') }, ...columnOptions]" />
              </div>
              <div>
                <span class="text-xs font-medium text-gray-500 dark:text-gray-400">{{ t('reports.limit') }}</span>
                <input
                  v-model.number="draft.limit"
                  type="number"
                  min="1"
                  max="500"
                  class="mt-1 block w-full rounded-lg border border-gray-200 bg-white px-3 py-2.5 text-sm text-gray-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
                />
              </div>
            </div>
            <div class="flex items-center justify-between pt-1">
              <button
                v-if="!activeView.isDefault"
                type="button"
                class="text-sm font-medium text-red-600 hover:text-red-700 dark:text-red-400"
                @click="removeView"
              >
                {{ t('actions.delete') }}
              </button>
              <span v-else />
              <PopoverButton
                class="rounded-lg bg-indigo-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-indigo-500"
                @click="saveDraft"
              >
                {{ t('actions.save') }}
              </PopoverButton>
            </div>
          </PopoverPanel>
        </Popover>
        <button
          type="button"
          class="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium text-indigo-600 hover:bg-indigo-50 dark:text-indigo-300 dark:hover:bg-indigo-500/10"
          @click="emit('add-to-dashboard', activeView)"
        >
          <Squares2X2Icon class="h-4 w-4" />
          {{ t('reports.addToDashboard') }}
        </button>
      </div>
    </div>

    <nav v-if="drillPath.length" class="flex items-center gap-1 border-b border-gray-100 px-4 py-2 text-xs dark:border-gray-800">
      <button type="button" class="font-medium text-indigo-600 hover:underline dark:text-indigo-300" @click="drillTo(0)">
        {{ activeView?.name }}
      </button>
      <template v-for="(step, index) in drillPath" :key="index">
        <ChevronRightIcon class="h-3 w-3 text-gray-300 dark:text-gray-600" />
        <button
          type="button"
          :class="index === drillPath.length - 1 ? 'font-semibold text-gray-900 dark:text-white' : 'font-medium text-indigo-600 hover:underline dark:text-indigo-300'"
          @click="drillTo(index + 1)"
        >
          {{ step.label }}
        </button>
      </template>
    </nav>

    <div class="min-h-[20rem] flex-1 overflow-hidden p-4">
      <template v-if="drillPath.length">
        <div v-if="drillLoading" class="h-full animate-pulse rounded-xl bg-gray-100 dark:bg-gray-800" />
        <div v-else-if="drillLevel === 'records'" class="h-full overflow-auto">
          <ReportPreviewPanel :result="drillResult" :empty-message="t('analytics.chartEmpty')" interactive @row-click="openRecord" />
        </div>
        <ReportViewRenderer
          v-else-if="drillView"
          :view="drillView"
          :result="drillResult"
          :theme-mode="themeMode"
          interactive
          @drill="onDrill"
        />
      </template>
      <ReportViewRenderer
        v-else-if="activeView"
        :view="activeView"
        :result="result"
        :loading="loading"
        :error-message="errorMessage"
        :theme-mode="themeMode"
        interactive
        @drill="onDrill"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive, ref, shallowRef, watch, type Component } from 'vue';
import { useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { Menu, MenuButton, MenuItem, MenuItems, Popover, PopoverButton, PopoverPanel } from '@headlessui/vue';
import {
  AdjustmentsHorizontalIcon,
  ChartBarIcon,
  ChevronRightIcon,
  HashtagIcon,
  PlusIcon,
  Squares2X2Icon,
  TableCellsIcon,
  ListBulletIcon,
  ViewColumnsIcon,
} from '@heroicons/vue/24/outline';
import HeadlessSelect from '@/components/ui/HeadlessSelect.vue';
import ReportPreviewPanel from '@/components/analytics/ReportPreviewPanel.vue';
import ReportViewRenderer from './ReportViewRenderer.vue';
import { useAnalyticsReports } from '@/composables/useAnalyticsReports';
import { resolveModuleRecordRoute } from '@/utils/resolveModuleRecordRoute';
import { COUNT_MEASURE } from '@/utils/reportViewMeasures';
import type {
  AnalyticsDrillStep,
  AnalyticsExecuteResult,
  AnalyticsFilterNode,
  AnalyticsReportView,
  AnalyticsReportViewType,
} from '@/types/analytics.types';
import type { AnalyticsChartThemeMode } from '@/platform/analytics/echarts/analyticsChartTheme';

const props = withDefaults(
  defineProps<{
    reportId: string;
    moduleKey: string;
    result: AnalyticsExecuteResult | null;
    loading?: boolean;
    errorMessage?: string | null;
    canEdit?: boolean;
    runtimeFilters?: AnalyticsFilterNode | null;
    themeMode?: AnalyticsChartThemeMode;
  }>(),
  { loading: false, errorMessage: null, canEdit: false, runtimeFilters: null, themeMode: 'light' },
);

const emit = defineEmits<{
  (e: 'add-to-dashboard', view: AnalyticsReportView): void;
}>();

const VIEW_TYPE_ICONS: Record<AnalyticsReportViewType, Component> = {
  table: TableCellsIcon,
  summary: ListBulletIcon,
  matrix: ViewColumnsIcon,
  chart: ChartBarIcon,
  kpi: HashtagIcon,
};
const CHART_TYPES = [
  'bar', 'stacked_bar', 'horizontal_bar', 'line', 'area', 'stacked_area', 'step', 'combo',
  'pie', 'donut', 'funnel', 'treemap', 'sunburst', 'waterfall', 'histogram', 'boxplot',
  'scatter', 'bubble', 'heatmap', 'sankey', 'gauge',
] as const;
const SERIES_CHARTS = new Set<string>(['combo', 'heatmap', 'sankey']);

const { t } = useI18n();
const router = useRouter();
const { views, fetchViews, createView, updateView, deleteView, drillReport } = useAnalyticsReports();

const activeViewId = ref<string | null>(null);
const activeView = computed(() => views.value.find((v) => v._id === activeViewId.value) || views.value[0] || null);

const addViewOptions = computed(() =>
  (['table', 'summary', 'matrix', 'chart', 'kpi'] as AnalyticsReportViewType[]).map((type) => ({
    type,
    label: t(`reports.viewType_${type}`),
  })),
);
const chartTypeOptions = CHART_TYPES.map((value) => ({ value, label: t(`reports.chart_${value}`) }));
const columnOptions = computed(() =>
  (props.result?.columns || []).map((col) => ({ value: col.key, label: col.label || col.key })),
);
const numericColumnOptions = computed(() => [
  { value: COUNT_MEASURE, label: t('reports.countOfRecords') },
  ...(props.result?.columns || [])
    .filter(
      (col) =>
        col.type === 'number' ||
        col.type === 'currency' ||
        (props.result?.rows || []).some((row) => typeof row?.[col.key] === 'number'),
    )
    .map((col) => ({ value: col.key, label: col.label || col.key })),
]);

const draft = reactive({
  name: '',
  type: 'table' as AnalyticsReportViewType,
  chartType: 'bar',
  dimension: '',
  measure: '',
  series: '',
  sortField: '',
  limit: null as number | null,
});

watch(
  activeView,
  (view) => {
    if (!view) return;
    draft.name = view.name;
    draft.type = view.type;
    draft.chartType = view.config.chartType || 'bar';
    draft.dimension = view.config.dimensions?.[0] || '';
    draft.measure = view.config.measures?.[0] || COUNT_MEASURE;
    draft.series = view.config.series || '';
    draft.sortField = view.config.sort?.field || '';
    draft.limit = view.config.limit || null;
  },
  { immediate: true },
);

watch(
  () => props.reportId,
  (id) => {
    if (id) void fetchViews(id);
  },
  { immediate: true },
);

function selectView(id: string) {
  activeViewId.value = id;
  resetDrill();
}

async function addView(type: AnalyticsReportViewType) {
  const numericKeys = new Set(numericColumnOptions.value.map((o) => o.value));
  const firstDimension = columnOptions.value.find((c) => !numericKeys.has(c.value))?.value;
  const res = await createView(props.reportId, {
    name: t(`reports.viewType_${type}`),
    type,
    config: {
      chartType: type === 'chart' ? 'bar' : null,
      dimensions: firstDimension ? [firstDimension] : [],
      measures: [COUNT_MEASURE],
    },
  });
  if (res?.success) selectView(res.data._id);
}

async function saveDraft() {
  const view = activeView.value;
  if (!view) return;
  await updateView(props.reportId, view._id, {
    name: draft.name.trim() || view.name,
    config: {
      ...view.config,
      chartType: draft.type === 'chart' ? draft.chartType : null,
      dimensions: draft.dimension ? [draft.dimension] : [],
      measures: draft.measure ? [draft.measure] : [],
      series: draft.series || null,
      sort: draft.sortField ? { field: draft.sortField, dir: 'desc' } : null,
      limit: draft.limit && draft.limit > 0 ? Math.min(draft.limit, 500) : null,
    },
  });
}

async function removeView() {
  const view = activeView.value;
  if (!view || view.isDefault) return;
  await deleteView(props.reportId, view._id);
  activeViewId.value = null;
}

// --- Drill-down ------------------------------------------------------------
const drillPath = ref<AnalyticsDrillStep[]>([]);
const drillResult = shallowRef<AnalyticsExecuteResult | null>(null);
const drillLevel = ref<'group' | 'records'>('group');
const drillLoading = ref(false);
const drillNextField = ref<string | null>(null);

const drillView = computed<AnalyticsReportView | null>(() =>
  activeView.value
    ? {
        ...activeView.value,
        type: activeView.value.type === 'chart' ? 'chart' : 'summary',
        config: { ...activeView.value.config, dimensions: drillNextField.value ? [drillNextField.value] : [] },
      }
    : null,
);

function resetDrill() {
  drillPath.value = [];
  drillResult.value = null;
}

async function loadDrill() {
  drillLoading.value = true;
  try {
    const res = await drillReport(props.reportId, drillPath.value, props.runtimeFilters);
    if (res?.success) {
      drillResult.value = res.data;
      drillLevel.value = res.data.drill.level;
      drillNextField.value = res.data.drill.nextField;
    }
  } finally {
    drillLoading.value = false;
  }
}

function onDrill(step: AnalyticsDrillStep) {
  drillPath.value = [...drillPath.value, step];
  void loadDrill();
}

function drillTo(depth: number) {
  if (depth === 0) return resetDrill();
  drillPath.value = drillPath.value.slice(0, depth);
  void loadDrill();
}

function openRecord(row: Record<string, unknown>) {
  const id = row._id ? String(row._id) : '';
  const target = id ? resolveModuleRecordRoute(props.moduleKey, id) : null;
  if (target?.name) void router.push({ name: target.name, params: target.params });
  else if (target?.path) void router.push(target.path);
}

watch(
  () => props.result,
  () => resetDrill(),
);
</script>
