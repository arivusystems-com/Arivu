<template>
  <article ref="rootRef" class="flex h-full min-h-0 flex-col rounded-2xl border border-gray-200 bg-white shadow-sm dark:border-gray-700 dark:bg-gray-900">
    <header
      :class="[
        'flex items-center justify-between gap-2 border-b border-gray-100 px-4 py-2.5 dark:border-gray-800',
        editMode ? 'platform-home-widget-drag-surface cursor-move' : '',
      ]"
    >
      <div class="min-w-0">
        <h3 class="truncate text-sm font-semibold text-gray-900 dark:text-white">{{ title }}</h3>
        <p v-if="data?.report" class="truncate text-xs text-gray-500 dark:text-gray-400">{{ data.report.name }}</p>
      </div>
      <Menu as="div" class="relative shrink-0">
        <MenuButton class="rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-600 dark:hover:bg-gray-800 dark:hover:text-gray-200">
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
    <div class="min-h-0 flex-1 p-3">
      <div v-if="!visible || loading" class="h-full animate-pulse rounded-xl bg-gray-100 dark:bg-gray-800" />
      <div v-else-if="!data || data.status !== 'ok' || !data.view" class="flex h-full flex-col items-center justify-center gap-1 text-center">
        <component :is="statusIcon" class="h-6 w-6 text-gray-300 dark:text-gray-600" />
        <p class="text-sm text-gray-500 dark:text-gray-400">{{ statusMessage }}</p>
      </div>
      <ReportViewRenderer
        v-else
        :view="data.view"
        :result="data.result || null"
        :theme-mode="themeMode"
        interactive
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

const title = computed(() => props.tile.titleOverride || props.data?.view?.name || t('reports.widget'));
const statusIcon = computed(() => {
  if (props.data?.status === 'no_access') return LockClosedIcon;
  if (props.data?.status === 'removed') return TrashIcon;
  return ExclamationTriangleIcon;
});
const statusMessage = computed(() => {
  if (props.data?.status === 'no_access') return t('reports.noAccess');
  if (props.data?.status === 'removed') return t('reports.sourceRemoved');
  return props.data?.message || t('analytics.chartError');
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
