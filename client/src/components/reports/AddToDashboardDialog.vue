<template>
  <TransitionRoot :show="open" as="template">
    <Dialog class="relative z-50" @close="close">
      <TransitionChild
        as="template"
        enter="ease-out duration-200"
        enter-from="opacity-0"
        enter-to="opacity-100"
        leave="ease-in duration-150"
        leave-from="opacity-100"
        leave-to="opacity-0"
      >
        <div class="fixed inset-0 bg-gray-900/40 backdrop-blur-sm" />
      </TransitionChild>
      <div class="fixed inset-0 flex items-center justify-center p-4">
        <TransitionChild
          as="template"
          enter="ease-out duration-200"
          enter-from="opacity-0 scale-95"
          enter-to="opacity-100 scale-100"
          leave="ease-in duration-150"
          leave-from="opacity-100 scale-100"
          leave-to="opacity-0 scale-95"
        >
          <DialogPanel class="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl dark:bg-gray-900">
            <DialogTitle class="text-base font-semibold text-gray-900 dark:text-white">
              {{ t('reports.addToDashboard') }}
            </DialogTitle>
            <p class="mt-1 text-sm text-gray-500 dark:text-gray-400">{{ view?.name }}</p>

            <RadioGroup v-model="selectedId" class="mt-4 max-h-72 space-y-1.5 overflow-y-auto">
              <RadioGroupOption
                v-for="dash in dashboardOptions"
                :key="dash._id"
                v-slot="{ checked }"
                :value="dash._id"
                :disabled="Boolean(dash.blockedReason)"
              >
                <div
                  :class="[
                    'flex items-center justify-between rounded-lg border px-3 py-2.5 text-sm',
                    dash.blockedReason
                      ? 'cursor-not-allowed border-gray-200 text-gray-400 opacity-60 dark:border-gray-700 dark:text-gray-500'
                      : checked
                        ? 'cursor-pointer border-indigo-500 bg-indigo-50 text-indigo-700 dark:bg-indigo-500/10 dark:text-indigo-300'
                        : 'cursor-pointer border-gray-200 text-gray-700 hover:bg-gray-50 dark:border-gray-700 dark:text-gray-200 dark:hover:bg-gray-800',
                  ]"
                  :title="dash.blockedReason"
                >
                  <div class="min-w-0">
                    <p class="truncate font-medium">{{ dash.name }}</p>
                    <p v-if="dash.blockedReason" class="truncate text-[11px]">{{ dash.blockedReason }}</p>
                  </div>
                  <span v-if="dash.category === 'app'" class="ml-2 shrink-0 rounded bg-gray-100 px-1.5 py-0.5 text-[11px] text-gray-500 dark:bg-gray-800 dark:text-gray-400">
                    {{ dash.appKey || t('reports.appDashboard') }}
                  </span>
                </div>
              </RadioGroupOption>
              <RadioGroupOption v-slot="{ checked }" value="__new">
                <div
                  :class="[
                    'flex cursor-pointer items-center gap-2 rounded-lg border border-dashed px-3 py-2.5 text-sm',
                    checked ? 'border-indigo-500 text-indigo-700 dark:text-indigo-300' : 'border-gray-300 text-gray-600 dark:border-gray-600 dark:text-gray-300',
                  ]"
                >
                  <PlusIcon class="h-4 w-4" />
                  {{ t('reports.newDashboard') }}
                </div>
              </RadioGroupOption>
            </RadioGroup>

            <input
              v-if="selectedId === '__new'"
              v-model="newName"
              type="text"
              maxlength="120"
              :placeholder="t('reports.dashboardName')"
              class="mt-3 block w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
            />
            <p v-if="error" class="mt-3 text-sm text-red-600 dark:text-red-400">{{ error }}</p>

            <div class="mt-6 flex justify-end gap-2">
              <button type="button" class="rounded-lg px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800" @click="close">
                {{ t('actions.cancel') }}
              </button>
              <button
                type="button"
                class="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                :disabled="!canSubmit || saving"
                @click="submit"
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
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  Dialog,
  DialogPanel,
  DialogTitle,
  RadioGroup,
  RadioGroupOption,
  TransitionChild,
  TransitionRoot,
} from '@headlessui/vue';
import { PlusIcon } from '@heroicons/vue/24/outline';
import { useAnalyticsDashboards } from '@/composables/useAnalyticsDashboards';
import type { AnalyticsReportView } from '@/types/analytics.types';

const props = defineProps<{ open: boolean; view: AnalyticsReportView | null }>();
const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'added', dashboardId: string): void;
}>();

const { t } = useI18n();
const { dashboards, fetchDashboards, createDashboard, addTiles, saving } = useAnalyticsDashboards();
const selectedId = ref<string>('');
const newName = ref('');
const error = ref('');

const dashboardOptions = computed(() => {
  const viewApp = String(props.view?.appKey || '').toUpperCase();
  return dashboards.value
    .map((dash) => {
      let blockedReason = '';
      if (dash.canEdit === false) blockedReason = t('reports.dashboardReadOnly');
      else if (dash.category === 'app' && String(dash.appKey || '').toUpperCase() !== viewApp) {
        blockedReason = t('reports.dashboardAppMismatch');
      }
      return { ...dash, blockedReason };
    })
    .sort((a, b) => Number(Boolean(a.blockedReason)) - Number(Boolean(b.blockedReason)));
});

const canSubmit = computed(() => {
  if (selectedId.value === '__new') return newName.value.trim().length > 0;
  return dashboardOptions.value.some((d) => d._id === selectedId.value && !d.blockedReason);
});

watch(
  () => props.open,
  async (open) => {
    if (!open) return;
    selectedId.value = '';
    newName.value = '';
    error.value = '';
    await fetchDashboards({ limit: 200 });
  },
);

function close() {
  emit('close');
}

async function submit() {
  if (!props.view) return;
  error.value = '';
  let dashboardId = selectedId.value;
  if (dashboardId === '__new') {
    const created = await createDashboard({ name: newName.value.trim(), category: 'personal' });
    if (!created?.success) {
      error.value = created?.message || t('reports.saveFailed');
      return;
    }
    dashboardId = created.data._id;
  }
  const res = await addTiles(dashboardId, [props.view._id]);
  if (!res?.success) {
    error.value = res?.message || t('reports.saveFailed');
    return;
  }
  emit('added', dashboardId);
  close();
}
</script>
