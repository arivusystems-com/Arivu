<template>
  <div :class="rbPage">
    <div v-if="!setupDone" class="min-h-0 flex-1 overflow-y-auto">
      <div class="mx-auto max-w-5xl px-4 py-6">
        <div :class="rbCard">
          <ReportBuilderStepModule
            :popular-modules="popularModules"
            :other-modules="otherModules"
            :selected-module="form.primaryModule"
            :report-name="form.name"
            :report-description="form.description"
            :join-targets="joinTargets"
            :related-modules="relatedModules"
            @select-module="selectModule"
            @update:report-name="form.name = $event"
            @update:report-description="form.description = $event"
            @toggle-related="(mod, checked) => toggleRelatedModule(mod, checked)"
          />
        </div>
      </div>
    </div>

    <div v-else class="flex min-h-0 flex-1 flex-col gap-4 overflow-hidden bg-gray-50 p-4 lg:flex-row lg:gap-6 lg:p-6 dark:bg-gray-950">
      <aside class="@container flex min-h-0 w-full shrink-0 flex-col overflow-hidden rounded-xl border border-gray-200 bg-white lg:w-2/5 dark:border-gray-700 dark:bg-gray-900">
        <TabGroup as="div" class="flex min-h-0 flex-1 flex-col">
          <TabList class="flex shrink-0 overflow-x-auto border-b border-gray-200 px-3 dark:border-gray-700">
            <Tab v-for="section in sections" :key="section.key" v-slot="{ selected }" as="template">
              <button
                type="button"
                :class="[
                  'inline-flex shrink-0 items-center gap-1.5 border-b-2 px-3.5 py-3 text-sm font-medium transition focus:outline-none',
                  selected
                    ? 'border-indigo-600 text-indigo-600 dark:border-indigo-400 dark:text-indigo-400'
                    : 'border-transparent text-gray-500 hover:border-gray-300 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200',
                ]"
              >
                <span>{{ section.label }}</span>
                <span v-if="section.badge" class="rounded-full bg-indigo-50 px-1.5 py-0.5 text-xs font-medium text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300">
                  {{ section.badge }}
                </span>
              </button>
            </Tab>
          </TabList>
          <TabPanels class="min-h-0 flex-1 overflow-y-auto p-4">
            <TabPanel v-for="section in sections" :key="section.key" class="focus:outline-none">
            <ReportBuilderStepFields
              v-if="section.key === 'columns'"
              :primary-module-label="primaryModuleLabel"
              :field-options="moduleFieldOptions"
              :selected-fields="selectedFields"
              :join-targets="joinTargets"
              :related-modules="relatedModules"
              :related-module-groups="relatedModuleGroups"
              @toggle-field="toggleColumn"
              @remove-field="removeSelectedField"
              @clear-fields="clearSelectedFields"
              @reorder-fields="reorderSelectedFields"
              @toggle-related="(mod, checked) => toggleRelatedModule(mod, checked)"
            />
            <ReportBuilderStepFilters
              v-else-if="section.key === 'filters'"
              :primary-module="form.primaryModule"
              :field-options="moduleFieldOptions"
              :filter-initial-state="filterState || filterInitialState"
              :filter-remount-token="filterRemountToken"
              @filter-change="onFilterStateChange"
            />
            <ReportBuilderStepGroupAggregate
              v-else-if="section.key === 'group'"
              v-model:row-groups="rowGroups"
              v-model:column-groups="columnGroups"
              v-model:sorting="sorting"
              v-model:metrics="metrics"
              v-model:show-grand-total="showGrandTotal"
              v-model:show-sub-totals="showSubTotals"
              v-model:show-record-count="showRecordCount"
              v-model:collapse-groups="collapseGroups"
              v-model:drill-down-enabled="form.drillDownEnabled"
              :field-options="moduleFieldOptions"
              :selected-fields="selectedFields"
              :numeric-field-options="numericFieldOptions"
              :aggregation-fn-options="aggregationFnOptions"
            />
            <ReportBuilderStepSavePublish
              v-else
              :form-name="form.name"
              :form-description="form.description"
              :report-type-label="reportTypeLabel"
              :form-folder-id="form.folderId"
              :form-tags="form.tags"
              :folder-options="folderOptions"
              :visibility="form.visibility"
              :shared-with="form.sharedWith"
              :permissions="form.permissions"
              :cache-enabled="form.cacheEnabled"
              :cache-duration="form.cacheDuration"
              :runtime-filters="form.runtimeFilters"
              :listed-in-home="form.listedInHome"
              :add-to-favorites="form.addToFavorites"
              :schedule-enabled="scheduleForm.enabled"
              :schedule-frequency="scheduleForm.frequency"
              :schedule-timezone="scheduleForm.timezone"
              :schedule-hour="scheduleForm.hour"
              :schedule-minute="scheduleForm.minute"
              :schedule-day-of-week="scheduleForm.dayOfWeek"
              :schedule-day-of-month="scheduleForm.dayOfMonth"
              :schedule-export-formats="scheduleForm.exportFormats"
              :schedule-start-date="scheduleForm.startDate"
              :schedule-end-date="scheduleForm.endDate"
              :schedule-recipients-text="scheduleForm.recipientsText"
              :schedule-send-copy-to-owner="scheduleForm.sendCopyToOwner"
              :ready-to-publish="isReadyToPublish"
              :saving="saving"
              @update:form-folder-id="form.folderId = $event"
              @update:form-tags="form.tags = $event"
              @update:visibility="form.visibility = $event"
              @update:shared-with="form.sharedWith = $event"
              @update:permissions="form.permissions = $event"
              @update:cache-enabled="form.cacheEnabled = $event"
              @update:cache-duration="form.cacheDuration = $event"
              @update:runtime-filters="form.runtimeFilters = $event"
              @update:listed-in-home="form.listedInHome = $event"
              @update:add-to-favorites="form.addToFavorites = $event"
              @update:schedule-enabled="scheduleForm.enabled = $event"
              @update:schedule-frequency="scheduleForm.frequency = $event"
              @update:schedule-timezone="scheduleForm.timezone = $event"
              @update:schedule-hour="scheduleForm.hour = $event"
              @update:schedule-minute="scheduleForm.minute = $event"
              @update:schedule-day-of-week="scheduleForm.dayOfWeek = $event"
              @update:schedule-day-of-month="scheduleForm.dayOfMonth = $event"
              @update:schedule-export-formats="scheduleForm.exportFormats = $event"
              @update:schedule-start-date="scheduleForm.startDate = $event"
              @update:schedule-end-date="scheduleForm.endDate = $event"
              @update:schedule-recipients-text="scheduleForm.recipientsText = $event"
              @update:schedule-send-copy-to-owner="scheduleForm.sendCopyToOwner = $event"
              @save-draft="() => void saveDraft()"
              @publish="() => void saveDraft()"
              @publish-with-schedule="publishWithSchedule"
            />
            </TabPanel>
          </TabPanels>
        </TabGroup>
      </aside>

      <main class="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <ReportViewTabs
          v-if="loadedReportId"
          :report-id="loadedReportId"
          :module-key="form.primaryModule"
          :result="previewResult"
          :loading="executing"
          :theme-mode="themeMode"
          can-edit
          @add-to-dashboard="openAddToDashboard"
        />
        <div v-else class="flex min-h-[20rem] flex-1 flex-col rounded-xl border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-900">
          <p class="mb-3 text-xs text-gray-500 dark:text-gray-400">{{ t('reports.saveToAddViews') }}</p>
          <div v-if="executing" class="flex-1 animate-pulse rounded-xl bg-gray-100 dark:bg-gray-800" />
          <div v-else class="min-h-0 flex-1 overflow-auto">
            <ReportPreviewPanel
              :result="previewResult"
              :empty-message="t('reports.pickColumns')"
              :expandable="Boolean(rowGroups.length && form.drillDownEnabled)"
              :group-fields="rowGroups"
              :expanded-rows="expandedMatrixRows"
              :show-grand-total="showGrandTotal"
              :show-record-count="showRecordCount"
              @toggle-expand="toggleMatrixRowExpand"
            />
          </div>
        </div>
      </main>
    </div>

    <footer class="sticky bottom-0 z-20 shrink-0 border-t border-gray-200 bg-white px-4 py-3 lg:px-6 dark:border-gray-700 dark:bg-gray-900">
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-2">
          <button v-if="setupDone && !loadedReportId" type="button" :class="rbBtnSecondary" @click="setupDone = false">
            {{ t('actions.back') }}
          </button>
        </div>
        <div class="flex items-center gap-2">
          <button type="button" :class="rbBtnSecondary" @click="cancelWizard">{{ t('actions.cancel') }}</button>
          <button
            v-if="!setupDone"
            type="button"
            :class="rbBtnPrimary"
            :disabled="!form.primaryModule || !form.name.trim()"
            @click="setupDone = true"
          >
            {{ t('actions.next') }}
          </button>
          <button
            v-else
            type="button"
            :class="rbBtnPrimary"
            :disabled="saving || !form.primaryModule || !form.name.trim()"
            @click="() => void (scheduleForm.enabled ? publishWithSchedule() : saveDraft())"
          >
            {{ saving ? t('states.saving') : t('actions.save') }}
          </button>
        </div>
      </div>
    </footer>

    <AddToDashboardDialog
      :open="addToDashboardOpen"
      :view="addToDashboardView"
      @close="addToDashboardOpen = false"
      @added="onAddedToDashboard"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Tab, TabGroup, TabList, TabPanel, TabPanels } from '@headlessui/vue';
