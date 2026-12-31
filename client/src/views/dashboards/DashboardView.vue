<template>
  <div class="flex h-full min-h-0 flex-col overflow-hidden bg-gray-50 dark:bg-gray-950">
    <header class="z-10 shrink-0 border-b border-gray-200 bg-white/90 backdrop-blur dark:border-gray-800 dark:bg-gray-900/90">
      <div class="flex flex-wrap items-center gap-2 px-3 py-2 sm:px-4">
        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-2">
            <h1 class="truncate text-lg font-semibold text-gray-900 dark:text-white">{{ dashboard?.name }}</h1>
            <span v-if="dashboard?.category === 'app'" class="shrink-0 rounded-md bg-indigo-50 px-2 py-0.5 text-xs font-medium text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300">
              {{ dashboard.appKey }}
            </span>
          </div>
        </div>
        <div class="ml-auto flex shrink-0 flex-wrap items-center justify-end gap-2">
          <DashboardDateRangeBar v-model="dateRange" compact />
          <div class="flex items-center gap-1.5">
            <template v-if="canEdit">
              <button v-if="!editMode" type="button" :class="secondaryBtn" @click="editMode = true">
                <PencilSquareIcon class="h-4 w-4" />
                {{ t('reports.editLayout') }}
              </button>
              <template v-else>
                <button type="button" :class="secondaryBtn" @click="pickerOpen = true">
                  <PlusIcon class="h-4 w-4" />
                  {{ t('reports.addWidgets') }}
                </button>
                <button type="button" :class="primaryBtn" :disabled="saving" @click="saveLayout">
                  {{ t('reports.done') }}
                </button>
              </template>
            </template>
            <button type="button" :class="iconBtn" :title="t('reports.refresh')" :disabled="executing" @click="loadData">
              <ArrowPathIcon :class="['h-5 w-5', executing ? 'animate-spin' : '']" />
            </button>
            <Menu as="div" class="relative">
              <MenuButton :class="iconBtn">
                <EllipsisVerticalIcon class="h-5 w-5" />
              </MenuButton>
              <MenuItems class="absolute right-0 z-20 mt-1 w-56 rounded-xl border border-gray-200 bg-white p-1 shadow-lg focus:outline-none dark:border-gray-700 dark:bg-gray-800">
                <MenuItem v-slot="{ active }">
                  <button type="button" :class="menuItem(active)" @click="duplicate">{{ t('reports.duplicateToMine') }}</button>
                </MenuItem>
                <MenuItem v-if="canEdit" v-slot="{ active }">
                  <button type="button" :class="menuItem(active)" @click="shareOpen = true">{{ t('reports.share') }}</button>
                </MenuItem>
              </MenuItems>
            </Menu>
          </div>
        </div>
      </div>
    </header>

    <main class="min-h-0 flex-1 overflow-y-auto px-3 py-3 sm:px-4">
      <ListPageSkeleton v-if="loading && !dashboard" />
      <div v-else-if="!tiles.length" class="mx-auto mt-16 max-w-sm text-center">
        <Squares2X2Icon class="mx-auto h-10 w-10 text-gray-300 dark:text-gray-600" />
        <p class="mt-3 text-sm text-gray-500 dark:text-gray-400">{{ t('reports.emptyDashboard') }}</p>
        <button v-if="canEdit" type="button" :class="[primaryBtn, 'mt-4']" @click="openPicker">
          <PlusIcon class="h-4 w-4" />
          {{ t('reports.addWidgets') }}
        </button>
      </div>
      <div v-else class="sm:px-2">
        <PlatformHomeGrid :items="gridItems" :edit-mode="editMode" @update:items="onGridChange">
          <template #cell="{ item }">
            <DashboardTile
              :tile="tileById.get(item.instanceId)!"
              :data="dataByTile.get(item.instanceId) || null"
              :loading="executing && !dataByTile.has(item.instanceId)"
              :can-edit="canEdit"
              :edit-mode="editMode"
              :theme-mode="themeMode"
              @open-report="openReport(item.instanceId)"
              @rename="renameTile(item.instanceId)"
              @remove="removeTile(item.instanceId)"
            />
          </template>
        </PlatformHomeGrid>
      </div>
    </main>

    <WidgetPickerDrawer
      :open="pickerOpen"
      :app-key="dashboard?.category === 'app' ? dashboard.appKey : null"
      :saving="saving"
      @close="pickerOpen = false"
      @add="onAddWidgets"
    />

    <TransitionRoot :show="shareOpen" as="template">
      <Dialog class="relative z-50" @close="shareOpen = false">
        <div class="fixed inset-0 bg-gray-900/40 backdrop-blur-sm" />
        <div class="fixed inset-0 flex items-center justify-center p-4">
          <DialogPanel v-if="dashboard" class="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl dark:bg-gray-900">
            <DashboardSharePanel
              v-model:visibility="share.visibility"
              v-model:shared-with="share.sharedWith"
              v-model:viewer-role-ids="share.viewerRoleIds"
              :category="dashboard.category"
              :app-key="dashboard.appKey"
            />
            <div class="mt-4 flex justify-end gap-2">
              <button type="button" class="rounded-lg px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800" @click="shareOpen = false">
                {{ t('actions.cancel') }}
              </button>
              <button type="button" :class="primaryBtn" :disabled="saving" @click="saveShare">{{ t('actions.save') }}</button>
            </div>
          </DialogPanel>
        </div>
      </Dialog>
    </TransitionRoot>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { Dialog, DialogPanel, Menu, MenuButton, MenuItem, MenuItems, TransitionRoot } from '@headlessui/vue';
