import DOMPurify from 'dompurify';
import {
  sanitizeRichDescriptionHtml,
  ALLOWED_RICH_DESCRIPTION_TAGS,
  ALLOWED_RICH_DESCRIPTION_ATTR
} from '@/utils/richDescriptionHtml';
import { formatUserDateTime } from '@/utils/localeFormat';

export function formatContentVersionDate(date) {
  if (!date) return '';
  return formatUserDateTime(date) || '';
}

export function getPlainTextFromHtml(html) {
  if (!html || typeof html !== 'string') return '';
  return html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

export function diffWordsToHtml(oldText, newText) {
  const oldParts = String(oldText || '').split(/(\s+)/);
  const newParts = String(newText || '').split(/(\s+)/);
  const escape = (value) => {
    const el = document.createElement('div');
    el.textContent = value;
    return el.innerHTML;
  };
  const result = [];
  let oldIndex = 0;
  let newIndex = 0;
  while (oldIndex < oldParts.length || newIndex < newParts.length) {
    if (oldIndex < oldParts.length && newIndex < newParts.length && oldParts[oldIndex] === newParts[newIndex]) {
      result.push(escape(oldParts[oldIndex]));
      oldIndex += 1;
      newIndex += 1;
      continue;
    }
    if (newIndex < newParts.length && !oldParts.slice(oldIndex).includes(newParts[newIndex])) {
      result.push(`<ins class="bg-green-100 dark:bg-green-900/30 text-green-900 dark:text-green-200 no-underline">${escape(newParts[newIndex])}</ins>`);
      newIndex += 1;
      continue;
    }
    if (oldIndex < oldParts.length) {
      result.push(`<del class="bg-red-100 dark:bg-red-900/30 text-red-900 dark:text-red-200 line-through">${escape(oldParts[oldIndex])}</del>`);
      oldIndex += 1;
      continue;
    }
    if (newIndex < newParts.length) {
      result.push(`<ins class="bg-green-100 dark:bg-green-900/30 text-green-900 dark:text-green-200 no-underline">${escape(newParts[newIndex])}</ins>`);
      newIndex += 1;
    }
  }
  return result.join('');
}

export function buildContentVersionHistoryList({ record, versions, currentContent, currentUserName }) {
  if (!record) return [];
  const current = {
    isCurrent: true,
    createdAt: record.updatedAt || record.createdAt || new Date(),
    createdBy: null,
    content: currentContent ?? ''
  };
  const list = [{ ...current, createdBy: currentUserName || 'You' }];
  (versions || []).forEach((version) => {
    list.push({
      isCurrent: false,
      createdAt: version.createdAt,
      createdBy: version.createdBy,
      content: version.content
    });
  });
  return list;
}

export function getSelectedVersionContent(historyList, selectedIndex) {
  const selected = historyList[selectedIndex];
  const raw = String(selected?.content || '');
  if (!raw.trim()) return '';
  return sanitizeRichDescriptionHtml(raw);
}

export function getVersionDiffHtml(historyList, selectedIndex) {
  if (historyList.length <= 1 || selectedIndex <= 0) return '';
  const currentVersion = historyList[0];
  const selectedVersion = historyList[selectedIndex];
  if (!currentVersion || !selectedVersion) return '';
  const oldPlain = getPlainTextFromHtml(selectedVersion.content);
  const newPlain = getPlainTextFromHtml(currentVersion.content);
  const diffHtml = diffWordsToHtml(oldPlain, newPlain);
  return DOMPurify.sanitize(diffHtml, { ALLOWED_TAGS: ['ins', 'del'], ALLOWED_ATTR: ['class'] });
}

/** Activity logs use "Empty" for null values — normalize before plain-text diff. */
function normalizeActivityLogDisplayValue(value) {
  if (value === undefined || value === null || value === '') return '';
  const str = String(value).trim();
  if (str === 'Empty') return '';
  return str;
}

/**
 * Word-level diff HTML for description (and other rich-text) field changes in activity feeds.
 * @param {*} fromValue
 * @param {*} toValue
 * @returns {string|null}
 */
export function buildDescriptionActivityDiffHtml(fromValue, toValue) {
  return buildDescriptionActivityDiff(fromValue, toValue).diffHtml;
}

/**
 * @param {*} html
 * @returns {string[]}
 */
export function extractDescriptionImageSrcs(html) {
  const raw = normalizeActivityLogDisplayValue(html);
  if (!raw) return [];
  const srcs = [];
  const re = /<img\b[^>]*\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
  let match = re.exec(raw);
  while (match) {
    const src = String(match[1] || match[2] || match[3] || '').replace(/&amp;/gi, '&').trim();
    if (src) srcs.push(src);
    match = re.exec(raw);
  }
  return srcs;
}

/**
 * @param {*} fromValue
 * @param {*} toValue
 * @returns {{ type: 'added'|'removed', src: string }[]}
 */
export function buildDescriptionImageChanges(fromValue, toValue) {
  const fromSrcs = extractDescriptionImageSrcs(fromValue);
  const toSrcs = extractDescriptionImageSrcs(toValue);
  const fromCounts = new Map();
  fromSrcs.forEach((src) => fromCounts.set(src, (fromCounts.get(src) || 0) + 1));
  const toCounts = new Map();
  toSrcs.forEach((src) => toCounts.set(src, (toCounts.get(src) || 0) + 1));

  const changes = [];
  const allSrcs = new Set([...fromCounts.keys(), ...toCounts.keys()]);
  allSrcs.forEach((src) => {
    const fromCount = fromCounts.get(src) || 0;
    const toCount = toCounts.get(src) || 0;
    for (let i = 0; i < toCount - fromCount; i += 1) {
      changes.push({ type: 'added', src });
    }
    for (let i = 0; i < fromCount - toCount; i += 1) {
      changes.push({ type: 'removed', src });
    }
  });
  return changes;
}

const LIST_TAGS = new Set(['UL', 'OL']);

function escapeHtmlText(value) {
  const el = document.createElement('div');
  el.textContent = value;
  return el.innerHTML;
}

/** Legacy plain-text values (no tags) become one paragraph per line. */
function toRichDescriptionHtml(value) {
  const raw = normalizeActivityLogDisplayValue(value);
  if (!raw) return '';
  if (!/<[a-z][^>]*>/i.test(raw)) {
    return raw
      .split('\n')
      .map((line) => `<p>${escapeHtmlText(line)}</p>`)
      .join('');
  }
  return sanitizeRichDescriptionHtml(raw);
}

/**
 * Top-level blocks of rich HTML; list items are flattened so individual
 * bullets diff independently and are regrouped into their list on render.
 * @returns {{ list: string|null, el: Element, key: string }[]}
 */
function flattenDescriptionBlocks(html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const blocks = [];
  Array.from(tpl.content.childNodes).forEach((node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      if (!node.textContent.trim()) return;
      const p = document.createElement('p');
      p.textContent = node.textContent;
      blocks.push({ list: null, el: p });
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    if (LIST_TAGS.has(node.tagName)) {
      Array.from(node.children).forEach((li) => {
        blocks.push({ list: node.tagName.toLowerCase(), el: li });
      });
      return;
    }
    blocks.push({ list: null, el: node });
  });
  return blocks.map((block) => ({ ...block, key: `${block.list || ''}|${block.el.outerHTML}` }));
}

/** LCS over block keys → ordered same/removed/added ops. */
function diffDescriptionBlocks(fromBlocks, toBlocks) {
  const n = fromBlocks.length;
  const m = toBlocks.length;
  const lcs = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      lcs[i][j] = fromBlocks[i].key === toBlocks[j].key
        ? lcs[i + 1][j + 1] + 1
        : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const ops = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (fromBlocks[i].key === toBlocks[j].key) {
      ops.push({ type: 'same', block: toBlocks[j] });
      i += 1;
      j += 1;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      ops.push({ type: 'removed', block: fromBlocks[i] });
      i += 1;
    } else {
      ops.push({ type: 'added', block: toBlocks[j] });
      j += 1;
    }
  }
  while (i < n) ops.push({ type: 'removed', block: fromBlocks[i++] });
  while (j < m) ops.push({ type: 'added', block: toBlocks[j++] });
  return ops;
}

