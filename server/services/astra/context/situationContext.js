'use strict';

/**
 * situationContext — rich grounding for a focused CRM record.
 *
 * Loads the record, related records, recent activity (focus + key related),
 * and recent emails so Astra can reason about the *situation* instead of
 * dumping list-query results.
 */

const { getRecordContext } = require('../../recordContextService');
const { resolveModel, getModule, recordPathFor } = require('../tools/moduleCatalog');
const { getRecordActivityLogs } = require('../../../utils/recordActivityLogger');

const { expandRelatedRecords } = require('./expandRelatedRecords');

const APP_KEY_BY_MODULE = Object.freeze({
  people: 'sales',
  organizations: 'sales',
  deals: 'sales',
  quotes: 'sales',
  tasks: 'sales',
  events: 'sales',
  items: 'sales',
  cases: 'helpdesk',
  documents: 'sales',
});

function appKeyFor(moduleKey) {
  const mk = String(moduleKey || '').toLowerCase();
  const fromCatalog = getModule(mk)?.appKey;
  return String(fromCatalog || APP_KEY_BY_MODULE[mk] || 'sales').toLowerCase();
}

function titleOf(row) {
  if (!row || typeof row !== 'object') return '';
  if (row.name) return String(row.name).trim();
  if (row.title) return String(row.title).trim();
  if (row.eventName) return String(row.eventName).trim();
  if (row.label) return String(row.label).trim();
  const person = [row.first_name, row.last_name, row.firstName, row.lastName].filter(Boolean).join(' ').trim();
  if (person) return person;
  if (row.email) return String(row.email).trim();
  if (row.quoteNumber) return String(row.quoteNumber).trim();
  return '';
}

async function hydrateContactChannels(related = [], organizationId, deps = {}) {
  const peopleIds = related.filter((row) => row.moduleKey === 'people' && row.id).map((row) => row.id);
  const orgIds = related.filter((row) => row.moduleKey === 'organizations' && row.id).map((row) => row.id);
  if (!peopleIds.length && !orgIds.length) return related;
  const People = resolveModel('people', deps);
  const Organization = resolveModel('organizations', deps);
  const byKey = new Map();
  try {
    if (People && peopleIds.length) {
      let q = People.find({
        _id: { $in: peopleIds },
        organizationId,
        deletedAt: null,
      }).select('email phone mobile first_name last_name');
      if (q && typeof q.lean === 'function') q = q.lean();
      const rows = await q;
      for (const row of rows || []) {
        byKey.set(`people:${row._id}`, row);
      }
    }
    if (Organization && orgIds.length) {
      const orgFilter = { _id: { $in: orgIds }, deletedAt: null };
      if (Organization.schema?.paths?.organizationId) orgFilter.organizationId = organizationId;
      let q = Organization.find(orgFilter).select('email phone name');
      if (q && typeof q.lean === 'function') q = q.lean();
      const rows = await q;
      for (const row of rows || []) {
        byKey.set(`organizations:${row._id}`, row);
      }
    }
  } catch {
    return related;
  }
  return related.map((row) => {
    const hit = byKey.get(`${row.moduleKey}:${row.id}`);
    if (!hit) return row;
    return {
      ...row,
      email: row.email || hit.email || null,
      phone: row.phone || hit.phone || hit.mobile || null,
      mobile: row.mobile || hit.mobile || null,
    };
  });
}

function flattenRelated(relationships = [], { perRel = 12, max = 40 } = {}) {
  const out = [];
  for (const rel of relationships || []) {
    const moduleKey = String(
      rel.targetModuleKey
      || rel.target?.moduleKey
      || rel.moduleKey
      || '',
    ).toLowerCase();
    const records = Array.isArray(rel.records) ? rel.records : [];
    for (const row of records.slice(0, perRel)) {
      const id = String(row._id || row.id || row.recordId || '').trim();
      if (!id) continue;
      out.push({
        relationshipKey: rel.relationshipKey || rel.label || rel.name || '',
        moduleKey: moduleKey || String(row.moduleKey || '').toLowerCase(),
        id,
        title: titleOf(row) || 'Untitled',
        status: row.status || row.stage || null,
        stage: row.stage || null,
        amount: row.amount ?? null,
        subtitle: [row.quoteNumber, row.stage, row.status, row.email].filter(Boolean).join(' · ') || null,
        href: recordPathFor(moduleKey || row.moduleKey, id),
        email: row.email || null,
        phone: row.phone || row.mobile || null,
        mobile: row.mobile || null,
      });
      if (out.length >= max) return out;
    }
  }
  return out;
}

function compactActivity(entry, source) {
  const at = entry.timestamp || entry.createdAt || entry.at || null;
  const action = entry.action || entry.type || 'activity';
  const message = entry.message
    || entry.payload?.message
    || entry.payload?.body
    || entry.details?.message
    || '';
  const actor = entry.user || entry.actor || entry.userName || '';
  return {
    at: at ? new Date(at).toISOString() : null,
    action: String(action),
    message: String(message || '').slice(0, 180),
    actor: typeof actor === 'string' ? actor : '',
    source,
  };
}

