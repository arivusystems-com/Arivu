<template>
  <article
    ref="rootRef"
    class="group flex h-full min-h-0 flex-col rounded-2xl border border-gray-200 bg-white shadow-sm dark:border-gray-700 dark:bg-gray-900"
    :class="isKpi ? 'transition-shadow hover:shadow-md' : ''"
  >
    <header
      :class="[
        'flex items-center justify-between gap-2',
        isKpi ? 'px-5 pt-4' : 'border-b border-gray-100 px-4 py-2.5 dark:border-gray-800',
        editMode ? 'platform-home-widget-drag-surface cursor-move' : '',
      ]"
    >
      <div class="flex min-w-0 items-center gap-2">
        <span
          v-if="isKpi && kpiIcon"
          class="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ring-1 ring-inset ring-black/5"
          :class="kpiIconBadgeClass"
        >
          <component :is="kpiIcon" class="h-4 w-4" />
        </span>
        <div class="min-w-0">
          <h3
            class="truncate"
            :class="isKpi ? 'text-[13px] font-medium text-gray-500 dark:text-gray-400' : 'text-sm font-semibold text-gray-900 dark:text-white'"
          >
            {{ title }}
          </h3>
          <p v-if="data?.report && !isKpi" class="truncate text-xs text-gray-500 dark:text-gray-400">{{ data.report.name }}</p>
        </div>
      </div>
      <Menu as="div" class="relative shrink-0">
        <MenuButton
          class="rounded-lg p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-600 dark:hover:bg-gray-800 dark:hover:text-gray-200"
          :class="isKpi && !editMode ? 'opacity-0 focus:opacity-100 group-hover:opacity-100' : ''"
        >
          <EllipsisHorizontalIcon class="h-5 w-5" />
        </MenuButton>
        <MenuItems class="absolute right-0 z-20 mt-1 w-44 rounded-xl border border-gray-200 bg-white p-1 shadow-lg focus:outline-none dark:border-gray-700 dark:bg-gray-800">
          <MenuItem v-if="data?.report" v-slot="{ active }">
            <button type="button" :class="itemClass(active)" @click="emit('open-report')">{{ t('reports.openReport') }}</button>
          </MenuItem>
          <MenuItem v-if="canEdit" v-slot="{ active }">
            <button type="button" :class="itemClass(active)" @click="emit('rename')">{{ t('reports.rename') }}</button>
          </MenuItem>
          <MenuItem v-if="canEdit" v-slot="{ active }">
            <button type="button" :class="[itemClass(active), '!text-red-600 dark:!text-red-400']" @click="emit('remove')">{{ t('reports.removeWidget') }}</button>
          </MenuItem>
        </MenuItems>
      </Menu>
    </header>
    <div class="flex min-h-0 flex-1 flex-col" :class="isKpi ? 'px-5 pb-4 pt-2' : 'p-3'">
      <div v-if="data?.tabs?.length" class="mb-2 flex flex-wrap gap-1.5">
        <button
          v-for="(tab, index) in tabEntries"
          :key="tab.view._id"
          type="button"
          class="rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors"
          :class="
            activeTab === index
              ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:border-indigo-400 dark:bg-indigo-500/15 dark:text-indigo-300'
              : 'border-gray-200 text-gray-600 hover:bg-gray-50 dark:border-gray-700 dark:text-gray-300 dark:hover:bg-gray-800'
          "
          @click="activeTab = index"
        >
          {{ tab.view.name }}
        </button>
      </div>
      <div v-if="!visible || loading" class="h-full animate-pulse rounded-xl bg-gray-100 dark:bg-gray-800" />
      <div v-else-if="!active || active.status !== 'ok'" class="flex h-full flex-col items-center justify-center gap-1 text-center">
        <component :is="statusIcon" class="h-6 w-6 text-gray-300 dark:text-gray-600" />
        <p class="text-sm text-gray-500 dark:text-gray-400">{{ statusMessage }}</p>
      </div>
      <ReportViewRenderer
        v-else
        :key="active.view._id"
        :view="active.view"
        :result="active.result || null"
        :theme-mode="themeMode"
        interactive
        embedded
        @drill="emit('open-report')"
      />
    </div>
  </article>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Menu, MenuButton, MenuItem, MenuItems } from '@headlessui/vue';
import { EllipsisHorizontalIcon, ExclamationTriangleIcon, LockClosedIcon, TrashIcon } from '@heroicons/vue/24/outline';
import ReportViewRenderer from '@/components/reports/ReportViewRenderer.vue';
import { STAT_ICON_BADGE, STAT_ICON_MAP } from '@/components/analytics/AnalyticsStatWidget.vue';
import type { AnalyticsDashboardTile, AnalyticsTileData } from '@/types/analytics.types';
import type { AnalyticsChartThemeMode } from '@/platform/analytics/echarts/analyticsChartTheme';

const props = defineProps<{
  tile: AnalyticsDashboardTile;
  data: AnalyticsTileData | null;
  loading: boolean;
  canEdit: boolean;
  editMode: boolean;
  themeMode: AnalyticsChartThemeMode;
}>();

const emit = defineEmits<{
  (e: 'open-report'): void;
  (e: 'rename'): void;
  (e: 'remove'): void;
}>();

const { t } = useI18n();
const rootRef = ref<HTMLElement | null>(null);
const visible = ref(false);
let observer: IntersectionObserver | null = null;

const activeTab = ref(0);
const tabEntries = computed(() => {
  const data = props.data;
  if (!data?.view) return [];
  return [{ view: data.view, status: data.status, result: data.result, message: data.message }, ...(data.tabs || [])];
});
const active = computed(() => tabEntries.value[activeTab.value] || tabEntries.value[0] || null);

const isKpi = computed(() => !props.data?.tabs?.length && (active.value?.view?.type ?? props.data?.view?.type) === 'kpi');
const kpiDisplay = computed(() => (active.value?.view ?? props.data?.view)?.config?.display);
const kpiIcon = computed(() => (kpiDisplay.value?.icon ? STAT_ICON_MAP[kpiDisplay.value.icon] : null));
const kpiIconBadgeClass = computed(() => STAT_ICON_BADGE[kpiDisplay.value?.accent || 'primary']);
const title = computed(() => props.tile.titleOverride || props.data?.view?.name || t('reports.widget'));
const statusIcon = computed(() => {
  const status = active.value?.status ?? props.data?.status;
  if (status === 'no_access') return LockClosedIcon;
  if (status === 'removed') return TrashIcon;
  return ExclamationTriangleIcon;
});
const statusMessage = computed(() => {
  const status = active.value?.status ?? props.data?.status;
  if (status === 'no_access') return t('reports.noAccess');
  if (status === 'removed') return t('reports.sourceRemoved');
  return active.value?.message || props.data?.message || t('analytics.chartError');
});

function itemClass(active: boolean) {
  return ['block w-full rounded-lg px-3 py-2 text-left text-sm text-gray-700 dark:text-gray-200', active ? 'bg-gray-100 dark:bg-gray-700' : ''];
}

onMounted(() => {
  if (!rootRef.value || typeof IntersectionObserver === 'undefined') {
    visible.value = true;
    return;
  }
  observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        visible.value = true;
        observer?.disconnect();
      }
    },
    { rootMargin: '200px' },
  );
  observer.observe(rootRef.value);
});

onBeforeUnmount(() => observer?.disconnect());
</script>