import {
  ArrowPathIcon,
  EllipsisVerticalIcon,
  PencilSquareIcon,
  PlusIcon,
  Squares2X2Icon,
} from '@heroicons/vue/24/outline';
import PlatformHomeGrid from '@/components/platform/PlatformHomeGrid.vue';
import DashboardDateRangeBar from '@/components/analytics/DashboardDateRangeBar.vue';
import DashboardSharePanel from '@/components/analytics/DashboardSharePanel.vue';
import ListPageSkeleton from '@/components/common/ListPageSkeleton.vue';
import DashboardTile from '@/components/dashboards/DashboardTile.vue';
import WidgetPickerDrawer from '@/components/dashboards/WidgetPickerDrawer.vue';
import { useAnalyticsDashboards } from '@/composables/useAnalyticsDashboards';
import { useTabs } from '@/composables/useTabs';
import { useColorMode } from '@/composables/useColorMode';
import { useAuthStore } from '@/stores/authRegistry';
import { dateRangeToFilter, type AnalyticsDateRangeValue } from '@/utils/analyticsDateRange';
import { useNotifications } from '@/composables/useNotifications';
import type {
  AnalyticsDashboardTile,
  AnalyticsShareTarget,
  AnalyticsVisibility,
} from '@/types/analytics.types';
import type { PlatformHomeLayoutItem } from '@/types/platformHome.types';

const props = defineProps<{ id: string }>();

const { t } = useI18n();
const router = useRouter();
const authStore = useAuthStore();
const { activeTabId, updateTabTitle } = useTabs();
const { effectiveDark } = useColorMode();
const { error: notifyError } = useNotifications();
const {
  dashboard,
  tileData,
  loading,
  saving,
  executing,
  fetchDashboard,
  fetchTileData,
  addTiles,
  saveTiles,
  updateDashboard,
  duplicateToMine,
} = useAnalyticsDashboards();

const iconBtn = 'rounded-lg p-2 text-gray-500 hover:bg-gray-100 hover:text-gray-900 disabled:opacity-50 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-white';
const secondaryBtn = 'inline-flex items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200 dark:hover:bg-gray-800';
const primaryBtn = 'inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-50';
const menuItem = (active: boolean) => ['block w-full rounded-lg px-3 py-2 text-left text-sm text-gray-700 dark:text-gray-200', active ? 'bg-gray-100 dark:bg-gray-700' : ''];

const themeMode = computed(() => (effectiveDark.value ? 'dark' : 'light'));
const editMode = ref(false);
const pickerOpen = ref(false);
const shareOpen = ref(false);
const dateRange = ref<AnalyticsDateRangeValue>({ preset: 'last30days' });
const tiles = ref<AnalyticsDashboardTile[]>([]);
const share = reactive({
  visibility: 'private' as AnalyticsVisibility,
  sharedWith: [] as AnalyticsShareTarget[],
  viewerRoleIds: [] as string[],
});

