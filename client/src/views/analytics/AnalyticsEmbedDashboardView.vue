<template>
  <div class="min-h-screen bg-neutral-50 px-4 py-6 dark:bg-neutral-950">
    <div v-if="loading" class="py-16 text-center text-sm text-neutral-500">{{ t('states.loading') }}</div>
    <div v-else-if="error" class="py-16 text-center text-sm text-red-600">{{ error }}</div>
    <div v-else-if="dashboard" class="mx-auto max-w-7xl space-y-4">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h1 class="text-xl font-semibold text-neutral-900 dark:text-white">{{ dashboard.name }}</h1>
        <DashboardDateRangeBar v-model="dateRange" @update:model-value="refresh" />
      </div>
      <div class="grid auto-rows-[80px] grid-cols-6 gap-3 lg:grid-cols-12">
        <div
          v-for="tile in tiles"
          :key="tile._id"
          class="min-h-0"
          :style="{ gridColumn: `span ${Math.min(tile.layout.w, 12)}`, gridRow: `span ${tile.layout.h}` }"
        >
          <DashboardTile
            :tile="tile"
            :data="dataByTile.get(tile._id) || null"
            :loading="executing"
            :can-edit="false"
            :edit-mode="false"
            :theme-mode="themeMode"
          />
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { useI18n } from 'vue-i18n';
import DashboardDateRangeBar from '@/components/analytics/DashboardDateRangeBar.vue';
import DashboardTile from '@/components/dashboards/DashboardTile.vue';
import { useAnalyticsEmbed } from '@/composables/useAnalyticsEmbed';
import { useColorMode } from '@/composables/useColorMode';
import { resolveDateRange, type AnalyticsDateRangeValue } from '@/utils/analyticsDateRange';

const { t } = useI18n();
const route = useRoute();
const { effectiveDark } = useColorMode();
const { dashboard, executePayload, loading, executing, fetchEmbedDashboard, executeEmbedDashboard } = useAnalyticsEmbed();

const error = ref('');
const dateRange = ref<AnalyticsDateRangeValue>({ preset: 'last30days' });
const themeMode = computed(() => (effectiveDark.value ? 'dark' : 'light'));
const tiles = computed(() =>
  [...(dashboard.value?.tiles || [])].sort((a, b) => a.layout.y - b.layout.y || a.layout.x - b.layout.x),
);
const dataByTile = computed(() => new Map((executePayload.value?.tiles || []).map((entry) => [entry.tileId, entry])));

async function refresh() {
  const token = String(route.query.token || '');
  if (!token) return;
  await executeEmbedDashboard(token, { variables: { dateRange: resolveDateRange(dateRange.value) } });
}

onMounted(async () => {
  const token = String(route.query.token || '');
  if (!token) {
    error.value = t('analytics.embedMissingToken');
    return;
  }
  const meta = await fetchEmbedDashboard(token);
  if (!meta?.success) {
    error.value = meta?.message || t('analytics.embedInvalidToken');
    return;
  }
  await refresh();
});
</script>
