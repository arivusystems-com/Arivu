import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import apiClient from '@/utils/apiClient';
import {
  captureAstraAskInvoked,
  type AstraSurface,
} from '@/config/posthogAi';
import {
  useAstraAsk,
  type AstraAskResult,
  type AstraProposal,
} from '@/astra/composables/useAstraAsk';

const ASK_PATH = '/ai/v2/ask';
const SURFACE = 'process-designer' as AstraSurface;

const ASTRA_OPT_OPTS = { skipAuthLogout: true as const };

function toStringSafe(value: unknown): string {
  return typeof value === 'string' ? value : value == null ? '' : String(value);
}

export type ProcessDesignerAskHints = {
  processId?: string;
  appKey?: string;
  entityType?: string;
  coreTrigger?: string;
  name?: string;
};

export function useProcessDesignerAsk() {
  const { t } = useI18n();
  const base = useAstraAsk(SURFACE);
  const asking = ref(false);
  const error = ref('');

  async function askProcessDesign(
    prompt: string,
    hints: ProcessDesignerAskHints = {},
  ): Promise<AstraAskResult | null> {
    const text = String(prompt || '').trim();
    if (!text || asking.value) return null;
    asking.value = true;
    error.value = '';
    captureAstraAskInvoked({
      surface: SURFACE,
      promptLength: text.length,
    });
    try {
      const flags = {
        processId: hints.processId || undefined,
        appKey: hints.appKey || undefined,
        entityType: hints.entityType || undefined,
        coreTrigger: hints.coreTrigger || undefined,
        name: hints.name || undefined,
      };
      const data = (await apiClient.post(ASK_PATH, {
        query: text,
        surface: SURFACE,
        processId: hints.processId || undefined,
        appKey: hints.appKey || undefined,
        entityType: hints.entityType || undefined,
        flags,
      }, ASTRA_OPT_OPTS)) as Record<string, unknown>;

      const proposalsRaw = Array.isArray(data?.proposals)
        ? data.proposals
        : Array.isArray(data?.actions)
          ? data.actions
          : [];
      const toolResult = data?.toolResult as Record<string, unknown> | undefined;
      const proposals = proposalsRaw.length
        ? proposalsRaw
        : toolResult?.type === 'confirm_action'
          ? [toolResult]
          : [];

      return {
        answer: toStringSafe(data?.answer ?? data?.reply ?? data?.body),
        blocks: Array.isArray(data?.blocks) ? (data.blocks as AstraAskResult['blocks']) : [],
        proposals: proposals as AstraProposal[],
        suggestions: [],
        nextActions: [],
        conversationId: toStringSafe(data?.conversationId) || undefined,
        agentKey: toStringSafe(data?.agentKey) || undefined,
        agentName: toStringSafe(data?.agentName) || undefined,
        raw: data,
      };
    } catch (err: unknown) {
      const e = err as { message?: string };
      error.value = e?.message || t('process.setupAstraGenerateFailed');
      return null;
    } finally {
      asking.value = false;
    }
  }

  async function confirmDesign(proposal: AstraProposal): Promise<{
    ok: boolean;
    processId?: string;
    message?: string;
  }> {
    const result = await base.confirmProposal(proposal);
    if (!result.ok) {
      return { ok: false, message: result.message || error.value || base.error.value };
    }
    const raw = result.raw as Record<string, unknown> | undefined;
    const nested = raw?.result && typeof raw.result === 'object'
      ? (raw.result as Record<string, unknown>)
      : null;
    const processId = toStringSafe(
      nested?.processId
      || result.recordId
      || raw?.recordId
      || raw?.processId
      || '',
    );
    return {
      ok: true,
      processId: processId || undefined,
      message: result.message,
    };
  }

  return {
    asking,
    confirming: base.confirming,
    error,
    askProcessDesign,
    confirmDesign,
  };
}
