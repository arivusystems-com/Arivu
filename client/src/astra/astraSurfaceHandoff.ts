import { ref } from 'vue';
import type { AstraNextAction, AstraProposal, AstraSuggestion } from '@/astra/composables/useAstraAsk';
import type { AstraUiBlock } from '@/astra/blocks/types';

export const FOCUS_ASTRA_COMPOSER_EVENT = 'arivu:focus-astra-composer';

export interface AstraHandoffMessage {
  id: string;
  role: 'user' | 'assistant';
  body: string;
  blocks?: AstraUiBlock[];
  proposals?: AstraProposal[];
  suggestions?: AstraSuggestion[];
  nextActions?: AstraNextAction[];
  agentKey?: string;
  agentName?: string;
  href?: string;
  navigateLabel?: string;
}

export interface AstraSurfaceHandoff {
  token: number;
  source: 'panel' | 'page';
  conversationId?: string;
  title?: string;
  draft: string;
  /** When false, the receiver keeps the draft the user is already typing. */
  includeDraft: boolean;
  messages: AstraHandoffMessage[];
}

export const astraSurfaceHandoff = ref<AstraSurfaceHandoff | null>(null);

let handoffToken = 0;

export function publishAstraHandoff(payload: Omit<AstraSurfaceHandoff, 'token'>): void {
  handoffToken += 1;
  astraSurfaceHandoff.value = { ...payload, token: handoffToken };
}

type AstraRouteLike = {
  name?: unknown;
  path?: unknown;
  query?: Record<string, unknown>;
};

/** Full Astra chat is on screen. Canvas is a different surface, so the side panel stays. */
export function isAstraChatSurface(route: AstraRouteLike): boolean {
  const path = String(route.path || '');
  const onAstra = route.name === 'astra' || path === '/astra' || path.startsWith('/astra/');
  if (!onAstra) return false;
  return String(route.query?.view || '') !== 'canvas';
}
