'use strict';

/**
 * Record Next Best Actions — ranked when Astra opens a record, then cached in
 * AstraRecordNba. Writes only mark the cache stale. Unchanged context reuses
 * the stored cards. Rules produce candidates; the LLM ranks/rewrites them;
 * the server validates everything the model returns.
 */

const crypto = require('crypto');
const AstraRecordNba = require('../../../models/AstraRecordNba');
const { getPrompt } = require('../../ai/prompts/promptRegistry');
const { scrubMessages } = require('../governance/pii');

const TTL_MS = 24 * 60 * 60 * 1000;
const AI_FAILURE_TTL_MS = 10 * 60 * 1000;
const MAX_AI_CARDS = 3;
const MAX_RULE_CARDS = 4;
const AI_TIMEOUT_MS = Number(process.env.ASTRA_NBA_AI_TIMEOUT_MS || 20000);
const AI_DAILY_RECORD_CAP = Number(process.env.ASTRA_NBA_AI_DAILY_RECORD_CAP || 500);
const PROMPT_KEY = 'astra_nba_v1';

const FORWARD_PUSH_RE = /\b(advance|unblock|push|negotiat\w*|move (?:it )?forward|next stage|accelerate|close the deal|win the deal)\b/i;
const WRITE_RE = /\b(draft|send|create|update|reply|schedule|log|record a|add a note|write)\b/i;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

function sha(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function focusRef(moduleKey, recordId) {
  return `${moduleKey}:${recordId}`;
}

/** Changes only when facts that matter for NBA change. */
function computeContextHash(situation) {
  const f = situation.focus || {};
  const s = situation.signals || {};
  const relatedState = (situation.related || [])
    .map((r) => `${r.moduleKey}:${r.id}:${r.status || ''}:${r.stage || ''}`)
    .sort();
  return sha(JSON.stringify({
    status: f.status || null,
    stage: f.stage || null,
    closed: Boolean(f.closed),
    dueDate: f.dueDate || null,
    updatedAt: f.updatedAt || null,
    lastActivity: situation.activities?.[0]?.at || null,
    lastEmail: situation.communications?.[0]?.at || null,
    overdue: Boolean(s.focusOverdue),
    relatedState,
  }));
}

function ruleCards(situation, moduleKey, recordId) {
  return (situation.suggestionCards || []).slice(0, MAX_RULE_CARDS).map((c) => ({
    key: String(c.id),
    title: String(c.title).slice(0, 160),
    rationale: String(c.rationale || '').slice(0, 400),
    prompt: String(c.prompt).slice(0, 1200),
    recordId,
    refRecordIds: c.refRecordIds?.length ? c.refRecordIds : [focusRef(moduleKey, recordId)],
    risk: c.risk === 'write' ? 'write' : 'read',
    iconKey: c.iconKey || null,
  }));
}

function allowedEmails(situation) {
  const out = new Set();
  const add = (v) => { if (v) out.add(String(v).trim().toLowerCase()); };
  add(situation.focus?.email);
  for (const r of situation.related || []) add(r.email);
  return out;
}

function scrubUnknownEmails(text, allowed) {
  return String(text || '').replace(EMAIL_RE, (m) => (allowed.has(m.toLowerCase()) ? m : 'the contact'));
}

function parseActions(text) {
  const raw = String(text || '');
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1));
    return Array.isArray(parsed?.actions) ? parsed.actions : null;
  } catch {
    return null;
  }
}

/**
 * Never trust the model: bind ids server-side, block forward-push on closed
 * records, force write risk on mutating actions, strip invented emails.
 * @returns {{ cards: object[], rejected: number }}
 */