const isTextOnlyBlock = (el) => !el.querySelector('img') && el.tagName !== 'IMG';

/**
 * Collapse removed+added runs of the same text block type into a single
 * in-place word diff, so a small edit inside a paragraph reads naturally.
 */
function pairEditedBlocks(ops) {
  const result = [];
  let idx = 0;
  while (idx < ops.length) {
    if (ops[idx].type !== 'removed') {
      result.push(ops[idx]);
      idx += 1;
      continue;
    }
    const removed = [];
    while (idx < ops.length && ops[idx].type === 'removed') removed.push(ops[idx++]);
    const added = [];
    while (idx < ops.length && ops[idx].type === 'added') added.push(ops[idx++]);
    const pairCount = Math.min(removed.length, added.length);
    for (let k = 0; k < pairCount; k += 1) {
      const from = removed[k].block;
      const to = added[k].block;
      const pairable = from.list === to.list
        && from.el.tagName === to.el.tagName
        && isTextOnlyBlock(from.el)
        && isTextOnlyBlock(to.el);
      if (pairable) {
        result.push({ type: 'changed', from, block: to });
      } else {
        result.push(removed[k], added[k]);
      }
    }
    result.push(...removed.slice(pairCount), ...added.slice(pairCount));
  }
  return result;
}

function renderDescriptionDiffOps(ops) {
  const out = document.createElement('div');
  let currentList = null;
  ops.forEach((op) => {
    let node;
    if (op.type === 'changed') {
      node = document.createElement(op.block.el.tagName.toLowerCase());
      node.innerHTML = diffWordsToHtml(op.from.el.textContent || '', op.block.el.textContent || '');
    } else {
      node = op.block.el.cloneNode(true);
      if (op.type === 'added') node.classList.add('diff-added');
      if (op.type === 'removed') node.classList.add('diff-removed');
    }
    if (op.block.list) {
      if (!currentList || currentList.tag !== op.block.list) {
        const listEl = document.createElement(op.block.list);
        out.appendChild(listEl);
        currentList = { tag: op.block.list, el: listEl };
      }
      currentList.el.appendChild(node);
    } else {
      currentList = null;
      out.appendChild(node);
    }
  });
  return out.innerHTML;
}

