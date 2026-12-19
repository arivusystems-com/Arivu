/** Reveal an Ask answer in a steady flow, then resolve when the full text is visible. */

function reducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function nextCut(text: string, index: number): number {
  const rest = text.slice(index);
  const word = rest.match(/^\s*\S+/);
  if (!word) return Math.min(text.length, index + 1);
  let cursor = index + word[0].length;
  const bundle = text.length > 900 ? 4 : text.length > 420 ? 2 : 1;
  for (let taken = 1; taken < bundle && cursor < text.length; taken += 1) {
    const more = text.slice(cursor).match(/^\s+\S+/);
    if (!more) break;
    cursor += more[0].length;
  }
  return cursor;
}

export function playAstraAnswer(
  full: string,
  onUpdate: (visible: string) => void,
  isCancelled?: () => boolean,
): Promise<void> {
  const text = String(full || '');
  if (!text || reducedMotion()) {
    onUpdate(text);
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    let index = 0;
    const step = () => {
      if (isCancelled?.()) {
        onUpdate(text);
        resolve();
        return;
      }
      index = nextCut(text, index);
      onUpdate(text.slice(0, index));
      if (index >= text.length) {
        resolve();
        return;
      }
      const shown = text.slice(0, index);
      const pause = /[.!?]["']?\s*$/.test(shown) ? 110 : 32;
      window.setTimeout(step, pause);
    };
    window.setTimeout(step, 40);
  });
}

function messageSelector(messageId: string): string {
  const safeId = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(messageId)
    : messageId.replace(/"/g, '');
  return `[data-astra-message="${safeId}"]`;
}

/** Put the start of a message at the top of its scroll container. */
export function scrollMessageToStart(root: HTMLElement | null, messageId: string): void {
  if (!root) return;
  const el = root.querySelector(messageSelector(messageId));
  if (!(el instanceof HTMLElement)) return;
  const delta = el.getBoundingClientRect().top - root.getBoundingClientRect().top;
  const next = Math.max(0, root.scrollTop + delta - 8);
  if (Math.abs(root.scrollTop - next) > 1) root.scrollTop = next;
}

/** Keep the latest message in view without scrolling into trailing spacer room. */
export function scrollMessagesToEnd(root: HTMLElement | null): void {
  if (!root) return;
  const nodes = root.querySelectorAll('[data-astra-message]');
  const last = nodes[nodes.length - 1];
  if (!(last instanceof HTMLElement)) {
    root.scrollTop = root.scrollHeight;
    return;
  }
  const delta = last.getBoundingClientRect().bottom - root.getBoundingClientRect().bottom;
  root.scrollTop = Math.max(0, root.scrollTop + delta + 12);
}