function validateAiActions(actions, { situation, candidates, moduleKey, recordId }) {
  const allowed = allowedEmails(situation);
  const closed = Boolean(situation.focus?.closed);
  const byKey = new Map(candidates.map((c) => [c.key, c]));
  const cards = [];
  let rejected = 0;

  for (const a of Array.isArray(actions) ? actions : []) {
    if (cards.length >= MAX_AI_CARDS) break;
    const candidateId = a?.candidateId ? String(a.candidateId) : null;
    const candidate = candidateId ? byKey.get(candidateId) : null;
    if (candidateId && !candidate) { rejected += 1; continue; }

    const title = scrubUnknownEmails(String(a?.title || candidate?.title || '').trim(), allowed).slice(0, 160);
    const prompt = scrubUnknownEmails(String(a?.prompt || candidate?.prompt || '').trim(), allowed).slice(0, 1200);
    const rationale = scrubUnknownEmails(String(a?.rationale || candidate?.rationale || '').trim(), allowed).slice(0, 400);
    if (!title || !prompt || !rationale) { rejected += 1; continue; }
    if (closed && FORWARD_PUSH_RE.test(`${title} ${prompt}`)) { rejected += 1; continue; }

    const key = candidate ? candidate.key : `ai-${sha(title.toLowerCase()).slice(0, 12)}`;
    if (cards.some((c) => c.key === key)) continue;

    const write = a?.risk === 'write' || candidate?.risk === 'write' || WRITE_RE.test(`${title} ${prompt}`);
    cards.push({
      key,
      title,
      rationale,
      prompt,
      recordId,
      refRecordIds: candidate?.refRecordIds?.length ? candidate.refRecordIds : [focusRef(moduleKey, recordId)],
      risk: write ? 'write' : 'read',
      iconKey: candidate?.iconKey || (write ? 'envelope' : 'sparkles'),
    });
  }
  return { cards, rejected };
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('NBA_AI_TIMEOUT')), ms); }),
  ]).finally(() => clearTimeout(timer));
}

async function rankWithAi({ organizationId, situation, candidates, moduleKey, recordId, deps = {} }) {
  const complete = deps.complete || require('../models/modelRouter').complete;
  const prompt = getPrompt(PROMPT_KEY);
  const candidateLines = candidates.map((c) => JSON.stringify({
    id: c.key, title: c.title, rationale: c.rationale, risk: c.risk,
  }));
  const messages = scrubMessages([
    { role: 'system', content: prompt.text },
    {
      role: 'user',
      content: `SITUATION:\n${situation.llmText}\n\nCANDIDATES:\n${candidateLines.join('\n') || '(none)'}`,
    },
  ]);
  const result = await withTimeout(complete(organizationId, 'astra_nba', {
    messages,
    temperature: 0.1,
    maxTokens: 1500,
    promptVersion: `${PROMPT_KEY}@${prompt.version}`,
    auditMetadata: { moduleKey, recordId, surface: 'nba_open' },
  }), AI_TIMEOUT_MS);
  const actions = parseActions(result.text);
  if (!actions) return { cards: [], rejected: 0, invalidJson: true, result };
  return { ...validateAiActions(actions, { situation, candidates, moduleKey, recordId }), result };
}

async function aiBudgetAvailable(organizationId, store = AstraRecordNba) {
  if (AI_DAILY_RECORD_CAP <= 0) return false;
  const startOfDay = new Date();
  startOfDay.setUTCHours(0, 0, 0, 0);
  const used = await store.countDocuments({
    organizationId,
    source: 'ai',
    generatedAt: { $gte: startOfDay },
  });
  return used < AI_DAILY_RECORD_CAP;
}

async function loadSituation({ organizationId, moduleKey, recordId, recordName, deps }) {
  const { buildSituationContext } = require('../context/situationContext');
  const { listOrgMemory } = require('../memory/orgMemoryService');
  const playbooks = await listOrgMemory({ organizationId, scope: 'playbook' }).catch(() => []);
  return buildSituationContext({ organizationId, moduleKey, recordId, name: recordName || '', playbooks, deps });
}

function logCompute(payload) {
  console.info('[astraNba] computed', JSON.stringify(payload));
}

/**
 * Build + persist NBA for one record. `skipAi` stores rule cards as pending so
 * the read path can answer immediately while the AI refresh is queued.
 */