async function loadNativeActivityLogs(moduleKey, recordId, organizationId, deps = {}, limit = 12) {
  try {
    const logs = await getRecordActivityLogs({ organizationId, moduleKey, recordId, limit });
    return logs
      .reverse()
      .map((e) => compactActivity({
        ...e,
        message: e.message || e.action || '',
      }, moduleKey));
  } catch {
    return [];
  }
}

async function loadCommunications(moduleKey, recordId, organizationId, deps = {}, limit = 10) {
  try {
    const mongoose = require('mongoose');
    const Communication = deps?.models?.Communication || require('../../../models/Communication');
    const oid = mongoose.Types.ObjectId.isValid(recordId)
      ? new mongoose.Types.ObjectId(recordId)
      : recordId;
    const rows = await Communication.find({
      organizationId,
      $or: [
        { 'relatedTo.moduleKey': moduleKey, 'relatedTo.recordId': oid },
        { 'relatedTo.moduleKey': moduleKey, 'relatedTo.recordId': String(recordId) },
      ],
    })
      .sort({ sentAt: -1, receivedAt: -1, createdAt: -1 })
      .limit(limit)
      .select('subject direction status sentAt receivedAt createdAt body')
      .lean();
    return (rows || []).map((r) => ({
      subject: r.subject || '(no subject)',
      direction: r.direction || '',
      status: r.status || '',
      body: String(r.body || '').slice(0, 400),
      at: (r.sentAt || r.receivedAt || r.createdAt)
        ? new Date(r.sentAt || r.receivedAt || r.createdAt).toISOString()
        : null,
    }));
  } catch {
    return [];
  }
}

async function loadRecordGraph(organizationId, moduleKey, recordId) {
  const candidates = [
    appKeyFor(moduleKey),
    'sales',
    'platform',
    'helpdesk',
    'SALES',
    'PLATFORM',
  ].map((k) => String(k).toLowerCase());
  const tried = new Set();
  for (const appKey of candidates) {
    if (tried.has(appKey)) continue;
    tried.add(appKey);
    try {
      const full = await getRecordContext(organizationId, appKey, moduleKey, recordId);
      const relatedCount = Array.isArray(full?.relationships)
        ? full.relationships.reduce((n, r) => n + (Array.isArray(r.records) ? r.records.length : 0), 0)
        : 0;
      if (full?.record || relatedCount > 0) return full;
    } catch {
      /* try next app key */
    }
  }
  return null;
}

function pickRelatedForDeepActivity(related = []) {
  const priority = ['quotes', 'deals', 'cases', 'organizations', 'people', 'events', 'tasks'];
  const picked = [];
  for (const mk of priority) {
    for (const row of related) {
      if (row.moduleKey === mk && !picked.find((p) => p.id === row.id)) {
        picked.push(row);
        if (picked.length >= 8) return picked;
      }
    }
  }
  return picked;
}

function shortLabel(title, max = 36) {
  const t = String(title || '').trim();
  if (!t) return 'this record';
  if (t.length <= max) return t;
  return `${t.slice(0, max - 1).trim()}…`;
}

function firstNameFrom(fullName) {
  const parts = String(fullName || '').trim().split(/\s+/).filter(Boolean);
  const skip = new Set(['mr', 'mrs', 'ms', 'dr', 'miss']);
  while (parts.length) {
    const token = parts[0].toLowerCase().replace(/\./g, '');
    if (skip.has(token)) {
      parts.shift();
      continue;
    }
    break;
  }
  return parts[0] || String(fullName || '').trim() || 'them';
}

function daysSince(iso) {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.round((Date.now() - t) / (24 * 60 * 60 * 1000)));
}

function isDoneStatus(status) {
  return /^(done|completed|cancelled|canceled|closed|resolved)$/i.test(String(status || '').trim())
    || /\b(completed|cancelled|canceled|resolved)\b/i.test(String(status || ''));
}

function isClosedDeal(row) {
  return /won|lost|closed/i.test(String(row?.status || ''));
}

async function isFocusClosed(moduleKey, record, organizationId) {
  if (!record || !Object.keys(record).length) return false;
  try {
    const { isLifecycleClosed } = require('../../closedRecordsService');
    if (await isLifecycleClosed(moduleKey, record, { organizationId })) return true;
  } catch {
    /* config unavailable — fall back to status text */
  }
  return moduleKey === 'deals' ? isClosedDeal({ status: `${record.stage || ''} ${record.status || ''}` }) : false;
}

/** `moduleKey:id` reference used for read-time permission checks. */
function refOf(row) {
  return `${String(row?.moduleKey || '').toLowerCase()}:${String(row?.id || '')}`;
}

function outcomeOf(record) {
  const text = `${record?.stage || ''} ${record?.status || ''}`;
  if (/\bwon\b/i.test(text)) return 'won';
  if (/\blost\b/i.test(text)) return 'lost';
  return null;
}

function focusRow(focus) {
  if (!focus) return null;
  return {
    id: focus.id || 'focus',
    moduleKey: String(focus.moduleKey || '').toLowerCase(),
    title: focus.title || focus.name || 'this record',
    status: focus.status || focus.stage || null,
    stage: focus.stage || null,
    subtitle: focus.subtitle || [focus.stage, focus.status].filter(Boolean).join(' · ') || null,
  };
}