const canEdit = computed(() => {
  const d = dashboard.value;
  if (!d) return false;
  if (authStore.isAdminLike) return true;
  const owner: unknown = d.ownerId;
  const ownerId = owner && typeof owner === 'object' && '_id' in owner ? owner._id : owner;
  return d.category !== 'app' && String(ownerId) === String(authStore.user?._id);
});

const tileById = computed(() => new Map(tiles.value.map((tile) => [tile._id, tile])));
const dataByTile = computed(() => new Map(tileData.value.map((entry) => [entry.tileId, entry])));
const gridItems = computed<PlatformHomeLayoutItem[]>(() =>
  tiles.value.map((tile) => ({ instanceId: tile._id, type: 'analytics', enabled: true, ...tile.layout })),
);

const globalFilters = computed(() => dateRangeToFilter(dateRange.value));

async function load() {
  editMode.value = false;
  const res = await fetchDashboard(props.id);
  if (!res?.success) {
    notifyError(res?.message || t('reports.loadFailed'));
    return;
  }
  tiles.value = dashboard.value?.tiles ? [...dashboard.value.tiles] : [];
  await loadData();
}

async function loadData() {
  if (tiles.value.length) await fetchTileData(props.id, globalFilters.value);
}

function onGridChange(items: PlatformHomeLayoutItem[]) {
  const layoutById = new Map(items.map((item) => [item.instanceId, item]));
  tiles.value = tiles.value.map((tile) => {
    const item = layoutById.get(tile._id);
    return item ? { ...tile, layout: { x: item.x, y: item.y, w: item.w, h: item.h } } : tile;
  });
}

async function saveLayout() {
  const res = await saveTiles(props.id, tiles.value);
  if (!res?.success) {
    notifyError(res?.message || t('reports.saveFailed'));
    return;
  }
  editMode.value = false;
}

function openPicker() {
  editMode.value = true;
  pickerOpen.value = true;
}

async function onAddWidgets(viewIds: string[]) {
  const res = await addTiles(props.id, viewIds);
  if (!res?.success) {
    notifyError(res?.message || t('reports.saveFailed'));
    return;
  }
  pickerOpen.value = false;
  tiles.value = dashboard.value?.tiles ? [...dashboard.value.tiles] : [];
  await loadData();
}

async function removeTile(tileId: string) {
  tiles.value = tiles.value.filter((tile) => tile._id !== tileId);
  await saveTiles(props.id, tiles.value);
}

async function renameTile(tileId: string) {
  const current = tileById.value.get(tileId);
  const name = window.prompt(t('reports.rename'), current?.titleOverride || dataByTile.value.get(tileId)?.view?.name || '');
  if (name === null) return;
  tiles.value = tiles.value.map((tile) => (tile._id === tileId ? { ...tile, titleOverride: name.trim() || null } : tile));
  await saveTiles(props.id, tiles.value);
}

function openReport(tileId: string) {
  const reportId = dataByTile.value.get(tileId)?.report?._id;
  if (reportId) void router.push({ name: 'analytics-report-detail', params: { id: reportId } });
}

async function duplicate() {
  const res = await duplicateToMine(props.id);
  if (res?.success) void router.push({ name: 'dashboard-view', params: { id: res.data._id } });
  else notifyError(res?.message || t('reports.saveFailed'));
}

watch(shareOpen, (open) => {
  if (!open || !dashboard.value) return;
  share.visibility = dashboard.value.visibility || 'private';
  share.sharedWith = dashboard.value.sharedWith || [];
  share.viewerRoleIds = dashboard.value.viewerRoleIds || [];
});

async function saveShare() {
  const res = await updateDashboard(props.id, {
    visibility: share.visibility,
    sharedWith: share.sharedWith,
    viewerRoleIds: share.viewerRoleIds,
  });
  if (res?.success) shareOpen.value = false;
  else notifyError(res?.message || t('reports.saveFailed'));
}

watch(dateRange, () => void loadData(), { deep: true });
watch(() => props.id, () => void load(), { immediate: true });
watch(
  () => dashboard.value?.name,
  (name) => {
    const trimmed = String(name || '').trim();
    if (!trimmed || !activeTabId.value) return;
    updateTabTitle(activeTabId.value, trimmed);
  },
  { immediate: true },
);
</script>
