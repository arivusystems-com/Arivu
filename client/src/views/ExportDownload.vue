<template>
  <div class="mx-auto w-full max-w-lg p-6">
    <div class="rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-6 space-y-4">
      <h1 class="text-lg font-semibold text-gray-900 dark:text-gray-100">{{ t('common.exportPageTitle') }}</h1>

      <p v-if="loading" class="text-sm text-gray-500">{{ t('common.exportPreparing') }}</p>

      <template v-else-if="job">
        <p class="text-sm text-gray-700 dark:text-gray-300 break-all">{{ job.fileName }}</p>

        <div v-if="isActive" class="space-y-2">
          <p class="text-sm text-gray-500">{{ t('common.exportPreparing') }}</p>
          <div class="h-2 w-full rounded bg-gray-100 dark:bg-gray-700 overflow-hidden">
            <div class="h-2 bg-indigo-600 transition-all" :style="{ width: `${progress}%` }" />
          </div>
          <p class="text-xs text-gray-500">{{ job.processed.toLocaleString() }} / {{ job.total.toLocaleString() }}</p>
        </div>

        <div v-else-if="job.status === 'completed'" class="space-y-3">
          <p class="text-sm text-gray-500">{{ t('common.exportReady') }}</p>
          <button
            type="button"
            class="bg-indigo-600 hover:bg-indigo-700 text-white px-4 py-2 rounded-lg font-medium transition-colors disabled:opacity-50"
            :disabled="downloading"
            @click="download"
          >{{ t('common.exportDownload') }}</button>
        </div>

        <p v-else-if="job.status === 'expired'" class="text-sm text-amber-600">{{ t('common.exportExpired') }}</p>
        <p v-else class="text-sm text-red-600">{{ job.error || t('common.exportFailed') }}</p>
      </template>

      <p v-else class="text-sm text-red-600">{{ t('common.exportNotFound') }}</p>
    </div>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { useNotifications } from '@/composables/useNotifications';
import { downloadExportJobFile, getExportJob } from '@/utils/moduleCsvExport';

const POLL_MS = 3000;

const { t } = useI18n();
const route = useRoute();
const notifications = useNotifications();

const job = ref(null);
const loading = ref(true);
const downloading = ref(false);
let timer = null;

const isActive = computed(() => ['queued', 'processing'].includes(job.value?.status));
const progress = computed(() => {
  const total = job.value?.total || 0;
  return total > 0 ? Math.min(100, Math.round((job.value.processed / total) * 100)) : 0;
});

async function download() {
  downloading.value = true;
  try {
    await downloadExportJobFile(route.params.id);
  } catch (error) {
    notifications.error(error?.message || t('common.exportFailed'));
  } finally {
    downloading.value = false;
  }
}

async function refresh() {
  try {
    job.value = await getExportJob(route.params.id);
  } catch {
    job.value = null;
  } finally {
    loading.value = false;
  }
  if (isActive.value) {
    timer = setTimeout(refresh, POLL_MS);
  }
}

onMounted(refresh);
onBeforeUnmount(() => clearTimeout(timer));
</script>
