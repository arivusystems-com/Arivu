import type { Router } from 'vue-router';
import { clickToCall, formatPhoneForDial } from '@/utils/clickToCall';
import { openEmailComposeFromAstra } from '@/astra/utils/openEmailCompose';
import type { AstraNextAction } from '@/astra/composables/useAstraAsk';

export async function runAstraNextAction(
  action: AstraNextAction,
  options: {
    router: Router;
    ask: (prompt: string) => Promise<void>;
  },
): Promise<void> {
  if (action.kind === 'call') {
    const phone = formatPhoneForDial(action.phone || '');
    if (!phone) {
      if (action.href) await options.router.push(action.href);
      return;
    }
    const dialed = await clickToCall(phone);
    if (!dialed && typeof window !== 'undefined') {
      window.location.href = `tel:${phone}`;
    }
    return;
  }

  if ((action.kind === 'email' || action.kind === 'send') && action.email) {
    openEmailComposeFromAstra(
      {
        kind: 'email.send',
        fields: {
          to: action.email,
          subject: '',
          body: '',
          moduleKey: action.moduleKey,
          recordId: action.recordId,
        },
      },
      { relatedTo: action.moduleKey && action.recordId ? { moduleKey: action.moduleKey, recordId: action.recordId } : null },
    );
    return;
  }

  if (action.kind === 'open' && action.href) {
    await options.router.push(action.href);
    return;
  }

  const prompt = String(action.prompt || '').trim();
  if (prompt) await options.ask(prompt);
}