import {
  rbBtnPrimary,
  rbBtnSecondary,
  rbCard,
  rbPage,
} from '@/components/analytics/report-builder/reportBuilderUi';
import ReportBuilderStepModule from '@/components/analytics/report-builder/steps/ReportBuilderStepModule.vue';
import ReportBuilderStepFields from '@/components/analytics/report-builder/steps/ReportBuilderStepFields.vue';
import ReportBuilderStepFilters from '@/components/analytics/report-builder/steps/ReportBuilderStepFilters.vue';
import ReportBuilderStepGroupAggregate from '@/components/analytics/report-builder/steps/ReportBuilderStepGroupAggregate.vue';
import ReportBuilderStepSavePublish from '@/components/analytics/report-builder/steps/ReportBuilderStepSavePublish.vue';
import ReportPreviewPanel from '@/components/analytics/ReportPreviewPanel.vue';
import ReportViewTabs from '@/components/reports/ReportViewTabs.vue';
import AddToDashboardDialog from '@/components/reports/AddToDashboardDialog.vue';
import { useReportBuilder } from '@/composables/useReportBuilder';
import { useColorMode } from '@/composables/useColorMode';
import { useTabs } from '@/composables/useTabs';
import type { AnalyticsReportView } from '@/types/analytics.types';

const PREVIEW_DEBOUNCE_MS = 350;