function deriveSignals(focus, related, activities, communications) {
  const focusModule = String(focus?.moduleKey || '').toLowerCase();
  const self = focusRow(focus);
  const pool = self ? [self, ...related.filter((row) => String(row.id) !== String(self.id))] : related;
  const expiredQuotes = pool.filter((r) => {
    if (!String(r.moduleKey || '').includes('quote')) return false;
    return /expir/i.test(`${r.status || ''} ${r.subtitle || ''} ${r.title || ''}`);
  });
  const openQuotes = pool.filter((r) => {
    if (!String(r.moduleKey || '').includes('quote')) return false;
    return !/expir|rejected|cancelled|canceled|won|lost/i.test(String(r.status || ''));
  });
  const openDeals = pool.filter((r) => r.moduleKey === 'deals' && !isClosedDeal(r));
  const negotiationDeals = pool.filter((r) => r.moduleKey === 'deals'
    && /negotiat|proposal|quote/i.test(`${r.status || ''} ${r.stage || ''} ${r.subtitle || ''}`));
  const openCases = pool.filter((r) => r.moduleKey === 'cases'
    && !/closed|resolved|done/i.test(String(r.status || '')));
  const upcomingEvents = pool.filter((r) => r.moduleKey === 'events');
  const orgs = related.filter((r) => r.moduleKey === 'organizations');
  const people = related.filter((r) => r.moduleKey === 'people');
  const openTasks = pool.filter((r) => r.moduleKey === 'tasks' && !isDoneStatus(r.status));
  const recentEmail = communications[0] || null;
  const recentInbound = communications.find((c) => String(c.direction || '').toLowerCase() === 'inbound') || null;
  const recentActivity = activities[0] || null;
  const quietDays = daysSince(recentActivity?.at || recentEmail?.at);
  const dueMs = focus?.dueDate ? new Date(focus.dueDate).getTime() : NaN;
  return {
    focusId: focus?.id ? String(focus.id) : null,
    focusTitle: focus?.title || focus?.name || 'this record',
    focusModule,
    focusClosed: Boolean(focus?.closed),
    focusOutcome: focus?.outcome || null,
    focusUpdatedAt: focus?.updatedAt || null,
    focusStatus: focus?.status || null,
    focusStage: focus?.stage || null,
    focusDueDate: focus?.dueDate || null,
    focusStartDateTime: focus?.startDateTime || null,
    focusOverdue: Number.isFinite(dueMs) && dueMs < Date.now() && !isDoneStatus(focus?.status),
    expiredQuotes,
    openQuotes,
    openDeals,
    negotiationDeals,
    openCases,
    upcomingEvents,
    orgs,
    people,
    openTasks,
    recentEmail,
    recentInbound,
    recentActivity,
    quietDays,
    relatedCount: related.length,
    activityCount: activities.length,
    emailCount: communications.length,
  };
}

/**
 * Ranked, practical suggestion cards for NBA + follow-up chips.
 * Cards are signal-driven; generic fillers only when signals are thin.
 * @returns {Array<{ id: string, title: string, prompt: string, rationale: string, priority: number, risk: string, iconKey: string }>}
 */
