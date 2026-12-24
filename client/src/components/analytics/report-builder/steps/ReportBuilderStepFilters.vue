<template>
  <ReportFilterSection
    :key="`${primaryModule}-${filterRemountToken}`"
    :module-key="primaryModule"
    :fields="fieldOptions"
    :initial-state="filterInitialState"
    @update:state="$emit('filter-change', $event)"
  />
</template>

<script setup lang="ts">
import ReportFilterSection, { type ReportFilterState } from '@/components/analytics/ReportFilterSection.vue';
import type { ReportBuilderFieldOption } from '@/composables/useReportBuilder';

defineProps<{
  primaryModule: string;
  fieldOptions: ReportBuilderFieldOption[];
  filterInitialState: ReportFilterState | null;
  filterRemountToken: number;
}>();

defineEmits<{ (e: 'filter-change', state: ReportFilterState): void }>();
</script>
