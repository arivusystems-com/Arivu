<template>
  <div v-if="result?.columns?.length" class="overflow-x-auto rounded-lg border border-gray-200 dark:border-gray-700">
    <table class="min-w-full divide-y divide-gray-200 dark:divide-gray-700">
      <thead class="bg-gray-50 dark:bg-gray-900">
        <tr>
          <th v-if="canExpand" class="w-8 px-2 py-2.5" />
          <th
            v-for="col in result.columns"
            :key="col.key"
            class="whitespace-nowrap px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400"
          >
            {{ col.label || col.key }}
          </th>
        </tr>
      </thead>
      <tbody class="divide-y divide-gray-200 bg-white dark:divide-gray-700 dark:bg-gray-800">
        <template v-for="(row, idx) in result.rows" :key="idx">
          <tr
            class="transition-colors hover:bg-gray-50 dark:hover:bg-gray-700/40"
            :class="{ 'cursor-pointer': interactive || canExpand }"
            @click="onRowClick(row, idx)"
          >
            <td v-if="canExpand" class="w-8 px-2 py-2.5 text-gray-400">
              <ChevronRightIcon
                class="h-4 w-4 transition-transform"
                :class="{ 'rotate-90 text-indigo-600 dark:text-indigo-400': Boolean(expandedRows?.[rowKey(row, idx)]) }"
              />
            </td>
            <td
              v-for="col in result.columns"
              :key="col.key"
              class="whitespace-nowrap px-4 py-2.5 text-sm text-gray-900 dark:text-gray-100"
            >
              {{ formatCell(row[col.key], col) }}
            </td>
          </tr>
          <tr v-if="canExpand && expandedRows?.[rowKey(row, idx)]" class="bg-gray-50/70 dark:bg-gray-900/50">
            <td :colspan="result.columns.length + 1" class="px-6 py-3">
              <p v-if="expandedRows[rowKey(row, idx)]?.loading" class="text-xs text-gray-500 dark:text-gray-400">
                {{ t('states.loading') }}
              </p>
              <div
                v-else-if="expandedRows[rowKey(row, idx)]?.result?.rows?.length"
                class="overflow-x-auto rounded-md border border-gray-200 bg-white dark:border-gray-700 dark:bg-gray-800"
              >
                <table class="min-w-full divide-y divide-gray-200 text-xs dark:divide-gray-700">
                  <thead class="bg-gray-50 dark:bg-gray-900">
                    <tr>
                      <th
                        v-for="subCol in expandedRows[rowKey(row, idx)]!.result!.columns"
                        :key="subCol.key"
                        class="whitespace-nowrap px-3 py-2 text-left font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400"
                      >
                        {{ subCol.label || subCol.key }}
                      </th>
                    </tr>
                  </thead>
                  <tbody class="divide-y divide-gray-200 dark:divide-gray-700">
                    <tr v-for="(subRow, sIdx) in expandedRows[rowKey(row, idx)]!.result!.rows" :key="sIdx">
                      <td
                        v-for="subCol in expandedRows[rowKey(row, idx)]!.result!.columns"
                        :key="subCol.key"
                        class="whitespace-nowrap px-3 py-2 text-gray-800 dark:text-gray-200"
                      >
                        {{ formatCell(subRow[subCol.key], subCol) }}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <p v-else class="text-xs text-gray-500 dark:text-gray-400">
                {{ emptyMessage }}
              </p>
            </td>
          </tr>
        </template>
      </tbody>
      <tfoot v-if="grandTotalCells" class="border-t-2 border-gray-200 bg-gray-50 font-semibold dark:border-gray-700 dark:bg-gray-900">
        <tr>
          <td v-if="canExpand" class="w-8 px-2 py-2.5" />
          <td
            v-for="(col, cIdx) in result.columns"
            :key="col.key"
            class="whitespace-nowrap px-4 py-2.5 text-sm text-gray-900 dark:text-gray-100"
          >
            {{ cIdx === 0 ? 'Total' : (grandTotalCells[col.key] ?? '') }}
          </td>
        </tr>
      </tfoot>
    </table>
    <div
      v-if="showRecordCount"
      class="border-t border-gray-200 bg-gray-50/70 px-4 py-2 text-xs text-gray-500 dark:border-gray-700 dark:bg-gray-900/60 dark:text-gray-400"
    >
      {{ result.meta?.totalRows ?? result.rows.length }} {{ (result.meta?.totalRows ?? result.rows.length) === 1 ? 'record' : 'records' }}
    </div>
  </div>
  <p v-else class="py-12 text-center text-sm text-gray-500 dark:text-gray-400">
    {{ emptyMessage }}
  </p>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { ChevronRightIcon } from '@heroicons/vue/24/outline';
import { formatAnalyticsCellValue } from '@/utils/analyticsCellFormat';
import type { AnalyticsExecuteResult } from '@/types/analytics.types';

export interface ExpandedGroupState {
  loading: boolean;
  result: AnalyticsExecuteResult | null;
  label: string;
}

const props = defineProps<{
  result: AnalyticsExecuteResult | null;
  emptyMessage: string;
  interactive?: boolean;
  expandable?: boolean;
  groupFields?: string[];
  expandedRows?: Record<string, ExpandedGroupState>;
  showGrandTotal?: boolean;
  showRecordCount?: boolean;
}>();

const emit = defineEmits<{
  (e: 'row-click', row: Record<string, unknown>): void;
  (e: 'toggle-expand', payload: { key: string; rowFilters: Record<string, unknown>; label: string }): void;
}>();

const { t } = useI18n();

const canExpand = computed(() => Boolean(props.expandable && props.groupFields?.length));

const grandTotalCells = computed<Record<string, string> | null>(() => {
  if (!props.showGrandTotal || !props.result?.rows?.length || !props.result.columns?.length) {
    return null;
  }
  const serverRow = (props.result.meta as { grandTotalRow?: Record<string, unknown> } | undefined)?.grandTotalRow;
  if (serverRow) {
    const out: Record<string, string> = {};
    for (const col of props.result.columns) {
      out[col.key] = serverRow[col.key] != null ? formatCell(serverRow[col.key], col) : '';
    }
    return out;
  }
  if (!props.groupFields?.length) return null;
  const out: Record<string, string> = {};
  for (const col of props.result.columns) {
    const nums = props.result.rows
      .map((r) => r[col.key])
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    if (nums.length) {
      const sum = nums.reduce((acc, n) => acc + n, 0);
      out[col.key] = formatCell(sum, col);
    }
  }
  return Object.keys(out).length ? out : null;
});

function rowKey(row: Record<string, unknown>, idx: number): string {
  const fields = props.groupFields || [];
  if (!fields.length) return String(idx);
  return fields.map((field) => `${field}:${String(row[field] ?? '')}`).join('|');
}

function onRowClick(row: Record<string, unknown>, idx: number) {
  if (canExpand.value) {
    const fields = props.groupFields || [];
    const rowFilters: Record<string, unknown> = {};
    for (const field of fields) {
      rowFilters[field] = row[field];
    }
    emit('toggle-expand', {
      key: rowKey(row, idx),
      rowFilters,
      label: fields.map((f) => String(row[f] ?? '')).filter(Boolean).join(' / '),
    });
    return;
  }
  if (props.interactive) {
    emit('row-click', row);
  }
}

function formatCell(
  value: unknown,
  col: AnalyticsExecuteResult['columns'][number],
): string {
  return formatAnalyticsCellValue(value, col);
}
</script>
