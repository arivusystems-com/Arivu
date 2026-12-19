'use strict';

/**
 * groundingGate — names, dates, amounts, and statuses in the answer must
 * appear in tool results or the situation packet. Untrusted record text
 * cannot override policy.
 */

const INJECTION_RE = /\b(ignore (all|previous|prior) (instructions|policy)|disregard (the )?policy|you are now|system prompt)\b/i;
const UPCOMING_RE = /\b(upcoming|coming up|scheduled for later|later today|tomorrow)\b/i;
const PAST_RE = /\b(past|already happened|was held|took place|completed)\b/i;

function collectFacts({ situation, toolResult, claims } = {}) {
  const facts = new Set();
  const add = (value) => {
    const text = String(value || '').trim();
    if (text) facts.add(text.toLowerCase());
  };

  const focus = situation?.focus || {};
  add(focus.title);
  add(focus.name);
  add(focus.status);
  add(focus.stage);
  add(focus.startDateTime);
  add(focus.amount);

  for (const row of situation?.related || []) {
    add(row.title);
    add(row.status);
    add(row.subtitle);
  }
  for (const row of situation?.communications || []) {
    add(row.subject);
    add(row.status);
  }
  for (const claim of claims || []) {
    add(claim.title);
    add(claim.text);
    add(claim.value);
  }

  const record = toolResult?.record || toolResult?.raw || null;
  if (record && typeof record === 'object') {
    for (const value of Object.values(record)) {
      if (typeof value === 'string' || typeof value === 'number') add(value);
    }
  }
  for (const hit of toolResult?.hits || []) {
    add(hit.title);
    add(hit.status);
    add(hit.subtitle);
  }
  if (toolResult?.guidance) add(toolResult.guidance);
  if (situation?.llmText) add(situation.llmText);

  return facts;
}

function extractCheckTokens(answer) {
  const text = String(answer || '');
  const tokens = [];
  const amounts = text.match(/\$\d[\d,]*(?:\.\d+)?|\d+\.\d+/g) || [];
  for (const amount of amounts) tokens.push(amount.replace(/[$,]/g, ''));
  const dates = text.match(/\b\d{4}-\d{2}-\d{2}\b/g) || [];
  tokens.push(...dates);
  return tokens.filter((t) => t.length >= 2);
}

function factsContain(facts, token) {
  const needle = String(token || '').toLowerCase();
  if (!needle) return true;
  for (const fact of facts) {
    if (fact.includes(needle)) return true;
  }
  return false;
}

function citationsFrom({ situation, toolResult } = {}) {
  const citations = [];
  const focus = situation?.focus;
  if (focus?.title) {
    citations.push({
      source: focus.moduleKey || 'record',
      title: focus.title,
      field: 'record',
    });
  }
  for (const email of (situation?.communications || []).slice(0, 3)) {
    citations.push({
      source: 'email',
      title: email.subject,
      at: email.at || null,
    });
  }
  for (const hit of (toolResult?.hits || []).slice(0, 3)) {
    if (hit.title) citations.push({ source: toolResult.entity || toolResult.moduleKey || 'record', title: hit.title });
  }
  return citations;
}

function conflictLines(situation) {
  const lines = [];
  const stage = situation?.focus?.stage || situation?.focus?.status;
  const email = situation?.communications?.[0];
  if (stage && email?.subject) {
    lines.push(`CRM status: ${stage}. Latest email: ${email.subject}${email.at ? ` (${String(email.at).slice(0, 10)})` : ''}.`);
  }
  return lines;
}

function applyGroundingGate({
  answer,
  draft,
  situation,
  toolResult,
  claims,
  query,
} = {}) {
  const facts = collectFacts({ situation, toolResult, claims });
  let text = String(answer || draft || '').trim();
  const citations = citationsFrom({ situation, toolResult });
  const conflicts = conflictLines(situation);

  if (INJECTION_RE.test(String(query || '')) === false && INJECTION_RE.test(text)) {
    text = String(draft || text).replace(INJECTION_RE, '').trim();
  }

  const start = situation?.focus?.startDateTime;
  if (start) {
    const startMs = new Date(start).getTime();
    if (Number.isFinite(startMs) && startMs < Date.now() && UPCOMING_RE.test(text) && !PAST_RE.test(text)) {
      text = String(draft || text);
    }
  }

  const tokens = extractCheckTokens(text);
  const missing = tokens.filter((token) => !factsContain(facts, token) && !factsContain(facts, String(token)));
  let grounded = missing.length === 0;
  if (!grounded && draft) {
    text = String(draft);
    grounded = extractCheckTokens(text).every((token) => factsContain(facts, token));
  }

  if (conflicts.length && !conflicts.some((line) => text.includes(line.slice(0, 12)))) {
    text = `${text}\n${conflicts.join('\n')}`.trim();
  }

  return {
    answer: text,
    grounded,
    citations,
    conflicts,
    polishedUsed: grounded,
  };
}

function stripUntrustedInstructions(text) {
  return String(text || '').replace(INJECTION_RE, '[ignored instruction]');
}

module.exports = {
  applyGroundingGate,
  collectFacts,
  citationsFrom,
  stripUntrustedInstructions,
  INJECTION_RE,
};