function derivePracticalSuggestionCards(signals) {
  const name = signals.focusTitle || 'this record';
  const moduleKey = String(signals.focusModule || '').toLowerCase();
  const partyName = moduleKey === 'people'
    ? firstNameFrom(name)
    : (signals.people?.[0]?.title ? firstNameFrom(signals.people[0].title) : shortLabel(name, 24));
  /** @type {Array<{ id: string, title: string, prompt: string, rationale: string, priority: number, risk: string, iconKey: string }>} */
  const items = [];

  const closed = Boolean(signals.focusClosed);
  const focusRef = signals.focusId ? [refOf({ moduleKey, id: signals.focusId })] : [];
  const push = (item) => {
    if (!item?.prompt || !item?.title) return;
    if (items.some((x) => x.prompt === item.prompt || x.id === item.id)) return;
    const refs = [...new Set([...focusRef, ...(item.refRecordIds || [])])];
    items.push({ ...item, refRecordIds: refs });
  };

  if (moduleKey === 'tasks' && !isDoneStatus(signals.focusStatus)) {
    const due = signals.focusDueDate ? String(signals.focusDueDate).slice(0, 10) : '';
    push({
      id: 'focus-task',
      title: signals.focusOverdue
        ? `Complete or reschedule ${shortLabel(name, 36)}`
        : `Finish ${shortLabel(name, 36)}`,
      prompt: signals.focusOverdue
        ? `This task "${name}" is overdue${due ? ` (due ${due})` : ''}. What should I do to complete or reschedule it, using the description and related records?`
        : `What should I do next to finish the task "${name}"? Use the description, status, and related records.`,
      rationale: signals.focusOverdue
        ? `Overdue${due ? ` since ${due}` : ''} — still ${signals.focusStatus || 'open'}.`
        : `Status: ${signals.focusStatus || 'open'}.`,
      priority: 110,
      risk: 'read',
      iconKey: 'task',
    });
    push({
      id: 'focus-task-next',
      title: `Next step on ${shortLabel(name, 36)}`,
      prompt: `What is the single best next action on the task "${name}" right now?`,
      rationale: 'Stay on the open task.',
      priority: 104,
      risk: 'read',
      iconKey: 'bolt',
    });
  }

  if (moduleKey === 'events') {
    const startMs = signals.focusStartDateTime ? new Date(signals.focusStartDateTime).getTime() : NaN;
    const past = Number.isFinite(startMs) && startMs < Date.now();
    push({
      id: 'focus-event',
      title: past ? `Close out ${shortLabel(name, 24)}` : `Prep for ${shortLabel(name, 24)}`,
      prompt: past
        ? `The event "${name}" has already happened. Summarize it and recommend whether to mark it completed, add notes, or schedule a follow-up.`
        : `Help me prepare for "${name}". Use related deals, quotes, and recent emails for talking points.`,
      rationale: past ? 'This meeting is in the past.' : 'Upcoming conversation — walk in prepared.',
      priority: 110,
      risk: 'read',
      iconKey: 'calendar',
    });
  }

  if (moduleKey === 'cases' && !isDoneStatus(signals.focusStatus)) {
    push({
      id: 'focus-case',
      title: `Reply on ${shortLabel(name, 24)}`,
      prompt: `Suggest a customer-ready reply for open case "${name}", grounded on recent activity.`,
      rationale: 'This case still needs a response.',
      priority: 110,
      risk: 'write',
      iconKey: 'ticket',
    });
  }

  if (moduleKey === 'cases' && closed) {
    push({
      id: 'closed-case-csat',
      title: `Check satisfaction on ${shortLabel(name, 24)}`,
      prompt: `Case "${name}" is closed. Draft a short customer satisfaction follow-up confirming the issue is resolved.`,
      rationale: `Case closed${signals.focusStatus ? ` (${signals.focusStatus})` : ''} — confirm the customer is happy.`,
      priority: 108,
      risk: 'write',
      iconKey: 'ticket',
    });
  }

  if (moduleKey === 'deals' && closed && signals.focusOutcome === 'won') {
    push({
      id: 'won-handoff',
      title: `Kick off onboarding for ${shortLabel(name, 24)}`,
      prompt: `Deal "${name}" is Closed Won. Create a handoff/onboarding plan using related contacts, quotes, and recent activity.`,
      rationale: 'Deal won — a clean handoff protects the relationship.',
      priority: 110,
      risk: 'read',
      iconKey: 'briefcase',
    });
    push({
      id: 'won-thanks',
      title: `Thank ${partyName} for the win`,
      prompt: `Draft a short thank-you email for closing deal "${name}" and outline the next steps for onboarding.`,
      rationale: 'Deal won — confirm next steps with the customer.',
      priority: 100,
      risk: 'write',
      iconKey: 'envelope',
    });
    push({
      id: 'won-renewal',
      title: `Plan renewal for ${shortLabel(name, 24)}`,
      prompt: `Deal "${name}" is Closed Won. Recommend a renewal or upsell follow-up date and create a task for it.`,
      rationale: 'Set the next commercial touchpoint early.',
      priority: 90,
      risk: 'write',
      iconKey: 'task',
    });
  } else if (moduleKey === 'deals' && closed && signals.focusOutcome === 'lost') {
    push({
      id: 'lost-reason',
      title: `Record loss reason for ${shortLabel(name, 24)}`,
      prompt: `Deal "${name}" is Closed Lost. Summarize the likely loss reason from activity and emails, and draft a note for the record.`,
      rationale: 'Deal lost — capture why while it is fresh.',
      priority: 110,
      risk: 'write',
      iconKey: 'briefcase',
    });
    push({
      id: 'lost-reengage',
      title: `Set re-engage date for ${partyName}`,
      prompt: `Deal "${name}" is Closed Lost. Recommend a sensible re-engagement date and create a follow-up task.`,
      rationale: 'Keep the door open for a future opportunity.',
      priority: 88,
      risk: 'write',
      iconKey: 'task',
    });
  }

  if (moduleKey === 'deals' && !closed) {
    const stage = signals.focusStage || signals.focusStatus || 'open';
    push({
      id: 'focus-deal',
      title: /negotiat|proposal/i.test(String(stage))
        ? `Unblock ${shortLabel(name, 24)}`
        : `Advance ${shortLabel(name, 24)}`,
      prompt: `What's blocking "${name}"? Use related quotes, emails, and activity to recommend the single best next action.`,
      rationale: String(stage),
      priority: 110,
      risk: 'read',
      iconKey: 'briefcase',
    });
  }

  const quoteFocus = ['deals', 'quotes', 'people', 'organizations'].includes(moduleKey);
  if (quoteFocus) {
    for (const q of signals.expiredQuotes.slice(0, moduleKey === 'quotes' ? 1 : 2)) {
      const label = shortLabel(q.title, 28);
      const num = q.subtitle && /QT-/i.test(q.subtitle) ? ` (${q.subtitle.split('·')[0].trim()})` : '';
      push({
        id: `expired-email-${q.id}`,
        title: `Email ${partyName} about ${label}`,
        prompt: `Draft an email about the expired quote "${q.title}"${num} on ${name}. Reference the quote, propose revising or renewing it, and suggest a short call.`,
        rationale: 'Quote expired — reopen the conversation before the deal cools.',
        refRecordIds: [refOf(q)],
        priority: moduleKey === 'quotes' ? 108 : 100,
        risk: 'write',
        iconKey: 'envelope',
      });
      push({
        id: `expired-next-${q.id}`,
        title: `Next step for ${label}`,
        prompt: `Given expired quote "${q.title}"${num} on ${name}, what is the best practical next step — revise, re-send, discount, or close it out?`,
        rationale: 'Decide disposition before pipeline stalls.',
        refRecordIds: [refOf(q)],
        priority: moduleKey === 'quotes' ? 106 : 96,
        risk: 'read',
        iconKey: 'document',
      });
    }
  }

  const relatedDealCards = ['people', 'organizations', 'tasks', 'cases', 'events', 'quotes'].includes(moduleKey);
  if (relatedDealCards) {
    for (const d of (signals.negotiationDeals.length ? signals.negotiationDeals : signals.openDeals).slice(0, 1)) {
      if (moduleKey === 'deals') continue;
      const label = shortLabel(d.title, 28);
      push({
        id: `deal-block-${d.id}`,
        title: `Open related deal ${label}`,
        prompt: `What's blocking related deal "${d.title}" while I am on ${name}? Recommend the single best next action.`,
        rationale: d.subtitle || d.stage || d.status || 'Related deal needs a push.',
        refRecordIds: [refOf(d)],
        priority: 70,
        risk: 'read',
        iconKey: 'briefcase',
      });
    }
  } else if (moduleKey === 'deals' && !closed) {
    push({
      id: 'deal-update-focus',
      title: `Update email on ${shortLabel(name, 24)}`,
      prompt: `Draft a concise status-update email about deal "${name}"${signals.focusStage ? ` (${signals.focusStage})` : ''}.`,
      rationale: 'Keep stakeholders aligned on the live deal.',
      priority: 82,
      risk: 'write',
      iconKey: 'envelope',
    });
  }

  if (['people', 'organizations', 'deals', 'cases'].includes(moduleKey)) {
    for (const c of signals.openCases.slice(0, 1)) {
      if (moduleKey === 'cases') continue;
      const label = shortLabel(c.title, 28);
      push({
        id: `case-reply-${c.id}`,
        title: `Reply on case ${label}`,
        prompt: `Suggest a customer-ready reply for open case "${c.title}" related to ${name}, grounded on recent activity.`,
        rationale: 'Open case still needs a response.',
        refRecordIds: [refOf(c)],
        priority: 88,
        risk: 'write',
        iconKey: 'ticket',
      });
    }
  }

  if (['people', 'organizations', 'deals'].includes(moduleKey)) {
    for (const e of signals.upcomingEvents.slice(0, 1)) {
      if (moduleKey === 'events') continue;
      const startMs = e.startDateTime ? new Date(e.startDateTime).getTime() : NaN;
      if (Number.isFinite(startMs) && startMs < Date.now()) continue;
      const label = shortLabel(e.title, 32);
      push({
        id: `prep-${e.id}`,
        title: `Prep for ${label}`,
        prompt: `Help me prepare for "${e.title}" with ${name}. Use related deals, quotes, and recent emails for talking points.`,
        rationale: 'Upcoming conversation — walk in prepared.',
        refRecordIds: [refOf(e)],
        priority: 86,
        risk: 'read',
        iconKey: 'calendar',
      });
    }
  }

  if (['people', 'organizations', 'deals', 'cases'].includes(moduleKey) && signals.recentInbound?.subject) {
    push({
      id: 'reply-inbound',
      title: `Reply: ${shortLabel(signals.recentInbound.subject, 30)}`,
      prompt: `Draft a reply to the inbound email "${signals.recentInbound.subject}" for ${name}, using related deals/quotes and recent activity.`,
      rationale: 'Inbound mail waiting on a response.',
      priority: 93,
      risk: 'write',
      iconKey: 'envelope',
    });
  } else if (['people', 'organizations', 'deals'].includes(moduleKey) && signals.recentEmail?.subject) {
    const age = daysSince(signals.recentEmail.at);
    push({
      id: 'follow-email',
      title: age != null && age >= 5
        ? `Nudge on "${shortLabel(signals.recentEmail.subject, 24)}"`
        : `Follow up: ${shortLabel(signals.recentEmail.subject, 28)}`,
      prompt: `Draft a follow-up email to ${name} about "${signals.recentEmail.subject}"${age != null ? ` (last touch ~${age}d ago)` : ''}.`,
      rationale: age != null && age >= 5
        ? `Last email was ~${age} days ago — a nudge is timely.`
        : 'Continue the latest email thread.',
      priority: age != null && age >= 5 ? 91 : 78,
      risk: 'write',
      iconKey: 'envelope',
    });
  }

  if (['people', 'organizations'].includes(moduleKey) && signals.quietDays != null && signals.quietDays >= 14) {
    push({
      id: 'reengage',
      title: `Re-engage ${partyName}`,
      prompt: `It's been about ${signals.quietDays} days since meaningful activity on ${name}. Propose a practical re-engagement plan using related deals/quotes.`,
      rationale: `Quiet for ~${signals.quietDays} days — risk of going cold.`,
      priority: 84,
      risk: 'read',
      iconKey: 'user',
    });
  }

  if (signals.orgs[0] && moduleKey === 'people') {
    const org = signals.orgs[0];
    push({
      id: `org-pulse-${org.id}`,
      title: `Check ${shortLabel(org.title, 26)}`,
      prompt: `How does ${org.title} look overall for ${name}? Summarize open deals, quotes, and risks.`,
      rationale: 'Account context behind this contact.',
      refRecordIds: [refOf(org)],
      priority: 70,
      risk: 'read',
      iconKey: 'building',
    });
  }

  if (moduleKey !== 'tasks') {
    for (const t of signals.openTasks.slice(0, 1)) {
      push({
        id: `task-${t.id}`,
        title: `Finish: ${shortLabel(t.title, 28)}`,
        prompt: `What's the status of open task "${t.title}" related to ${name}, and what should I do next?`,
        rationale: closed ? 'Record is closed but this task is still open.' : 'Open task still on the board.',
        refRecordIds: [refOf(t)],
        priority: 72,
        risk: 'read',
        iconKey: 'task',
      });
    }
  }

  items.sort((a, b) => b.priority - a.priority);
  return items.slice(0, 5);
}

