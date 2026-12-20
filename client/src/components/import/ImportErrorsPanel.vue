<template>
  <div :class="fillHeight ? 'flex h-full min-h-0 flex-col gap-3' : 'space-y-3'">
    <div class="relative shrink-0">
      <MagnifyingGlassIcon class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
      <input
        type="search"
        class="w-full rounded-lg border border-gray-300 bg-white py-2 pl-9 pr-3 text-sm text-gray-900 placeholder:text-gray-400 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
        :placeholder="t('import.importDetailErrorsSearchPlaceholder')"
        :value="search"
        @input="$emit('update:search', $event.target.value)"
      >
    </div>

    <p
      v-if="incomplete"
      class="shrink-0 text-xs text-amber-600 dark:text-amber-400"
    >
      {{ t('import.importDetailErrorsIncomplete', { stored: storedTotal, failed: failedTotal }) }}
    </p>

    <div v-if="loading" class="flex shrink-0 items-center justify-center py-8">
      <div class="h-8 w-8 animate-spin rounded-full border-b-2 border-indigo-600" />
    </div>

    <div
      v-else-if="errors.length > 0"
      class="space-y-2 overflow-y-auto"
      :class="fillHeight ? 'min-h-0 flex-1' : 'max-h-96'"
    >
      <div
        v-for="(error, index) in errors"
        :key="`${error.row}-${index}`"
        class="rounded-lg border border-red-200 bg-red-50 p-3 dark:border-red-800 dark:bg-red-900/20"
      >
        <div class="flex items-start gap-2">
          <XCircleIcon class="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400" />
          <div class="min-w-0 flex-1">
            <div class="text-xs font-medium text-red-800 dark:text-red-200">
              {{ t('import.importDetailRowLabel', { row: error.row }) }}
            </div>
            <div class="mt-0.5 whitespace-pre-wrap break-words text-xs text-red-700 dark:text-red-300">
              {{ error.error }}
            </div>
          </div>
        </div>
      </div>
    </div>

    <div
      v-else
      class="shrink-0 py-6 text-center text-sm text-gray-500 dark:text-gray-400"
    >
      {{ search.trim()
        ? t('import.importDetailErrorsNoMatch')
        : t('import.importDetailNoErrorDetailsAvailable') }}
    </div>

    <div
      v-if="!loading && pagination.totalPages > 1"
      class="flex shrink-0 items-center justify-between border-t border-gray-200 pt-3 dark:border-gray-700"
    >
      <p class="text-xs text-gray-500 dark:text-gray-400">
        {{ t('import.importDetailErrorsPagination', {
          from: pageFrom,
          to: pageTo,
          total: pagination.total,
        }) }}
      </p>
      <div class="flex items-center gap-2">
        <button
          type="button"
          class="rounded border border-gray-300 px-3 py-1 text-xs font-medium disabled:opacity-50 dark:border-gray-600"
          :disabled="pagination.currentPage <= 1"
          @click="$emit('page', pagination.currentPage - 1)"
        >
          {{ t('actions.previous') }}
        </button>
        <span class="text-xs text-gray-600 dark:text-gray-400">
          {{ pagination.currentPage }} / {{ pagination.totalPages }}
        </span>
        <button
          type="button"
          class="rounded border border-gray-300 px-3 py-1 text-xs font-medium disabled:opacity-50 dark:border-gray-600"
          :disabled="pagination.currentPage >= pagination.totalPages"
          @click="$emit('page', pagination.currentPage + 1)"
        >
          {{ t('actions.next') }}
        </button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { useI18n } from 'vue-i18n';
import { MagnifyingGlassIcon, XCircleIcon } from '@heroicons/vue/24/outline';

const { t } = useI18n();

defineProps({
  errors: {
    type: Array,
    default: () => [],
  },
  loading: {
    type: Boolean,
    default: false,
  },
  search: {
    type: String,
    default: '',
  },
  pagination: {
    type: Object,
    required: true,
  },
  pageFrom: {
    type: Number,
    default: 0,
  },
  pageTo: {
    type: Number,
    default: 0,
  },
  incomplete: {
    type: Boolean,
    default: false,
  },
  failedTotal: {
    type: Number,
    default: 0,
  },
  storedTotal: {
    type: Number,
    default: 0,
  },
  fillHeight: {
    type: Boolean,
    default: false,
  },
});

defineEmits(['update:search', 'page']);
</script>
