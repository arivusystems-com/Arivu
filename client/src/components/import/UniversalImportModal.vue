<template>
  <Teleport to="body">
    <div
      v-if="!selectedModule"
      class="fixed inset-0 z-[9999] flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="import-module-title"
      @keydown.escape="$emit('close')"
    >
      <div
        class="flex max-h-[min(92vh,640px)] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-2xl dark:border-gray-700 dark:bg-gray-900"
        @click.stop
      >
        <div class="border-b border-gray-100 px-5 py-4 dark:border-gray-800 sm:px-6">
          <div class="flex items-start justify-between gap-3">
            <div class="min-w-0 flex-1">
              <p class="text-xs font-medium text-gray-500 dark:text-gray-400">
                {{ t('import.importWizardProgressStep', { current: 1, total: 5 }) }}
              </p>
              <h2 id="import-module-title" class="text-lg font-semibold text-gray-900 dark:text-white">
                {{ t('import.universalImportModalImportData') }}
              </h2>
              <p class="mt-0.5 text-sm text-gray-500 dark:text-gray-400">
                {{ t('import.universalImportModalStepHint') }}
              </p>
            </div>
            <button
              type="button"
              class="shrink-0 rounded-lg p-1.5 text-gray-500 hover:bg-gray-100 hover:text-gray-800 dark:hover:bg-gray-800 dark:hover:text-gray-200"
              :aria-label="t('actions.close')"
              @click="$emit('close')"
            >
              <XMarkIcon class="h-5 w-5" aria-hidden="true" />
            </button>
          </div>
          <div class="mt-4 flex gap-1">
            <span
              v-for="n in 5"
              :key="n"
              class="h-1 flex-1 rounded-full"
              :class="n === 1 ? 'bg-indigo-600' : 'bg-gray-200 dark:bg-gray-700'"
            />
          </div>
        </div>

        <div class="min-h-0 flex-1 overflow-y-auto px-5 py-5 sm:px-6">
          <p
            v-if="modules.length === 0"
            class="rounded-lg border border-dashed border-gray-300 px-4 py-6 text-center text-sm text-gray-500 dark:border-gray-700 dark:text-gray-400"
          >
            {{ t('import.universalImportModalNoModulesAvailable') }}
          </p>
          <template v-else>
            <p class="mb-4 text-sm text-gray-600 dark:text-gray-400">
              {{ t('import.universalImportModalChooseWhichModuleYouWantTo') }}
            </p>
            <div class="space-y-2">
              <button
                v-for="module in modules"
                :key="module.entityType"
                type="button"
                class="flex w-full items-center gap-3 rounded-lg border border-gray-200 px-4 py-3 text-left transition-colors hover:border-indigo-400 hover:bg-gray-50 dark:border-gray-700 dark:hover:border-indigo-500 dark:hover:bg-gray-800/50"
                @click="selectModule(module.entityType)"
              >
                <div
                  class="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-white"
                  :class="module.gradient"
                >
                  <component :is="module.icon" class="h-5 w-5" aria-hidden="true" />
                </div>
                <div class="min-w-0 flex-1">
                  <p class="text-sm font-semibold text-gray-900 dark:text-white">{{ module.label }}</p>
                  <p class="text-xs text-gray-500 dark:text-gray-400">{{ module.description }}</p>
                </div>
                <ChevronRightIcon class="h-5 w-5 shrink-0 text-gray-400" aria-hidden="true" />
              </button>
            </div>
          </template>
        </div>
      </div>
    </div>
  </Teleport>

  <CSVImportModal
    v-if="selectedModule"
    :entity-type="selectedModule"
    :file-name="fileName"
    :wizard-step-offset="2"
    allow-module-change
    @change-module="selectedModule = null"
    @close="handleClose"
    @import-complete="handleImportComplete"
  />
</template>

<script setup>
import { useI18n } from 'vue-i18n';
import { ref, computed } from 'vue';
import {
  BuildingOffice2Icon,
  ChevronRightIcon,
  ClipboardDocumentCheckIcon,
  CubeIcon,
  CurrencyDollarIcon,
  LifebuoyIcon,
  UserGroupIcon,
  XMarkIcon,
} from '@heroicons/vue/24/outline';
import CSVImportModal from './CSVImportModal.vue';
import { IMPORT_MODULES } from '@/utils/importMappingTemplate';
import { getModuleLabelKey } from '@/utils/navigationLabels';
import { useAuthStore } from '@/stores/auth';

const MODULE_PRESENTATION = Object.freeze({
  people: {
    descriptionKey: 'import.universalImportModalImportPeopleDescription',
    icon: UserGroupIcon,
    gradient: 'bg-blue-600',
  },
  organizations: {
    descriptionKey: 'import.universalImportModalImportCompaniesAndOrganizations',
    icon: BuildingOffice2Icon,
    gradient: 'bg-orange-600',
  },
  deals: {
    descriptionKey: 'import.universalImportModalImportSalesOpportunitiesAndDeals',
    icon: CurrencyDollarIcon,
    gradient: 'bg-emerald-600',
  },
  tasks: {
    descriptionKey: 'import.universalImportModalImportTasksAndToDoItems',
    icon: ClipboardDocumentCheckIcon,
    gradient: 'bg-violet-600',
  },
  cases: {
    descriptionKey: 'import.universalImportModalImportCasesDescription',
    icon: LifebuoyIcon,
    gradient: 'bg-rose-600',
  },
  items: {
    descriptionKey: 'import.universalImportModalImportItemsDescription',
    icon: CubeIcon,
    gradient: 'bg-amber-600',
  },
});

const emit = defineEmits(['close', 'import-complete']);

const { t } = useI18n();
const authStore = useAuthStore();

const selectedModule = ref(null);
const fileName = ref('');

/** Mirrors server csvRoutes: imports.create + module create, plus app access for app-owned modules. */
function canImportInto(module) {
  if (!authStore.can('imports', 'create')) return false;
  if (!authStore.can(module.moduleKey, 'create')) return false;
  return !module.appKey || authStore.hasAppAccess(module.appKey);
}

const modules = computed(() =>
  IMPORT_MODULES.filter(canImportInto).map((module) => {
    const presentation = MODULE_PRESENTATION[module.moduleKey];
    return {
      entityType: module.entityType,
      label: t(getModuleLabelKey(module.moduleKey)),
      description: t(presentation.descriptionKey),
      icon: presentation.icon,
      gradient: presentation.gradient,
    };
  })
);

const selectModule = (entityType) => {
  selectedModule.value = entityType;
};

const handleClose = () => {
  selectedModule.value = null;
  fileName.value = '';
  emit('close');
};

const handleImportComplete = (data) => {
  emit('import-complete', data);
  handleClose();
};
</script>
