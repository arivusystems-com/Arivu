/**
 * Sanitize and render inbound/outbound email bodies (full HTML), shared with inbox thread reader.
 */

const URL_PATTERN = /(?:https?:\/\/|www\.)[^\s<>"']+/gi;
const TRAILING_URL_PUNCTUATION = /[.,;:!?)]+$/;
const URL_CONTINUATION_LINE = /^[%A-Za-z0-9._~:/?#[\]@!$&'()*+,;=-]+$/;

export function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function emailBodyLooksLikeHtml(body) {
  return /<[^>]+>/.test(String(body || ''));
}

/** Strip tags for collapsed snippets and search previews. */
export function emailBodyToPlainText(body) {
  return String(body || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeNewlines(text) {
  return String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

function trimUrlMatch(raw) {
  const value = String(raw || '');
  const trimmed = value.replace(TRAILING_URL_PUNCTUATION, '');
  return {
    url: trimmed,
    trailing: value.slice(trimmed.length)
  };
}

function hrefForUrl(url) {
  return /^www\./i.test(url) ? `https://${url}` : url;
}

function isSafeHttpUrl(url) {
  return /^(https?:\/\/|www\.)/i.test(url);
}

/** Rejoin Gmail-style wrapped URLs that continue on the next line with no spaces. */
export function unwrapPlainTextUrls(text) {
  const lines = normalizeNewlines(text).split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    let line = lines[i];
    while (
      i + 1 < lines.length
      && /(?:https?:\/\/|www\.)\S+$/i.test(line.trimEnd())
      && URL_CONTINUATION_LINE.test(String(lines[i + 1] || '').trim())
    ) {
      line = `${line.trimEnd()}${String(lines[i + 1] || '').trim()}`;
      i += 1;
    }
    out.push(line);
  }
  return out.join('\n');
}

function linkifyTextSegment(text, { alreadyEscaped = false } = {}) {
  const source = String(text || '');
  if (!source) return '';
  let html = '';
  let lastIndex = 0;
  source.replace(URL_PATTERN, (match, offset) => {
    html += alreadyEscaped ? source.slice(lastIndex, offset) : escapeHtml(source.slice(lastIndex, offset));
    const { url, trailing } = trimUrlMatch(match);
    if (url && isSafeHttpUrl(url)) {
      const href = alreadyEscaped ? hrefForUrl(url) : escapeHtml(hrefForUrl(url));
      const label = alreadyEscaped ? url : escapeHtml(url);
      html += `<a href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>`;
      html += alreadyEscaped ? trailing : escapeHtml(trailing);
    } else {
      html += alreadyEscaped ? match : escapeHtml(match);
    }
    lastIndex = offset + match.length;
    return match;
  });
  html += alreadyEscaped ? source.slice(lastIndex) : escapeHtml(source.slice(lastIndex));
  return html;
}

/** Turn bare URLs in HTML text nodes into anchors, leaving existing tags and links intact. */
export function linkifyHtmlUrls(html) {
  const raw = String(html || '');
  if (!raw) return '';
  const parts = raw.split(/(<[^>]+>)/g);
  let anchorDepth = 0;
  return parts.map((part) => {
    if (part.startsWith('<')) {
      if (/^<a\b/i.test(part)) anchorDepth += 1;
      if (/^<\/a\s*>/i.test(part)) anchorDepth = Math.max(0, anchorDepth - 1);
      return part;
    }
    if (anchorDepth > 0) return part;
    return linkifyTextSegment(part, { alreadyEscaped: true });
  }).join('');
}

/**
 * Permissive sanitizer for real email HTML (tables, images, inline styles on allowed elements).
 * Strips scripts, event handlers, and javascript: URLs.
 */
export function sanitizeEmailHtml(html) {
  const raw = String(html || '');
  if (!raw.trim()) return '';

  if (typeof document === 'undefined') {
    return raw.replace(/<script[\s\S]*?<\/script>/gi, '');
  }

  const parser = new DOMParser();
  const doc = parser.parseFromString(raw, 'text/html');
  doc.querySelectorAll('script,style,iframe,object,embed,link,meta').forEach((el) => el.remove());
  doc.querySelectorAll('*').forEach((el) => {
    [...el.attributes].forEach((attr) => {
      const name = attr.name.toLowerCase();
      const value = String(attr.value || '');
      if (name.startsWith('on')) {
        el.removeAttribute(attr.name);
        return;
      }
      if ((name === 'href' || name === 'src') && /^\s*javascript:/i.test(value)) {
        el.removeAttribute(attr.name);
      }
    });
    if (el.tagName === 'A') {
      el.setAttribute('target', '_blank');
      el.setAttribute('rel', 'noopener noreferrer');
    }
  });
  return doc.body.innerHTML || '';
}

/**
 * Render email body: HTML emails sanitized; plain text wrapped with line breaks.
 * Bare URLs become clickable links in both plain-text and HTML bodies.
 */
export function renderEmailMessageBody(body, { emptyLabel = '(no content)' } = {}) {
  const raw = String(body || '').trim();
  if (!raw) return `<p class="text-gray-400">${escapeHtml(emptyLabel)}</p>`;
  if (emailBodyLooksLikeHtml(raw)) {
    const clean = sanitizeEmailHtml(raw);
    const linked = linkifyHtmlUrls(clean);
    return linked || `<p class="text-gray-400">${escapeHtml(emptyLabel)}</p>`;
  }
  const unwrapped = unwrapPlainTextUrls(raw);
  return `<p>${linkifyTextSegment(unwrapped).replace(/\n/g, '<br>')}</p>`;
}
