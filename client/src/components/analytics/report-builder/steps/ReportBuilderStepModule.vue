<template>
  <div class="p-6 lg:p-8">
    <ReportBuilderStepHeader
      :title="t('analytics.builderStepHeading_selectModule')"
      :subtitle="t('analytics.builderStepHint_selectModule')"
    />

    <div class="space-y-6">
      <div class="grid gap-4 sm:grid-cols-2">
        <div>
          <label :class="rbLabel" for="report-builder-name">{{ t('analytics.fieldName') }} <span class="text-red-500">*</span></label>
          <input
            id="report-builder-name"
            :value="reportName"
            type="text"
            :class="rbInput"
            :placeholder="t('analytics.builderNamePlaceholder')"
            @input="$emit('update:reportName', ($event.target as HTMLInputElement).value)"
          />
        </div>
        <div>
          <label :class="rbLabel" for="report-builder-description">{{ t('analytics.builderDescription') }}</label>
          <input
            id="report-builder-description"
            :value="reportDescription"
            type="text"
            :class="rbInput"
            :placeholder="t('analytics.builderDescriptionPlaceholder')"
            @input="$emit('update:reportDescription', ($event.target as HTMLInputElement).value)"
          />
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-3">
        <div class="relative min-w-[200px] flex-1">
          <MagnifyingGlassIcon class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" />
          <input
            v-model="searchQuery"
            type="search"
            :placeholder="t('analytics.builderSearchModules')"
            :class="[rbInput, 'pl-9']"
          />
        </div>
        <div :class="rbSegment">
          <button
            type="button"
            :class="viewMode === 'grid' ? rbSegmentBtnActive : rbSegmentBtn"
            @click="viewMode = 'grid'"
          >
            <Squares2X2Icon class="h-4 w-4" />
          </button>
          <button
            type="button"
            :class="viewMode === 'list' ? rbSegmentBtnActive : rbSegmentBtn"
            @click="viewMode = 'list'"
          >
            <ListBulletIcon class="h-4 w-4" />
          </button>
        </div>
      </div>

      <div :class="selectedModule && joinTargets.length ? 'grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]' : ''">
        <div class="space-y-6">
          <section>
            <p :class="[rbOverline, 'mb-3']">{{ t('analytics.fieldModule') }}</p>
            <div :class="viewMode === 'grid' ? 'grid gap-2 sm:grid-cols-2' : 'space-y-2'">
              <ModuleCard
                v-for="mod in filteredModules"
                :key="mod.moduleKey"
                :module="mod"
                :selected="selectedModule === mod.moduleKey"
                :compact="viewMode === 'list'"
                @select="$emit('select-module', mod.moduleKey)"
              />
            </div>
          </section>

        </div>

        <section v-if="selectedModule && joinTargets.length">
          <p :class="[rbOverline, 'mb-3']">{{ t('analytics.fieldRelatedModules') }}</p>
          <div class="space-y-2">
            <button
              v-for="join in joinTargets"
              :key="join.relationshipKey"
              type="button"
              :class="[
                'flex w-full items-center justify-between gap-3 rounded-xl border px-3.5 py-3 text-left transition',
                relatedModules.includes(join.targetModule)
                  ? 'border-indigo-500 bg-indigo-50/60 dark:border-indigo-400 dark:bg-indigo-500/10'
                  : 'border-zinc-200/80 bg-white hover:border-zinc-300 dark:border-zinc-800 dark:bg-zinc-900 dark:hover:border-zinc-700',
              ]"
              @click="$emit('toggle-related', join.targetModule, !relatedModules.includes(join.targetModule))"
            >
              <div class="min-w-0">
                <p class="truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">
                  {{ join.label || join.targetModule }}
                </p>
                <p v-if="join.label && join.label !== join.targetModule" class="truncate text-xs capitalize text-zinc-500 dark:text-zinc-400">
                  {{ join.targetModule }}
                </p>
              </div>
              <CheckCircleIcon
                v-if="relatedModules.includes(join.targetModule)"
                class="h-5 w-5 shrink-0 text-indigo-600 dark:text-indigo-400"
              />
            </button>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { ListBulletIcon, MagnifyingGlassIcon, Squares2X2Icon } from '@heroicons/vue/24/outline';
import { CheckCircleIcon } from '@heroicons/vue/24/solid';
import ModuleCard from '@/components/analytics/report-builder/ModuleCard.vue';
import ReportBuilderStepHeader from '@/components/analytics/report-builder/ReportBuilderStepHeader.vue';
import {
  rbInput,
  rbLabel,
  rbOverline,
  rbSegment,
  rbSegmentBtn,
  rbSegmentBtnActive,
} from '@/components/analytics/report-builder/reportBuilderUi';
import type { AnalyticsCatalogJoinTarget, AnalyticsCatalogModule } from '@/composables/useAnalyticsReports';

const props = defineProps<{
  popularModules: AnalyticsCatalogModule[];
  otherModules: AnalyticsCatalogModule[];
  selectedModule: string;
  reportName: string;
  reportDescription: string;
  joinTargets: AnalyticsCatalogJoinTarget[];
  relatedModules: string[];
}>();

defineEmits<{
  (e: 'select-module', moduleKey: string): void;
  (e: 'update:reportName', value: string): void;
  (e: 'update:reportDescription', value: string): void;
  (e: 'toggle-related', targetModule: string, checked: boolean): void;
}>();

const { t } = useI18n();
const searchQuery = ref('');
const viewMode = ref<'grid' | 'list'>('grid');

function filterModules(modules: AnalyticsCatalogModule[]) {
  const query = searchQuery.value.trim().toLowerCase();
  if (!query) return modules;
  return modules.filter(
    (mod) =>
      mod.moduleKey.toLowerCase().includes(query) ||
      (mod.label || '').toLowerCase().includes(query),
  );
}

const filteredModules = computed(() => filterModules([...props.popularModules, ...props.otherModules]));
</script>
