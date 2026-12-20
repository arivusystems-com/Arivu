<template>
  <div class="space-y-4">
    <div class="flex flex-wrap gap-2">
      <span
        v-for="chip in chips"
        :key="chip"
        class="inline-flex items-center rounded-full bg-indigo-50 px-2.5 py-0.5 text-[11px] font-medium text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-200"
      >
        {{ chip }}
      </span>
    </div>

    <p class="text-xs text-gray-600 dark:text-gray-400">
      {{ t('process.setupAstraAgentHint') }}
    </p>

    <div>
      <label class="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300">
        {{ t('process.setupAstraBrief') }}
      </label>
      <textarea
        v-model="brief"
        rows="5"
        :placeholder="t('process.setupAstraBriefPh')"
        :disabled="asking || confirming || working"
        class="w-full rounded-xl border border-gray-300 bg-white px-3 py-2.5 text-sm text-gray-900 placeholder:text-gray-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/40 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
      />
      <p class="mt-1 text-xs text-gray-500 dark:text-gray-400">
        {{ t('process.setupAstraBriefHint') }}
      </p>
    </div>

    <p v-if="answer" class="whitespace-pre-wrap rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-800 dark:border-gray-700 dark:bg-gray-900/50 dark:text-gray-100">
      {{ answer }}
    </p>

    <div v-if="proposals.length" class="space-y-2">
      <div
        v-for="proposal in proposals"
        :key="proposal.id"
        class="rounded-lg border border-indigo-200 bg-indigo-50/60 px-3 py-2.5 dark:border-indigo-800 dark:bg-indigo-900/20"
      >
        <p class="text-sm font-medium text-gray-900 dark:text-white">{{ proposal.label }}</p>
        <p
          v-if="proposal.rationale"
          class="mt-0.5 text-xs text-gray-600 dark:text-gray-400"
        >
          {{ proposal.rationale }}
        </p>
        <div class="mt-2 flex flex-wrap gap-2">
          <button
            type="button"
            class="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
            :disabled="confirming || working"
            @click="onConfirm(proposal)"
          >
            {{ confirming ? t('states.loading') : t('astra.confirmAction') }}
          </button>
          <button
            type="button"
            class="rounded-lg px-3 py-1.5 text-xs font-medium text-gray-600 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white"
            :disabled="confirming || working"
            @click="onDismiss(proposal)"
          >
            {{ t('astra.dismissAction') }}
          </button>
        </div>
      </div>
    </div>

    <p v-if="localError || error" class="text-sm text-red-600 dark:text-red-400">
      {{ localError || error }}
    </p>

    <div v-if="working" class="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-3 dark:border-indigo-800 dark:bg-indigo-900/20">
      <p class="text-sm font-medium text-indigo-900 dark:text-indigo-100">
        {{ t('process.setupAstraWorkingTitle') }}
      </p>
      <p class="mt-1 text-xs text-indigo-800 dark:text-indigo-200">{{ workingStatus }}</p>
    </div>

    <button
      type="button"
      class="w-full rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
      :disabled="!canGenerate || asking || confirming || working"
      @click="onGenerate"
    >
      {{ asking || working ? t('process.setupAstraGenerating') : t('process.setupAstraGenerate') }}
    </button>
  </div>
</template>

<script setup>
import { computed, ref, watch, onBeforeUnmount } from 'vue';
import { useI18n } from 'vue-i18n';
import { useProcessDesignerAsk } from '@/composables/useProcessDesignerAsk';

const props = defineProps({
  processId: { type: String, default: '' },
  appKey: { type: String, default: '' },
  entityType: { type: String, default: '' },
  coreTrigger: { type: String, default: '' },
  name: { type: String, default: '' },
  initialBrief: { type: String, default: '' },
});

const emit = defineEmits(['applied', 'cancelled']);

const { t } = useI18n();
const { asking, confirming, error, askProcessDesign, confirmDesign } = useProcessDesignerAsk();

const brief = ref(props.initialBrief || '');
const answer = ref('');
const proposals = ref([]);
const localError = ref('');
const working = ref(false);
const workingStatus = ref('');
let statusTimer = null;

const chips = computed(() => [
  t('process.setupAstraChipTrigger'),
  t('process.setupAstraChipConditions'),
  t('process.setupAstraChipActions'),
  t('process.setupAstraChipDraft'),
]);

const canGenerate = computed(() => String(brief.value || '').trim().length >= 8);

watch(
  () => props.initialBrief,
  (v) => {
    if (v && !brief.value) brief.value = v;
  },
);

function clearStatusTimer() {
  if (statusTimer) {
    clearInterval(statusTimer);
    statusTimer = null;
  }
}

function startWorkingStatuses() {
  const steps = [
    t('process.setupAstraStatusReading'),
    t('process.setupAstraStatusMapping'),
    t('process.setupAstraStatusWiring'),
    t('process.setupAstraStatusValidating'),
    t('process.setupAstraStatusDrafting'),
  ];
  let i = 0;
  working.value = true;
  workingStatus.value = steps[0];
  clearStatusTimer();
  statusTimer = setInterval(() => {
    i = Math.min(i + 1, steps.length - 1);
    workingStatus.value = steps[i];
  }, 1400);
}

function stopWorkingStatuses() {
  clearStatusTimer();
  working.value = false;
  workingStatus.value = '';
}

function normalizeProposal(raw, index) {
  if (!raw || typeof raw !== 'object') return null;
  const label = String(raw.label || raw.summary || '').trim();
  if (!label) return null;
  const fields =
    raw.fields && typeof raw.fields === 'object'
      ? raw.fields
      : raw.payload && typeof raw.payload === 'object'
        ? raw.payload
        : undefined;
  return {
    id: String(raw.id || `proposal-${index}`),
    kind: String(raw.kind || raw.toolName || 'process.design.apply'),
    label,
    rationale: String(raw.rationale || raw.guidance || '').trim() || undefined,
    fields,
    status: 'pending',
  };
}

async function onGenerate() {
  if (!canGenerate.value || asking.value) return;
  localError.value = '';
  answer.value = '';
  proposals.value = [];
  startWorkingStatuses();
  try {
    const result = await askProcessDesign(brief.value, {
      processId: props.processId || undefined,
      appKey: props.appKey || undefined,
      entityType: props.entityType || undefined,
      coreTrigger: props.coreTrigger || undefined,
      name: props.name || undefined,
    });
    if (!result) {
      localError.value = error.value || t('process.setupAstraGenerateFailed');
      return;
    }
    answer.value = result.answer || '';
    proposals.value = (result.proposals || [])
      .map((p, i) => normalizeProposal(p, i))
      .filter(Boolean);
    if (!proposals.value.length) {
      localError.value = result.answer || t('process.setupAstraGenerateFailed');
    }
  } finally {
    stopWorkingStatuses();
  }
}

async function onConfirm(proposal) {
  localError.value = '';
  const result = await confirmDesign(proposal);
  if (!result.ok) {
    localError.value = result.message || t('process.setupAstraGenerateFailed');
    return;
  }
  proposals.value = proposals.value.map((p) =>
    p.id === proposal.id ? { ...p, status: 'completed' } : p,
  );
  emit('applied', {
    processId: result.processId || props.processId || '',
    message: result.message,
  });
}

function onDismiss(proposal) {
  proposals.value = proposals.value.filter((p) => p.id !== proposal.id);
  if (!proposals.value.length) emit('cancelled');
}

onBeforeUnmount(() => {
  clearStatusTimer();
});
</script>