const props = defineProps({
  reportId: { type: String, default: null },
});

const route = useRoute();
const router = useRouter();
const { effectiveDark } = useColorMode();
const { activeTabId, updateTabTitle } = useTabs();
const {
  t,
  form,
  scheduleForm,
  popularModules,
  otherModules,
  moduleFieldOptions,
  folderOptions,
  aggregationFnOptions,
  numericFieldOptions,
  joinTargets,
  relatedModuleGroups,
  selectedFields,
  relatedModules,
  rowGroups,
  columnGroups,
  sorting,
  showGrandTotal,
  showSubTotals,
  showRecordCount,
  collapseGroups,
  metrics,
  filterState,
  filterInitialState,
  filterRemountToken,
  previewResult,
  expandedMatrixRows,
  saving,
  executing,
  reportTypeLabel,
  primaryModuleLabel,
  isReadyToPublish,
  selectModule,
  toggleColumn,
  toggleRelatedModule,
  clearSelectedFields,
  reorderSelectedFields,
  removeSelectedField,
  onFilterStateChange,
  saveDraft,
  runPreview,
  toggleMatrixRowExpand,
  publishWithSchedule,
  goBack,
  cancelWizard,
} = useReportBuilder(props.reportId);

const themeMode = computed(() => (effectiveDark.value ? 'dark' : 'light'));

const loadedReportId = computed(() => {
  const id = props.reportId || route.params.id;
  return id ? String(id) : null;
});

const setupDone = ref(Boolean(loadedReportId.value));

const filterCount = computed(() => {
  const filters = filterState.value?.filters;
  if (!filters) return 0;
  return Object.values(filters).filter((value) => value !== null && value !== undefined && value !== '').length;
});

const sections = computed(() => [
  { key: 'columns', label: t('reports.columns'), badge: selectedFields.value.length || null, defaultOpen: true },
  { key: 'filters', label: t('reports.filters'), badge: filterCount.value || null, defaultOpen: true },
  { key: 'group', label: t('reports.groupAndMeasures'), badge: rowGroups.value.length + metrics.value.length || null, defaultOpen: false },
  { key: 'sharing', label: t('reports.sharingAndSchedule'), badge: null, defaultOpen: false },
]);

let previewTimer: ReturnType<typeof setTimeout> | null = null;
watch(
  [
    () => form.primaryModule,
    selectedFields,
    relatedModules,
    rowGroups,
    columnGroups,
    metrics,
    sorting,
    filterState,
    showGrandTotal,
    showSubTotals,
    showRecordCount,
  ],
  () => {
    if (!form.primaryModule || !selectedFields.value.length) return;
    if (previewTimer) clearTimeout(previewTimer);
    previewTimer = setTimeout(() => void runPreview(), PREVIEW_DEBOUNCE_MS);
  },
  { deep: true },
);

const addToDashboardOpen = ref(false);
const addToDashboardView = ref<AnalyticsReportView | null>(null);

function openAddToDashboard(view: AnalyticsReportView) {
  addToDashboardView.value = view;
  addToDashboardOpen.value = true;
}

function onAddedToDashboard(dashboardId: string) {
  void router.push({ name: 'dashboard-view', params: { id: dashboardId } });
}

watch(
  () => form.name,
  (name) => {
    const trimmed = String(name || '').trim();
    if (!trimmed || !activeTabId.value) return;
    updateTabTitle(activeTabId.value, trimmed);
  },
);
</script>
