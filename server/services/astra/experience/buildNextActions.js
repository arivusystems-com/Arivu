'use strict';

/**
 * Actionable next-step buttons for Ask answers.
 * Call / email / open run immediately. Writes still go through Ask + confirm.
 */

const { recordPathFor } = require('../tools/moduleCatalog');

const MAX_ACTIONS = 6;
const DONE_RE = /done|completed|cancelled|canceled|closed|resolved/i;
const MEETING_MODULES = new Set(['people', 'organizations', 'deals', 'cases', 'quotes', 'events']);
const EMAIL_DRAFT_MODULES = new Set(['people', 'organizations', 'deals', 'cases', 'quotes', 'invoices']);

function text(value) {
  return String(value || '').trim();
}

function phoneOf(row) {
  return text(row?.mobile || row?.phone);
}

function emailOf(row) {
  const value = text(row?.email);
  return value.includes('@') ? value : '';
}

function hrefOf(row) {
  if (row?.href) return row.href;
  const moduleKey = text(row?.moduleKey).toLowerCase();
  const id = text(row?.id || row?.recordId);
  return moduleKey && id ? recordPathFor(moduleKey, id) : null;
}

function relatedOf(situation, moduleKey) {
  return (situation?.related || []).filter((row) => row.moduleKey === moduleKey);
}

function nameOf(row, fallback) {
  return text(row?.title || row?.name) || fallback;
}

function isDone(row) {
  return DONE_RE.test(text(row?.status || row?.stage));
}

function wants(answer, query, pattern) {
  return pattern.test(`${answer || ''} ${query || ''}`);
}

function channelOwner(situation, focusRow) {
  const focus = situation?.focus || focusRow || null;
  const people = relatedOf(situation, 'people');
  const orgs = relatedOf(situation, 'organizations');
  const candidates = [];
  if (focus?.moduleKey === 'people' || focus?.moduleKey === 'organizations') candidates.push(focus);
  candidates.push(...people, ...orgs);
  if (focus) candidates.push(focus);
  return {
    phoneRow: candidates.find((row) => phoneOf(row)) || null,
    emailRow: candidates.find((row) => emailOf(row)) || null,
    person: (focus?.moduleKey === 'people' ? focus : null) || people[0] || null,
    org: (focus?.moduleKey === 'organizations' ? focus : null) || orgs[0] || null,
  };
}

function push(actions, item) {
  if (!item?.kind || !item?.id) return;
  if (actions.some((row) => row.id === item.id)) return;
  if (item.kind === 'call' && actions.some((row) => row.kind === 'call')) return;
  if (item.kind === 'email' && actions.some((row) => row.kind === 'email' && row.email && item.email)) return;
  actions.push(item);
}

/**
 * @returns {Array<{
 *   id: string,
 *   kind: 'call'|'email'|'task'|'meeting'|'open'|'update'|'note'|'reply'|'reschedule'|'log'|'send',
 *   name: string,
 *   phone?: string,
 *   email?: string,
 *   href?: string,
 *   prompt?: string,
 *   moduleKey?: string,
 *   recordId?: string,
 * }>}
 */