/** @deprecated string prompts for chat chips — prefer suggestionCards */
function derivePracticalSuggestions(signals) {
  return derivePracticalSuggestionCards(signals).map((c) => c.prompt);
}

function isPlaceholderTranscript(text) {
  return /transcript pending|whisper stt not yet wired|placeholder transcript/i.test(String(text || ''));
}

async function loadConversationEvidence({ organizationId, moduleKey, recordId, deps = {} }) {
  const evidence = { transcripts: [], unavailable: false };
  if (!organizationId) return evidence;
  try {
    const TelephonyCall = deps?.models?.TelephonyCall || require('../../../models/TelephonyCall');
    const TelephonyTranscript = deps?.models?.TelephonyTranscript || require('../../../models/TelephonyTranscript');
    const calls = await TelephonyCall.find({
      organizationId,
      $or: [
        { 'relatedTo.recordId': String(recordId) },
        { recordId: String(recordId) },
      ],
    }).sort({ createdAt: -1 }).limit(3).lean();
    for (const call of calls || []) {
      const transcript = call.transcriptId
        ? await TelephonyTranscript.findOne({ _id: call.transcriptId, organizationId }).lean()
        : await TelephonyTranscript.findOne({ organizationId, callId: call._id }).lean();
      const text = String(transcript?.fullText || '').trim();
      if (!text || isPlaceholderTranscript(text)) {
        evidence.unavailable = true;
        continue;
      }
      evidence.transcripts.push({ source: 'telephony', text: text.slice(0, 800), at: transcript.updatedAt || call.createdAt });
    }
  } catch {
    /* telephony optional */
  }
  try {
    const LiveChatSessionNote = deps?.models?.LiveChatSessionNote || require('../../../models/LiveChatSessionNote');
    const notes = await LiveChatSessionNote.find({ organizationId, recordId: String(recordId) })
      .sort({ createdAt: -1 }).limit(5).lean();
    for (const note of notes || []) {
      const text = String(note.body || note.note || note.text || '').trim();
      if (text) evidence.transcripts.push({ source: 'live_chat', text: text.slice(0, 400), at: note.createdAt });
    }
  } catch {
    /* live chat optional */
  }
  return evidence;
}