/**
 * Rich description diff: renders the description as it looks on the record
 * (headings, lists, inline images) with added/removed blocks highlighted.
 * @param {*} fromValue
 * @param {*} toValue
 * @returns {{ diffHtml: string|null, imageChanges: { type: 'added'|'removed', src: string }[] }}
 */
export function buildDescriptionActivityDiff(fromValue, toValue) {
  const fromHtml = toRichDescriptionHtml(fromValue);
  const toHtml = toRichDescriptionHtml(toValue);
  if (!fromHtml && !toHtml) return { diffHtml: null, imageChanges: [] };

  const ops = pairEditedBlocks(
    diffDescriptionBlocks(flattenDescriptionBlocks(fromHtml), flattenDescriptionBlocks(toHtml))
  );
  const diffHtml = DOMPurify.sanitize(renderDescriptionDiffOps(ops), {
    ALLOWED_TAGS: [...ALLOWED_RICH_DESCRIPTION_TAGS, 'ins', 'del'],
    ALLOWED_ATTR: [...ALLOWED_RICH_DESCRIPTION_ATTR, 'loading']
  });
  return {
    diffHtml: diffHtml || null,
    imageChanges: []
  };
}

/**
 * @param {string} action
 * @param {{ field?: string }|null|undefined} details
 * @returns {boolean}
 */
export function isDescriptionActivityFieldChange(action, details) {
  if (action !== 'field_changed') return false;
  const field = String(details?.field || '')
    .toLowerCase()
    .replace(/[_-]/g, '');
  return (
    field === 'description'
    || field === 'body'
    || field === 'content'
    || field === 'richcontent'
    || field === 'notes'
    || field === 'message'
  );
}
