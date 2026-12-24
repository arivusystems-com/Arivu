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
          <DialogPanel as="form" class="w-full max-w-md space-y-4 rounded-2xl bg-white p-6 shadow-xl dark:bg-gray-900" @submit.prevent="submit">
            <DialogTitle class="text-base font-semibold text-gray-900 dark:text-white">{{ t('reports.newDashboard') }}</DialogTitle>

            <label class="block text-sm font-medium text-gray-700 dark:text-gray-300">
              {{ t('reports.dashboardName') }}
              <input
                v-model="name"
                type="text"
                required
                maxlength="120"
                class="mt-1 block w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
              />
            </label>

            <RadioGroup v-if="isAdmin" v-model="category">
              <RadioGroupLabel class="text-sm font-medium text-gray-700 dark:text-gray-300">{{ t('reports.dashboardType') }}</RadioGroupLabel>
              <div class="mt-1 grid grid-cols-2 gap-2">
                <RadioGroupOption v-for="option in typeOptions" :key="option.value" v-slot="{ checked }" :value="option.value">
                  <div
                    :class="[
                      'cursor-pointer rounded-lg border px-3 py-2.5',
                      checked ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-500/10' : 'border-gray-200 hover:bg-gray-50 dark:border-gray-700 dark:hover:bg-gray-800',
                    ]"
                  >
                    <p class="text-sm font-medium text-gray-900 dark:text-white">{{ option.label }}</p>
                    <p class="text-xs text-gray-500 dark:text-gray-400">{{ option.hint }}</p>
                  </div>
                </RadioGroupOption>
              </div>
            </RadioGroup>

            <div v-if="category === 'app'">
              <span class="text-sm font-medium text-gray-700 dark:text-gray-300">{{ t('reports.app') }}</span>
              <HeadlessSelect v-model="appKey" class="mt-1" :options="appOptions" :placeholder="t('reports.selectApp')" />
            </div>

            <p v-if="error" class="text-sm text-red-600 dark:text-red-400">{{ error }}</p>

            <div class="flex justify-end gap-2 pt-2">
              <button type="button" class="rounded-lg px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-800" @click="emit('close')">
                {{ t('actions.cancel') }}
              </button>
              <button
                type="submit"
                class="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                :disabled="saving || !name.trim() || (category === 'app' && !appKey)"
              >
                {{ t('actions.create') }}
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
  RadioGroupLabel,
  RadioGroupOption,
  TransitionChild,
  TransitionRoot,
} from '@headlessui/vue';
import HeadlessSelect from '@/components/ui/HeadlessSelect.vue';
import { useAnalyticsDashboards } from '@/composables/useAnalyticsDashboards';
import { useAnalyticsReports } from '@/composables/useAnalyticsReports';
import { useAuthStore } from '@/stores/authRegistry';

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'created', id: string): void;
}>();

const { t } = useI18n();
const authStore = useAuthStore();
const { createDashboard, saving } = useAnalyticsDashboards();
const { catalogModules, fetchCatalog } = useAnalyticsReports();

const name = ref('');
const category = ref<'personal' | 'app'>('personal');
const appKey = ref<string | null>(null);
const error = ref('');

const isAdmin = computed(() => Boolean(authStore.isAdminLike));
const typeOptions = computed(() => [
  { value: 'personal', label: t('reports.customDashboard'), hint: t('reports.customDashboardHint') },
  { value: 'app', label: t('reports.appDashboard'), hint: t('reports.appDashboardHint') },
]);
const appOptions = computed(() =>
  [...new Set(catalogModules.value.map((mod) => mod.appKey))].sort().map((key) => ({ value: key, label: key })),
);

watch(
  () => props.open,
  (open) => {
    if (!open) return;
    name.value = '';
    category.value = 'personal';
    appKey.value = null;
    error.value = '';
    if (isAdmin.value && !catalogModules.value.length) void fetchCatalog();
  },
);

async function submit() {
  error.value = '';
  const res = await createDashboard({
    name: name.value.trim(),
    category: category.value,
    appKey: category.value === 'app' ? appKey.value : null,
  });
  if (!res?.success) {
    error.value = res?.message || t('reports.saveFailed');
    return;
  }
  emit('created', res.data._id);
}
</script>