function buildNextActions({ situation = null, answer = '', query = '', intent = '', focus = null } = {}) {
  const actions = [];
  const sit = situation?.ok ? situation : null;
  const focusRow = sit?.focus || focus || null;
  const moduleKey = text(focusRow?.moduleKey || focusRow?.kind).toLowerCase();
  const recordId = text(focusRow?.id || focusRow?.recordId);
  const recordName = nameOf(focusRow, 'this record');
  const focused = Boolean(moduleKey && recordId);
  const channels = channelOwner(sit, focusRow);
  const phone = phoneOf(channels.phoneRow) || phoneOf(focusRow);
  const email = emailOf(channels.emailRow) || emailOf(focusRow);
  const callName = nameOf(channels.phoneRow, recordName);
  const emailName = nameOf(channels.emailRow, recordName);
  const person = channels.person;
  const personHref = hrefOf(person);

  if (phone) {
    push(actions, {
      id: `call-${channels.phoneRow?.id || recordId || 'party'}`,
      kind: 'call',
      name: callName,
      phone,
      moduleKey: channels.phoneRow?.moduleKey || moduleKey,
      recordId: channels.phoneRow?.id || recordId,
    });
  } else if (person && personHref) {
    push(actions, {
      id: `open-${person.id}`,
      kind: 'open',
      name: nameOf(person, 'contact'),
      href: personHref,
      moduleKey: 'people',
      recordId: person.id,
    });
  }

  if (email) {
    push(actions, {
      id: `email-${channels.emailRow?.id || recordId || 'party'}`,
      kind: 'email',
      name: emailName,
      email,
      moduleKey: focusRow?.moduleKey || moduleKey,
      recordId: recordId || channels.emailRow?.id,
    });
  } else if (focused && EMAIL_DRAFT_MODULES.has(moduleKey)) {
    push(actions, {
      id: `draft-email-${recordId}`,
      kind: 'email',
      name: emailName,
      prompt: `Draft a follow-up email about ${recordName}.`,
      moduleKey,
      recordId,
    });
  }

  if (sit?.signals?.recentInbound?.subject) {
    push(actions, {
      id: `reply-${recordId || 'inbound'}`,
      kind: 'reply',
      name: recordName,
      prompt: `Draft a reply to the inbound email "${sit.signals.recentInbound.subject}" for ${recordName}.`,
      moduleKey,
      recordId,
    });
  }

  if (focused && moduleKey !== 'tasks') {
    push(actions, {
      id: `task-${recordId}`,
      kind: 'task',
      name: recordName,
      prompt: `Create a task to follow up on ${recordName}.`,
      moduleKey,
      recordId,
    });
  }

  if (focused && MEETING_MODULES.has(moduleKey) && moduleKey !== 'events') {
    push(actions, {
      id: `meeting-${recordId}`,
      kind: 'meeting',
      name: recordName,
      prompt: `Schedule a meeting about ${recordName}.`,
      moduleKey,
      recordId,
    });
  }

  if (focused && ['tasks', 'events'].includes(moduleKey) && !isDone(focusRow)) {
    push(actions, {
      id: `complete-${recordId}`,
      kind: 'update',
      name: recordName,
      prompt: moduleKey === 'events' ? 'Mark this event completed.' : 'Mark this task completed.',
      moduleKey,
      recordId,
    });
    push(actions, {
      id: `reschedule-${recordId}`,
      kind: 'reschedule',
      name: recordName,
      prompt: moduleKey === 'events'
        ? `Reschedule this event for ${recordName}.`
        : `Reschedule this task for ${recordName}.`,
      moduleKey,
      recordId,
    });
  }

  if (focused && moduleKey === 'deals' && !isDone(focusRow)) {
    push(actions, {
      id: `update-deal-${recordId}`,
      kind: 'update',
      name: recordName,
      prompt: `Update the stage or next step on deal ${recordName}.`,
      moduleKey,
      recordId,
    });
  }

  if (focused && moduleKey === 'cases' && !isDone(focusRow)) {
    push(actions, {
      id: `update-case-${recordId}`,
      kind: 'update',
      name: recordName,
      prompt: `Update case ${recordName} with the latest status or resolution.`,
      moduleKey,
      recordId,
    });
  }

  if (focused && moduleKey === 'quotes') {
    push(actions, {
      id: `send-quote-${recordId}`,
      kind: 'send',
      name: recordName,
      prompt: `Draft an email to send quote ${recordName}.`,
      moduleKey,
      recordId,
    });
  }

  if (focused && moduleKey === 'invoices') {
    push(actions, {
      id: `send-invoice-${recordId}`,
      kind: 'send',
      name: recordName,
      prompt: `Draft a payment reminder email for invoice ${recordName}.`,
      moduleKey,
      recordId,
    });
  }

  if (focused) {
    push(actions, {
      id: `note-${recordId}`,
      kind: 'note',
      name: recordName,
      prompt: `Add a note on ${recordName}.`,
      moduleKey,
      recordId,
    });
    push(actions, {
      id: `log-${recordId}`,
      kind: 'log',
      name: recordName,
      prompt: `Log a call or activity on ${recordName}.`,
      moduleKey,
      recordId,
    });
  }

  const quote = relatedOf(sit, 'quotes')[0];
  if (quote?.id) {
    push(actions, {
      id: `open-${quote.id}`,
      kind: 'open',
      name: quote.title || 'quote',
      href: hrefOf(quote),
      moduleKey: 'quotes',
      recordId: quote.id,
    });
  }

  const deal = relatedOf(sit, 'deals')[0];
  if (deal?.id && moduleKey !== 'deals') {
    push(actions, {
      id: `open-${deal.id}`,
      kind: 'open',
      name: deal.title || 'deal',
      href: hrefOf(deal),
      moduleKey: 'deals',
      recordId: deal.id,
    });
  }

  const openCase = relatedOf(sit, 'cases').find((row) => !isDone(row));
  if (openCase?.id && moduleKey !== 'cases') {
    push(actions, {
      id: `open-${openCase.id}`,
      kind: 'open',
      name: openCase.title || 'case',
      href: hrefOf(openCase),
      moduleKey: 'cases',
      recordId: openCase.id,
    });
  }

  const invoice = relatedOf(sit, 'invoices')[0];
  if (invoice?.id && moduleKey !== 'invoices') {
    push(actions, {
      id: `open-${invoice.id}`,
      kind: 'open',
      name: invoice.title || 'invoice',
      href: hrefOf(invoice),
      moduleKey: 'invoices',
      recordId: invoice.id,
    });
  }

  if (!focused && !actions.length) return [];

  return rankActions(actions, answer, query, intent).slice(0, MAX_ACTIONS);
}

