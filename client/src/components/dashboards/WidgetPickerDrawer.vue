<template>
  <TransitionRoot :show="open" as="template">
    <Dialog class="relative z-50" @close="emit('close')">
      <TransitionChild
        as="template"
        enter="ease-out duration-200"
        enter-from="opacity-0"
        enter-to="opacity-100"
        leave="ease-in duration-150"
        leave-from="opacity-100"
        leave-to="opacity-0"
      >
        <div class="fixed inset-0 bg-gray-900/30" />
      </TransitionChild>
      <div class="fixed inset-y-0 right-0 flex max-w-full">
        <TransitionChild
          as="template"
          enter="transform transition ease-out duration-300"
          enter-from="translate-x-full"
          enter-to="translate-x-0"
          leave="transform transition ease-in duration-200"
          leave-from="translate-x-0"
          leave-to="translate-x-full"
        >
          <DialogPanel class="flex h-full w-screen max-w-md flex-col bg-white shadow-xl dark:bg-gray-900">
            <div class="border-b border-gray-200 px-5 py-4 dark:border-gray-700">
              <div class="flex items-center justify-between">
                <DialogTitle class="text-base font-semibold text-gray-900 dark:text-white">{{ t('reports.addWidgets') }}</DialogTitle>
                <button type="button" class="rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-600 dark:hover:bg-gray-800" @click="emit('close')">
                  <XMarkIcon class="h-5 w-5" />
                </button>
              </div>
              <p v-if="appKey" class="mt-1 text-xs text-gray-500 dark:text-gray-400">{{ t('reports.appOnlyWidgets', { app: appKey }) }}</p>
              <div class="relative mt-3">
                <MagnifyingGlassIcon class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
                <input
                  v-model="query"
                  type="search"
                  :placeholder="t('reports.searchReports')"
                  class="block w-full rounded-lg border border-gray-200 bg-white py-2 pl-9 pr-3 text-sm text-gray-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
                />
              </div>
            </div>

            <div class="flex-1 overflow-y-auto px-5 py-4">
              <div v-if="loading" class="space-y-3">
                <div v-for="n in 4" :key="n" class="h-20 animate-pulse rounded-xl bg-gray-100 dark:bg-gray-800" />
              </div>
              <p v-else-if="!viewCatalog.length" class="py-12 text-center text-sm text-gray-500 dark:text-gray-400">{{ t('reports.noWidgets') }}</p>
              <section v-for="report in viewCatalog" v-else :key="report._id" class="mb-4">
                <h3 class="mb-1.5 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
                  <span class="truncate">{{ report.name }}</span>
                  <span class="shrink-0 font-normal normal-case text-gray-400">· {{ report.primaryModule }}</span>
                </h3>
                <div class="grid grid-cols-2 gap-2">
                  <label
                    v-for="view in report.views"
                    :key="view._id"
                    :class="[
                      'flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm transition-colors',
                      selected.has(view._id)
                        ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:bg-indigo-500/10 dark:text-indigo-300'
                        : 'border-gray-200 text-gray-700 hover:bg-gray-50 dark:border-gray-700 dark:text-gray-200 dark:hover:bg-gray-800',
                    ]"
                  >
                    <input type="checkbox" class="sr-only" :checked="selected.has(view._id)" @change="toggle(view._id)" />
                    <span class="truncate">{{ view.name }}</span>
                  </label>
                </div>
              </section>
            </div>

            <div class="flex items-center justify-between border-t border-gray-200 px-5 py-3 dark:border-gray-700">
              <span class="text-sm text-gray-500 dark:text-gray-400">{{ t('reports.selectedCount', { count: selected.size }) }}</span>
              <button
                type="button"
                class="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                :disabled="!selected.size || saving"
                @click="emit('add', [...selected])"
              >
                {{ t('reports.add') }}
              </button>
            </div>
          </DialogPanel>
        </TransitionChild>
      </div>
    </Dialog>
  </TransitionRoot>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Dialog, DialogPanel, DialogTitle, TransitionChild, TransitionRoot } from '@headlessui/vue';
import { MagnifyingGlassIcon, XMarkIcon } from '@heroicons/vue/24/outline';
import { useAnalyticsReports } from '@/composables/useAnalyticsReports';

const props = defineProps<{ open: boolean; appKey?: string | null; saving?: boolean }>();
const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'add', viewIds: string[]): void;
}>();

const SEARCH_DEBOUNCE_MS = 250;

const { t } = useI18n();
const { viewCatalog, fetchViewCatalog } = useAnalyticsReports();
const query = ref('');
const loading = ref(false);
const selected = ref(new Set<string>());

async function load() {
  loading.value = true;
  try {
    await fetchViewCatalog({ appKey: props.appKey || undefined, q: query.value.trim() || undefined });
  } finally {
    loading.value = false;
  }
}

function toggle(id: string) {
  const next = new Set(selected.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  selected.value = next;
}

watch(
  () => props.open,
  (open) => {
    if (!open) return;
    selected.value = new Set();
    query.value = '';
    void load();
  },
);

let searchTimer: ReturnType<typeof setTimeout> | null = null;
watch(query, () => {
  if (!props.open) return;
  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = setTimeout(() => void load(), SEARCH_DEBOUNCE_MS);
});
</script>