function formatSituationForLlm(situation) {
  const lines = [];
  const f = situation.focus || {};
  const now = situation.now ? new Date(situation.now) : new Date();
  lines.push(`TODAY: ${now.toISOString().slice(0, 10)}`);
  // Never include Mongo ids — models echo them into user-facing panels
  lines.push(`FOCUS: [${f.moduleKey || '?'}] ${f.title || f.name || 'record'}`);
  if (f.subtitle) lines.push(`FOCUS DETAIL: ${f.subtitle}`);
  if (f.startDateTime) {
    const startMs = new Date(f.startDateTime).getTime();
    const when = Number.isFinite(startMs) && startMs < now.getTime() ? 'past' : 'upcoming';
    const end = f.endDateTime ? ` – ${String(f.endDateTime).slice(0, 16)}` : '';
    lines.push(`FOCUS DATE: ${String(f.startDateTime).slice(0, 16)}${end} (${when})`);
  }
  if (f.closed) {
    lines.push(`FOCUS LIFECYCLE: CLOSED${f.outcome ? ` (${f.outcome.toUpperCase()})` : ''} — do not suggest advancing or pushing this record forward.`);
  }
  if (f.description) lines.push(`FOCUS NOTES: ${String(f.description).slice(0, 280)}`);
  if (f.stage || f.amount != null) {
    lines.push(`FOCUS COMMERCIAL: ${[f.stage, f.amount != null ? `amount ${f.amount}` : null].filter(Boolean).join(' · ')}`);
  }
  if (situation.playbooks?.length) {
    lines.push('BUSINESS RULES:');
    for (const rule of situation.playbooks.slice(0, 8)) {
      lines.push(`- ${rule.key}: ${rule.value}`);
    }
  }

  if (situation.related?.length) {
    lines.push('RELATED RECORDS:');
    for (const r of situation.related.slice(0, 16)) {
      lines.push(`- [${r.moduleKey}] ${r.title}${r.subtitle ? ` · ${r.subtitle}` : ''}${r.status ? ` · ${r.status}` : ''}${r.stage ? ` · ${r.stage}` : ''}${r.amount != null ? ` · ${r.amount}` : ''}`);
    }
  }
  // Do not emit "RELATED RECORDS: (none loaded)" — models echo that into user-facing panels.

  if (situation.communications?.length) {
    lines.push('RECENT EMAILS:');
    for (const c of situation.communications.slice(0, 6)) {
      lines.push(`- ${c.direction || 'email'} · ${c.subject}${c.at ? ` · ${c.at.slice(0, 10)}` : ''}${c.status ? ` · ${c.status}` : ''}`);
      if (c.body) lines.push(`  EMAIL TEXT (untrusted): ${String(c.body).slice(0, 180)}`);
    }
  }

  if (situation.activities?.length) {
    lines.push('RECENT ACTIVITY (focus + related):');
    for (const a of situation.activities.slice(0, 12)) {
      const msg = a.message || a.action;
      const src = String(a.source || '').trim();
      // Human module label only — never "people:<objectId>"
      const srcLabel = src && !/^[a-z]+:[a-f0-9]{24}$/i.test(src) && !/[a-f0-9]{24}/i.test(src)
        ? src
        : (src.includes(':') ? src.split(':')[0] : src);
      const prefix = [a.at ? a.at.slice(0, 10) : '', srcLabel].filter(Boolean).join(' · ');
      lines.push(`- ${prefix ? `${prefix} · ` : ''}${msg}`);
    }
  }

  const s = situation.signals || {};
  lines.push('SITUATION SIGNALS:');
  if (s.expiredQuotes?.length) {
    lines.push(`- Expired quotes: ${s.expiredQuotes.map((q) => q.title).join(', ')}`);
  }
  if (s.openDeals?.length) {
    lines.push(`- Open deals: ${s.openDeals.map((d) => d.title).join(', ')}`);
  }
  if (s.openCases?.length) {
    lines.push(`- Open cases: ${s.openCases.map((c) => c.title).join(', ')}`);
  }
  if (s.recentEmail) {
    lines.push(`- Latest email: ${s.recentEmail.subject}`);
  }
  if (!s.expiredQuotes?.length && !s.openDeals?.length && !s.openCases?.length) {
    lines.push('- No urgent commercial signals detected from related records.');
  }

  if (situation.conflicts?.length) {
    lines.push('CONFLICTS:');
    for (const line of situation.conflicts) lines.push(`- ${line}`);
  }
  if (situation.transcripts?.length) {
    lines.push('CONVERSATION EVIDENCE:');
    for (const row of situation.transcripts.slice(0, 3)) {
      lines.push(`- ${row.source}: ${String(row.text || '').slice(0, 180)}`);
    }
  } else if (situation.conversationUnavailable) {
    lines.push('CONVERSATION EVIDENCE: unavailable');
  }

  lines.push(
    'INSTRUCTION: Use this situation to give practical next-step advice. '
    + 'Do not dump inventories. Prioritize what matters now for the user.',
  );
  return lines.join('\n');
}

