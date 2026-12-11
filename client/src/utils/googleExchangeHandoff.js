/**
 * Holds a Google login exchange code in module memory only.
 * The code is stripped from the URL at import time, before Pinia, the router,
 * analytics, or any request. It is never written to storage.
 */

export function createGoogleExchangeHandoff() {
  let pendingCode = null;
  let taken = false;

  function captureFromHash(hash) {
    const raw = String(hash || '');
    const body = raw.startsWith('#') ? raw.slice(1) : raw;
    const params = new URLSearchParams(body);
    if (!params.has('gx')) return null;
    const code = String(params.get('gx') || '').trim();
    params.delete('gx');
    if (code && pendingCode == null && !taken) {
      pendingCode = code;
    }
    const rest = params.toString();
    return rest ? `#${rest}` : '';
  }

  function stripLocation(location, history) {
    const nextHash = captureFromHash(location.hash);
    if (nextHash === null) return false;
    const url = new URL(location.href);
    history.replaceState(history.state, '', `${url.pathname}${url.search}${nextHash}`);
    return true;
  }

  function take() {
    if (taken) return null;
    const code = pendingCode;
    pendingCode = null;
    if (!code) return null;
    taken = true;
    return code;
  }

  return { captureFromHash, stripLocation, take };
}

const handoff = createGoogleExchangeHandoff();

export function captureGoogleExchangeFromHash(hash) {
  return handoff.captureFromHash(hash);
}

export function takeGoogleExchangeCode() {
  return handoff.take();
}

export function stripGoogleExchangeFromLocation() {
  if (typeof window === 'undefined') return false;
  return handoff.stripLocation(window.location, window.history);
}

if (typeof window !== 'undefined') {
  handoff.stripLocation(window.location, window.history);
}
