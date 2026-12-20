<template>
  <div
    v-if="bulkDeleteStore.hasBannerDelete"
    class="fixed bottom-4 left-4 right-4 z-[9000] flex justify-end pointer-events-none sm:left-auto sm:right-4 sm:max-w-md"
  >
    <div
      class="pointer-events-auto w-full overflow-hidden rounded-xl border bg-white shadow-lg dark:bg-gray-900"
      :class="bulkDeleteStore.operation === 'update' ? 'border-indigo-200 dark:border-indigo-800' : 'border-red-200 dark:border-red-800'"
    >
      <div class="px-4 py-3">
        <div class="flex items-start justify-between gap-3">
          <div class="min-w-0 flex-1">
            <p class="text-sm font-semibold text-gray-900 dark:text-white">
              {{ bannerTitle }}
            </p>
            <p class="mt-0.5 text-xs text-gray-600 dark:text-gray-400">
              {{ progressLabel }}
            </p>
          </div>
          <button
            type="button"
            class="shrink-0 rounded-lg px-2 py-1 text-xs font-semibold text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800"
            @click="requestCancel"
          >
            {{ t('common.bulkDeleteCancel') }}
          </button>
        </div>
        <div class="mt-3 h-2 overflow-hidden rounded-full bg-gray-200 dark:bg-gray-700">
          <div
            v-if="bulkDeleteStore.progressIndeterminate"
            class="bulk-delete-indeterminate-bar h-full w-1/3 rounded-full"
            :class="bulkDeleteStore.operation === 'update' ? 'bg-indigo-600' : 'bg-red-600'"
          />
          <div
            v-else
            class="h-full rounded-full transition-all duration-300 ease-out"
            :class="bulkDeleteStore.operation === 'update' ? 'bg-indigo-600' : 'bg-red-600'"
            :style="{ width: `${bulkDeleteStore.progressPercent}%` }"
          />
        </div>
        <p class="mt-2 text-[11px] text-gray-500 dark:text-gray-400">
          {{ t(backgroundHintKey) }}
        </p>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { useBulkDeleteProgressStore } from '@/stores/bulkDeleteProgress';

import { confirmAction } from '@/composables/useConfirmAction';
import { formatNumber } from '@/utils/localeFormat';
const { t } = useI18n();
const bulkDeleteStore = useBulkDeleteProgressStore();

const bannerTitle = computed(() =>
  bulkDeleteStore.operation === 'update'
    ? t('common.bulkUpdateBannerTitle')
    : t('common.bulkDeleteBannerTitle')
);

const progressLabel = computed(() => {
  const processed = formatNumber(Number(bulkDeleteStore.processed || 0));
  const total = formatNumber(Number(bulkDeleteStore.total || 0));
  if (bulkDeleteStore.operation === 'update') {
    return t('common.bulkUpdateProgressUpdating', { processed, total });
  }
  if (bulkDeleteStore.phase === 'resolving') {
    return t('common.bulkDeleteProgressResolving', { processed, total });
  }
  return t('common.bulkDeleteProgressDeleting', { processed, total });
});

const leaveConfirmKey = computed(() =>
  bulkDeleteStore.operation === 'update'
    ? 'common.bulkUpdateLeaveConfirm'
    : 'common.bulkDeleteLeaveConfirm'
);

const backgroundHintKey = computed(() =>
  bulkDeleteStore.operation === 'update'
    ? 'common.bulkUpdateBackgroundHint'
    : 'common.bulkDeleteBackgroundHint'
);

async function requestCancel() {
  if (await confirmAction(t(leaveConfirmKey.value))) {
    bulkDeleteStore.requestCancel();
  }
}
</script>

<style scoped>
@keyframes bulk-delete-indeterminate {
  0% {
    transform: translateX(-120%);
  }
  100% {
    transform: translateX(320%);
  }
}

.bulk-delete-indeterminate-bar {
  animation: bulk-delete-indeterminate 1.2s cubic-bezier(0.4, 0, 0.2, 1) infinite;
}

@media (prefers-reduced-motion: reduce) {
  .bulk-delete-indeterminate-bar {
    animation: none;
    width: 40%;
    margin-inline: auto;
    opacity: 0.7;
  }
}
</style>