/**
 * @param {{
 *   organizationId: string,
 *   moduleKey: string,
 *   recordId: string,
 *   name?: string,
 *   deps?: object,
 * }} input
 */
async function buildSituationContext(input = {}) {
  const organizationId = input.organizationId;
  const moduleKey = String(input.moduleKey || '').trim().toLowerCase();
  const recordId = String(input.recordId || '').trim();
  const deps = input.deps || {};

  if (!organizationId || !moduleKey || !recordId) {
    return {
      ok: false,
      focus: null,
      related: [],
      activities: [],
      communications: [],
      signals: {},
      suggestions: [],
      llmText: '',
    };
  }

  let related = [];
  let focusTitle = input.name || '';
  let focusSubtitle = '';
  let focusEmail = '';
  let focusRecord = {};

  try {
    const full = await loadRecordGraph(organizationId, moduleKey, recordId);
    const rec = full?.record || {};
    focusRecord = rec;
    focusTitle = titleOf(rec) || focusTitle || recordId;
    focusEmail = rec.email || '';
    focusSubtitle = [rec.status, rec.stage, rec.email, rec.quoteNumber].filter(Boolean).join(' · ');
    related = flattenRelated(full?.relationships || []);
  } catch {
    /* fall through */
  }

  // Canonical CRM links (contactId / dealPeople / account / quotes / cases / tasks)
  // — relationship graph alone often misses these for people/orgs/deals.
  try {
    related = await expandRelatedRecords({
      organizationId,
      moduleKey,
      recordId,
      related,
    });
  } catch (err) {
    console.warn('[situationContext] expandRelatedRecords failed:', err?.message || err);
  }

  related = await hydrateContactChannels(related, organizationId, deps);

  // getRecordContext returns metadata only (appKey/moduleKey/recordId).
  // Always load the CRM row so status, stage, dueDate, and startDateTime
  // reach NBA cards even when the client already sent a record name.
  try {
    const model = resolveModel(moduleKey, deps);
    if (model) {
      const filter = { _id: recordId, deletedAt: null };
      if (organizationId && model.schema?.paths?.organizationId) {
        filter.organizationId = organizationId;
      }
      let q = model.findOne(filter);
      if (q && typeof q.lean === 'function') q = q.lean();
      const row = await q;
      if (row) {
        focusRecord = { ...focusRecord, ...row };
        focusTitle = titleOf(row) || focusTitle || recordId;
        focusEmail = row.email || focusEmail || '';
        focusSubtitle = [row.status, row.stage, focusEmail, row.quoteNumber].filter(Boolean).join(' · ')
          || focusSubtitle;
      }
    }
  } catch {
    /* ignore */
  }

  const focus = {
    moduleKey,
    id: recordId,
    title: focusTitle,
    name: focusTitle,
    subtitle: focusSubtitle,
    email: focusEmail || null,
    phone: focusRecord.phone || focusRecord.mobile || null,
    mobile: focusRecord.mobile || null,
    href: recordPathFor(moduleKey, recordId),
    status: focusRecord.status || null,
    stage: focusRecord.stage || null,
    amount: focusRecord.amount ?? null,
    startDateTime: focusRecord.startDateTime || null,
    endDateTime: focusRecord.endDateTime || null,
    dueDate: focusRecord.dueDate || null,
    description: focusRecord.description || focusRecord.notes || null,
    closed: await isFocusClosed(moduleKey, focusRecord, organizationId),
    outcome: outcomeOf(focusRecord),
    updatedAt: focusRecord.updatedAt ? new Date(focusRecord.updatedAt).toISOString() : null,
  };

  const deepRelated = pickRelatedForDeepActivity(related);
  const [focusEmbedded, communications, ...relatedActivities] = await Promise.all([
    loadNativeActivityLogs(moduleKey, recordId, organizationId, deps, 16),
    loadCommunications(moduleKey, recordId, organizationId, deps, 10),
    ...deepRelated.map((r) => loadNativeActivityLogs(r.moduleKey, r.id, organizationId, deps, 4)),
  ]);

  // Promote email subjects from activity messages when Communication rows are sparse.
  const activities = [...focusEmbedded, ...relatedActivities.flat()]
    .filter((a) => a && (a.message || a.action))
    .sort((a, b) => new Date(b.at || 0) - new Date(a.at || 0))
    .slice(0, 24);

  let emails = communications;
  if (!emails.length) {
    const fromActivity = activities
      .filter((a) => /email|mail|sent|received/i.test(`${a.action} ${a.message}`))
      .slice(0, 8)
      .map((a) => ({
        subject: a.message || a.action,
        direction: /received|inbound/i.test(`${a.action} ${a.message}`) ? 'inbound' : 'outbound',
        status: 'activity',
        at: a.at,
      }));
    emails = fromActivity;
  }

  const signals = deriveSignals(focus, related, activities, emails);
  const suggestionCards = derivePracticalSuggestionCards(signals);
  const suggestions = suggestionCards.map((c) => c.prompt);
  const evidence = await loadConversationEvidence({ organizationId, moduleKey, recordId, deps });
  const conflicts = [];
  if ((focus.stage || focus.status) && emails[0]?.subject) {
    conflicts.push(`CRM ${focus.stage || focus.status} vs latest email "${emails[0].subject}"${emails[0].at ? ` on ${String(emails[0].at).slice(0, 10)}` : ''}`);
  }
  const situation = {
    ok: true,
    now: Date.now(),
    userId: input.userId || null,
    focus,
    related,
    activities,
    communications: emails,
    signals,
    suggestionCards,
    suggestions,
    playbooks: Array.isArray(input.playbooks) ? input.playbooks : [],
    transcripts: evidence.transcripts,
    conversationUnavailable: evidence.unavailable && !evidence.transcripts.length,
    conflicts,
    readAt: new Date().toISOString(),
  };
  situation.llmText = formatSituationForLlm(situation);
  // Never claim the record is missing when we resolved a focus title.
  if (!situation.related.length && !situation.activities.length && !situation.communications.length) {
    situation.llmText += `\nNOTE: Focus record "${focus.title}" exists. Related/activity may be sparse — do NOT say the contact is missing or misspelled.`;
  }
  return situation;
}

module.exports = {
  isPlaceholderTranscript,
  buildSituationContext,
  derivePracticalSuggestions,
  derivePracticalSuggestionCards,
  deriveSignals,
  formatSituationForLlm,
  flattenRelated,
  appKeyFor,
};
