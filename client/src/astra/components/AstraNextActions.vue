<template>
  <div v-if="items.length" class="space-y-2">
    <p class="text-[11px] font-medium text-neutral-400 dark:text-neutral-500">
      {{ t('astra.nextActionsHeading') }}
    </p>
    <div class="flex flex-wrap gap-2">
      <button
        v-for="item in items"
        :key="item.id"
        type="button"
        class="inline-flex max-w-full items-center gap-1.5 rounded-full border border-primary-300 bg-transparent px-3 py-1.5 text-left text-[12px] font-medium text-primary-700 transition hover:border-primary-400 hover:bg-primary-50 dark:border-primary-500/50 dark:text-primary-200 dark:hover:border-primary-400/70 dark:hover:bg-primary-500/10"
        @click="emit('select', item)"
      >
        <component :is="iconFor(item.kind)" class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span class="min-w-0 truncate">{{ labelFor(item) }}</span>
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  PhoneIcon,
  EnvelopeIcon,
  ClipboardDocumentCheckIcon,
  CalendarDaysIcon,
  ArrowTopRightOnSquareIcon,
  CheckCircleIcon,
  PencilSquareIcon,
  ClockIcon,
  ChatBubbleLeftRightIcon,
  PaperAirplaneIcon,
} from '@heroicons/vue/24/outline';
import type { AstraNextAction } from '@/astra/composables/useAstraAsk';

const props = defineProps<{
  actions: AstraNextAction[];
}>();

const emit = defineEmits<{
  select: [action: AstraNextAction];
}>();

const { t } = useI18n();

const items = computed(() => (props.actions || []).filter((row) => row?.id && row?.kind));

function iconFor(kind: AstraNextAction['kind']) {
  if (kind === 'call') return PhoneIcon;
  if (kind === 'email' || kind === 'reply') return EnvelopeIcon;
  if (kind === 'task') return ClipboardDocumentCheckIcon;
  if (kind === 'meeting') return CalendarDaysIcon;
  if (kind === 'update') return CheckCircleIcon;
  if (kind === 'note') return PencilSquareIcon;
  if (kind === 'reschedule') return ClockIcon;
  if (kind === 'log') return ChatBubbleLeftRightIcon;
  if (kind === 'send') return PaperAirplaneIcon;
  return ArrowTopRightOnSquareIcon;
}

function labelFor(item: AstraNextAction) {
  const name = String(item.name || '').trim();
  if (item.kind === 'call') return t('astra.actionCall', { name });
  if (item.kind === 'email') return t('astra.actionEmail', { name });
  if (item.kind === 'reply') return t('astra.actionDraftReply');
  if (item.kind === 'task') return t('astra.actionCreateTask');
  if (item.kind === 'meeting') return t('astra.actionScheduleMeeting');
  if (item.kind === 'update') {
    return /complete/i.test(String(item.prompt || ''))
      ? t('astra.actionMarkComplete')
      : t('astra.actionUpdateRecord');
  }
  if (item.kind === 'note') return t('astra.actionAddNote');
  if (item.kind === 'reschedule') return t('astra.actionReschedule');
  if (item.kind === 'log') return t('astra.actionLogActivity');
  if (item.kind === 'send') return t('astra.actionSend');
  return t('astra.actionOpenRecord', { name });
}
</script>