async function computeRecordNba({
  organizationId,
  moduleKey,
  recordId,
  recordName = '',
  force = false,
  skipAi = false,
  deps = {},
}) {
  const mk = String(moduleKey || '').trim().toLowerCase();
  const rid = String(recordId || '').trim();
  if (!organizationId || !mk || !rid) return null;
  const started = Date.now();
  const filter = { organizationId, moduleKey: mk, recordId: rid };
  const store = deps.nbaStore || AstraRecordNba;

  const situation = await (deps.loadSituation || loadSituation)({ organizationId, moduleKey: mk, recordId: rid, recordName, deps });
  if (!situation?.ok) return null;

  const contextHash = computeContextHash(situation);
  const existing = await store.findOne(filter).lean();
  if (!force && !skipAi && cacheReusable(existing, contextHash)) {
    logCompute({ organizationId: String(organizationId), moduleKey: mk, recordId: rid, skipped: 'hash_unchanged' });
    return existing;
  }

  const candidates = ruleCards(situation, mk, rid);
  let cards = candidates;
  let source = 'rules';
  let status = skipAi ? 'pending' : 'ready';
  let model = null;
  let failureReason = null;
  let rejected = 0;
  let usage = null;

  if (!skipAi) {
    try {
      if (!(await aiBudgetAvailable(organizationId, store))) {
        failureReason = 'ai_daily_budget_exhausted';
      } else {
        const ai = await rankWithAi({ organizationId, situation, candidates, moduleKey: mk, recordId: rid, deps });
        rejected = ai.rejected;
        usage = ai.result?.usage || null;
        model = ai.result?.config?.model || null;
        if (ai.cards.length) {
          cards = ai.cards;
          source = 'ai';
        } else {
          failureReason = ai.invalidJson ? 'ai_invalid_json' : 'ai_no_valid_actions';
        }
      }
    } catch (err) {
      failureReason = String(err?.code || err?.message || 'ai_error').slice(0, 200);
      if (!/AI_DISABLED|AI_CONSENT_REQUIRED|CREDITS|NBA_AI_TIMEOUT/i.test(failureReason)) {
        try { require('../../../lib/sentryNode').captureException(err); } catch { /* optional */ }
      }
    }
  }

  const now = new Date();
  const latencyMs = Date.now() - started;
  const doc = await store.findOneAndUpdate(
    filter,
    {
      $set: {
        cards,
        source,
        status,
        contextHash: skipAi ? null : contextHash,
        generatedAt: now,
        expiresAt: new Date(now.getTime() + (failureReason && failureReason !== 'ai_daily_budget_exhausted' ? AI_FAILURE_TTL_MS : TTL_MS)),
        model,
        latencyMs,
        failureReason,
      },
      $setOnInsert: { dismissals: [] },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  ).lean();

  logCompute({
    organizationId: String(organizationId),
    moduleKey: mk,
    recordId: rid,
    source,
    status,
    cards: cards.length,
    rejected,
    failureReason,
    latencyMs,
    tokens: usage?.totalTokens ?? null,
  });
  return doc;
}

/** Drop cards that reference records the user cannot see (sharing rules). */
async function filterByPermission(cards, { organizationId, userId, deps = {} }) {
  if (!cards.length || !userId) return cards;
  const { applyVisibilityFilter, loadUser } = require('../tools/recordAccess');
  const { resolveModel } = require('../tools/moduleCatalog');
  const user = await loadUser({ userId, deps });
  if (!user) return [];

  const refsByModule = new Map();
  for (const c of cards) {
    for (const ref of c.refRecordIds || []) {
      const [mk, id] = String(ref).split(':');
      if (!mk || !id) continue;
      if (!refsByModule.has(mk)) refsByModule.set(mk, new Set());
      refsByModule.get(mk).add(id);
    }
  }

  const visible = new Set();
  await Promise.all([...refsByModule.entries()].map(async ([mk, ids]) => {
    const model = resolveModel(mk, deps);
    if (!model || typeof model.find !== 'function') return;
    try {
      const base = { _id: { $in: [...ids] }, deletedAt: null };
      if (model.schema?.paths?.organizationId) base.organizationId = organizationId;
      const { filter } = await applyVisibilityFilter(base, { user, deps }, mk);
      const rows = await model.find(filter).select('_id').lean();
      for (const row of rows || []) visible.add(`${mk}:${row._id}`);
    } catch {
      /* deny on failure */
    }
  }));

  return cards.filter((c) => (c.refRecordIds || []).every((ref) => visible.has(ref)));
}

function toApiCard(card, moduleKey) {
  return {
    id: card.key,
    title: card.title,
    rationale: card.rationale,
    kind: 'ask',
    prompt: card.prompt,
    moduleKey,
    recordId: card.recordId,
    iconKey: card.iconKey || undefined,
    risk: card.risk,
  };
}

function cacheReusable(existing, contextHash) {
  if (!existing || existing.status !== 'ready' || !contextHash) return false;
  if (existing.contextHash !== contextHash) return false;
  if (existing.expiresAt && new Date(existing.expiresAt).getTime() === 0) return false;
  if (existing.failureReason) {
    return Boolean(existing.expiresAt && new Date(existing.expiresAt) > new Date());
  }
  return true;
}

/**
 * Read path — never waits on the LLM.
 * @returns {Promise<{ surface: 'record', cards: object[], source: string, generatedAt: string|null, pending: boolean }>}
 */
async function getRecordNba({ organizationId, userId, moduleKey, recordId, recordName = '', deps = {} }) {
  const mk = String(moduleKey || '').trim().toLowerCase();
  const rid = String(recordId || '').trim();
  const queue = deps.nbaQueue || require('./nbaQueueService');
  const store = deps.nbaStore || AstraRecordNba;

  const situation = await (deps.loadSituation || loadSituation)({
    organizationId, moduleKey: mk, recordId: rid, recordName, deps,
  });
  const contextHash = situation?.ok ? computeContextHash(situation) : null;
  let doc = await store.findOne({ organizationId, moduleKey: mk, recordId: rid }).lean();
  let pending = false;
  if (situation?.ok && !cacheReusable(doc, contextHash)) {
    pending = true;
    if (!doc || doc.status !== 'ready' || doc.contextHash !== contextHash) {
      const rulesDoc = await computeRecordNba({
        organizationId, moduleKey: mk, recordId: rid, recordName, skipAi: true, deps,
      });
      if (rulesDoc) doc = rulesDoc;
    }
    if (doc) queue.enqueueRecordNba({ organizationId, moduleKey: mk, recordId: rid, delayMs: 0 });
  }
  if (!doc) return { surface: 'record', cards: [], source: 'rules', generatedAt: null, pending: false };

  if (!doc.lastViewedAt || Date.now() - new Date(doc.lastViewedAt).getTime() > 60 * 60 * 1000) {
    Promise.resolve(store.updateOne({ organizationId, moduleKey: mk, recordId: rid }, { $set: { lastViewedAt: new Date() } }))
      .catch(() => {});
  }

  const dismissed = new Set(
    (doc.dismissals || []).filter((d) => String(d.userId) === String(userId)).map((d) => d.cardKey),
  );
  const undismissed = (doc.cards || []).filter((c) => !dismissed.has(c.key));
  const permitted = await filterByPermission(undismissed, { organizationId, userId, deps });

  return {
    surface: 'record',
    cards: pending ? [] : permitted.map((c) => toApiCard(c, mk)),
    source: doc.source,
    generatedAt: doc.generatedAt ? new Date(doc.generatedAt).toISOString() : null,
    pending,
  };
}

async function dismissRecordNba({ organizationId, userId, moduleKey, recordId, cardKey }) {
  const mk = String(moduleKey || '').trim().toLowerCase();
  const rid = String(recordId || '').trim();
  const key = String(cardKey || '').trim();
  const uid = String(userId || '').trim();
  if (!organizationId || !uid || !mk || !rid || !key) return false;
  await AstraRecordNba.updateOne(
    {
      organizationId,
      moduleKey: mk,
      recordId: rid,
      dismissals: { $not: { $elemMatch: { userId: uid, cardKey: key } } },
    },
    { $push: { dismissals: { userId: uid, cardKey: key, at: new Date() } } },
  );
  return true;
}

const SWEEP_WINDOW_MS = 65 * 60 * 1000;
const SWEEP_ACTIVE_DAYS = 30;
const SWEEP_LIMIT = 300;

/** Time-based signals change without a write. Mark stale; AI rank waits for Astra open. */
async function sweepTenantRecordNba(organizationId) {
  const now = new Date();
  const since = new Date(now.getTime() - SWEEP_WINDOW_MS);
  const activeSince = new Date(now.getTime() - SWEEP_ACTIVE_DAYS * 24 * 60 * 60 * 1000);
  const { targetsFor } = require('./nbaRefreshPlugin');
  const Task = require('../../../models/Task');
  const Quote = require('../../../models/Quote');
  const Event = require('../../../models/Event');

  const keys = new Set();
  const stale = await AstraRecordNba.find({
    organizationId,
    expiresAt: { $lte: now },
    lastViewedAt: { $gte: activeSince },
  }).select('moduleKey recordId').limit(SWEEP_LIMIT).lean();
  for (const row of stale) keys.add(`${row.moduleKey}:${row.recordId}`);

  const crossed = await Promise.all([
    Task.find({ organizationId, deletedAt: null, dueDate: { $gte: since, $lt: now } })
      .select('_id organizationId relatedTo').limit(SWEEP_LIMIT).lean().then((rows) => ['tasks', rows]),
    Quote.find({ organizationId, deletedAt: null, validUntil: { $gte: since, $lt: now } })
      .select('_id organizationId contactId dealId caseId organizationRefId').limit(SWEEP_LIMIT).lean().then((rows) => ['quotes', rows]),
    Event.find({ organizationId, deletedAt: null, startDateTime: { $gte: since, $lt: now } })
      .select('_id organizationId relatedToId').limit(SWEEP_LIMIT).lean().then((rows) => ['events', rows]),
  ]);
  const crossedKeys = new Set();
  for (const [mk, rows] of crossed) {
    for (const row of rows) {
      for (const [tmk, id] of targetsFor(row, mk)) crossedKeys.add(`${tmk}:${id}`);
    }
  }
  if (crossedKeys.size) {
    const ids = [...crossedKeys].map((k) => k.split(':')[1]);
    const existing = await AstraRecordNba.find({ organizationId, recordId: { $in: ids } })
      .select('moduleKey recordId lastViewedAt').lean();
    for (const row of existing) {
      if (row.lastViewedAt && row.lastViewedAt >= activeSince && crossedKeys.has(`${row.moduleKey}:${row.recordId}`)) {
        keys.add(`${row.moduleKey}:${row.recordId}`);
      }
    }
  }

  if (keys.size) {
    const or = [...keys].map((key) => {
      const [moduleKey, recordId] = key.split(':');
      return { moduleKey, recordId };
    });
    await AstraRecordNba.updateMany(
      { organizationId, $or: or },
      { $set: { expiresAt: new Date(0) } },
    );
  }
  return keys.size;
}

async function sweepRecordNba() {
  const Organization = require('../../../models/Organization');
  const { withWebhookTenantContext } = require('../../../utils/crmWebhookUtils');
  const tenants = await Organization.find({ isTenant: true, isActive: true }).select('_id').lean();
  let invalidated = 0;
  let errors = 0;
  for (const tenant of tenants) {
    try {
      const count = await withWebhookTenantContext(tenant._id, () => sweepTenantRecordNba(tenant._id));
      if (typeof count === 'number') invalidated += count;
    } catch (err) {
      errors += 1;
      console.error(`[astraNba] sweep tenant ${tenant._id} failed:`, err.message);
    }
  }
  return { tenants: tenants.length, invalidated, errors };
}

module.exports = {
  sweepRecordNba,
  computeRecordNba,
  getRecordNba,
  dismissRecordNba,
  computeContextHash,
  validateAiActions,
  filterByPermission,
  ruleCards,
  cacheReusable,
};