function rankActions(actions, answer, query, intent) {
  const score = (item) => {
    if (item.kind === 'call' && wants(answer, query, /\b(call|phone|dial|ring)\b/i)) return 100;
    if ((item.kind === 'email' || item.kind === 'reply' || item.kind === 'send')
      && wants(answer, query, /\b(email|reply|write|draft|send)\b/i)) return 95;
    if (item.kind === 'open' && wants(answer, query, /\b(quote|contract|terms|language|invoice|case)\b/i)) return 93;
    if (item.kind === 'meeting' && wants(answer, query, /\b(meet|meeting|schedule|calendar|timeline|signing)\b/i)) return 91;
    if (item.kind === 'task' && wants(answer, query, /\b(task|follow[- ]?up|todo)\b/i)) return 90;
    if (item.kind === 'update' && wants(answer, query, /\b(complete|close|done|mark|stage|status)\b/i)) return 88;
    if (item.kind === 'reschedule' && wants(answer, query, /\b(reschedule|overdue|postpone)\b/i)) return 87;
    if (item.kind === 'note' && wants(answer, query, /\b(note|comment)\b/i)) return 84;
    if (item.kind === 'log' && wants(answer, query, /\b(log|activity)\b/i)) return 83;
    if (intent === 'email_draft' && (item.kind === 'email' || item.kind === 'reply' || item.kind === 'send')) return 92;
    if (item.kind === 'call') return 70;
    if (item.kind === 'email' || item.kind === 'reply') return 65;
    if (item.kind === 'send') return 64;
    if (item.kind === 'task') return 60;
    if (item.kind === 'meeting') return 55;
    if (item.kind === 'update') return 50;
    if (item.kind === 'reschedule') return 48;
    if (item.kind === 'open') return 40;
    if (item.kind === 'note') return 32;
    return 28;
  };
  return [...actions].sort((a, b) => score(b) - score(a));
}

module.exports = {
  buildNextActions,
};
