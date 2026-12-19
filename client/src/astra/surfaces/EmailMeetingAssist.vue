<template>
  <section class="astra-assist rounded-xl border border-gray-200 bg-white dark:border-gray-700 dark:bg-gray-900">
    <header class="px-4 py-2.5">
      <h3 class="text-sm font-semibold text-gray-900 dark:text-white">{{ t('astra.toolsHeading') }}</h3>
    </header>

    <div class="flex flex-wrap gap-2 border-t border-gray-100 px-4 py-3 dark:border-gray-800">
      <button
        type="button"
        class="rounded-lg border border-gray-200 px-3 py-1.5 text-xs font-medium text-gray-700 transition hover:bg-gray-100 disabled:opacity-50 dark:border-gray-700 dark:text-gray-200 dark:hover:bg-gray-800"
        :disabled="asking"
        @click="run(t('astra.emailAssist'))"
      >
        {{ t('astra.emailAssist') }}
      </button>
      <button
        type="button"
        class="rounded-lg border border-gray-200 px-3 py-1.5 text-xs font-medium text-gray-700 transition hover:bg-gray-100 disabled:opacity-50 dark:border-gray-700 dark:text-gray-200 dark:hover:bg-gray-800"
        :disabled="asking"
        @click="run(t('astra.meetingAssist'))"
      >
        {{ t('astra.meetingAssist') }}
      </button>
    </div>

    <div v-if="asking || answer || error" class="border-t border-gray-100 px-4 py-3 dark:border-gray-800">
      <p v-if="asking" class="text-sm text-gray-500 dark:text-gray-400">{{ t('astra.thinking') }}</p>
      <p
        v-else-if="answer"
        class="whitespace-pre-wrap text-sm leading-relaxed text-gray-800 dark:text-gray-100"
      >
        {{ answer }}
      </p>
      <div v-if="nextActions.length" class="mt-3">
        <AstraNextActions :actions="nextActions" @select="onNextAction" />
      </div>
      <p v-if="error" class="mt-2 text-xs text-red-600 dark:text-red-400">{{ error }}</p>
    </div>
  </section>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import { useAstraAsk, type AstraNextAction } from '@/astra/composables/useAstraAsk';
import AstraNextActions from '@/astra/components/AstraNextActions.vue';
import { runAstraNextAction } from '@/astra/utils/runAstraNextAction';

const props = defineProps<{
  moduleKey?: string;
  recordId?: string;
}>();

const { t } = useI18n();
const router = useRouter();
const { asking, error, askSync } = useAstraAsk('email_meeting_assist');

const answer = ref('');
const nextActions = ref<AstraNextAction[]>([]);

async function run(prompt: string) {
  answer.value = '';
  nextActions.value = [];
  const result = await askSync(prompt, { moduleKey: props.moduleKey, recordId: props.recordId });
  if (!result) return;
  answer.value = result.answer;
  nextActions.value = result.nextActions || [];
}

async function onNextAction(action: AstraNextAction) {
  await runAstraNextAction(action, { router, ask: run });
}
</script>
