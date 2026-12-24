<template>
  <section v-if="dashboard" class="space-y-4 rounded-xl border border-neutral-200 p-4 dark:border-neutral-700">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 class="text-lg font-semibold text-neutral-900 dark:text-white">{{ dashboard.name }}</h2>
        <p class="text-sm text-neutral-500">{{ t('analytics.dashboardEmbedDescription') }}</p>
      </div>
      <router-link
        :to="{ name: 'dashboard-view', params: { id: dashboard._id } }"
        class="text-sm font-medium text-primary-600 hover:underline"
      >
        {{ t('analytics.dashboardOpenFull') }}
      </router-link>
    </div>

    <DashboardDateRangeBar v-model="dateRange" @update:model-value="refresh" />

    <div class="grid auto-rows-[80px] grid-cols-6 gap-3 lg:grid-cols-12">
      <div
        v-for="tile in tiles"
        :key="tile._id"
        class="col-span-6 min-h-0"
        :style="{ gridColumn: `span ${Math.min(tile.layout.w, 12)}`, gridRow: `span ${tile.layout.h}` }"
      >
        <DashboardTile
          :tile="tile"
          :data="dataByTile.get(tile._id) || null"
          :loading="executing"
          :can-edit="false"
          :edit-mode="false"
          :theme-mode="themeMode"
          @open-report="openReport(tile._id)"
        />
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import DashboardDateRangeBar from '@/components/analytics/DashboardDateRangeBar.vue';
import DashboardTile from '@/components/dashboards/DashboardTile.vue';
import { useAnalyticsDashboards } from '@/composables/useAnalyticsDashboards';
import { useColorMode } from '@/composables/useColorMode';
import { dateRangeToFilter, type AnalyticsDateRangeValue } from '@/utils/analyticsDateRange';

const props = defineProps<{ appKey: string }>();

const { t } = useI18n();
const router = useRouter();
const { effectiveDark } = useColorMode();
const { dashboard, tileData, executing, fetchDefaultDashboard, fetchTileData } = useAnalyticsDashboards();

const dateRange = ref<AnalyticsDateRangeValue>({ preset: 'last30days' });
const themeMode = computed(() => (effectiveDark.value ? 'dark' : 'light'));
const tiles = computed(() =>
  [...(dashboard.value?.tiles || [])].sort((a, b) => a.layout.y - b.layout.y || a.layout.x - b.layout.x),
);
const dataByTile = computed(() => new Map(tileData.value.map((entry) => [entry.tileId, entry])));

async function refresh() {
  if (dashboard.value?._id && tiles.value.length) {
    await fetchTileData(String(dashboard.value._id), dateRangeToFilter(dateRange.value));
  }
}

function openReport(tileId: string) {
  const reportId = dataByTile.value.get(tileId)?.report?._id;
  if (reportId) void router.push({ name: 'analytics-report-detail', params: { id: reportId } });
}

watch(
  () => props.appKey,
  async (appKey) => {
    const res = await fetchDefaultDashboard(appKey);
    if (res?.success) await refresh();
  },
  { immediate: true },
);
</script>
