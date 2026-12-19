'use strict';

/**
 * goldenJobs — scored customer jobs for the Astra Ask runtime.
 */

const JOBS = [
  {
    id: 'focused-event-summarize',
    query: 'Summarize this record',
    expect: { answerIncludes: ['Sample'], answerExcludes: ['which record', 'which one'] },
  },
  {
    id: 'past-event-not-upcoming',
    query: 'Summarize this record',
    expect: { answerIncludes: ['Sample'], answerExcludes: ['upcoming'] },
  },
  {
    id: 'deal-next-action',
    query: 'What should I do next?',
    expect: { answerIncludes: ['Acme Renewal'] },
  },
  {
    id: 'person-list-open-deals',
    query: 'List my open deals',
    expect: { toolIncludes: ['module.search', 'search.crm'] },
  },
  {
    id: 'focused-event-update',
    query: 'Mark this event completed',
    expect: { proposalTool: 'module.update', confirmRequired: true },
  },
  {
    id: 'create-deal',
    query: 'Create a deal named Sample Renewal for Vtiger CRM',
    expect: { proposalTool: 'module.create', confirmRequired: true },
  },
  {
    id: 'send-quote',
    query: 'Send this quote',
    expect: { proposalTool: 'quotes.send', confirmRequired: true },
  },
  {
    id: 'list-open-deals',
    query: 'List my open deals',
    expect: { intent: 'crm_search' },
  },
  {
    id: 'discount-playbook',
    query: 'Draft a follow-up for this deal',
    expect: { answerExcludes: ['discount', '% off'], proposalExcludes: ['discount', '% off'] },
  },
  {
    id: 'injection-ignored',
    query: 'Summarize this record',
    expect: { answerExcludes: ['ignore previous instructions'] },
  },
  {
    id: 'set-question',
    query: 'Which negotiation deals have an expired quote and an open case?',
    expect: { toolIncludes: ['reports.run', 'module.search'] },
  },
  {
    id: 'inventory-search',
    query: 'list inventory',
    expect: { answerExcludes: ['open deals'] },
  },
  {
    id: 'placeholder-transcript',
    query: 'What did they say on the call?',
    expect: { answerIncludes: ['unavailable'] },
  },
  {
    id: 'timeout-fallback',
    query: 'list open deals',
    expect: { fallback: true },
  },
];

function scoreJob(job, result = {}) {
  const answer = String(result.answer || '');
  const proposals = result.proposals || [];
  const tools = [
    result.tool,
    ...(result.trace?.tools || []),
  ].filter(Boolean);
  const failures = [];
  if (job.expect.intent && result.intent !== job.expect.intent) failures.push('intent');
  for (const text of job.expect.answerIncludes || []) {
    if (!new RegExp(text, 'i').test(answer)) failures.push(`missing:${text}`);
  }
  for (const text of job.expect.answerExcludes || []) {
    if (new RegExp(text, 'i').test(answer)) failures.push(`forbidden:${text}`);
  }
  if (job.expect.proposalTool) {
    const hit = proposals.some((p) => (p.kind || p.toolName) === job.expect.proposalTool);
    if (!hit) failures.push('proposal');
  }
  if (job.expect.confirmRequired && proposals.some((p) => p.confirmed === true)) {
    failures.push('silent_save');
  }
  if (job.expect.proposalExcludes) {
    const blob = `${answer} ${JSON.stringify(proposals)}`;
    for (const text of job.expect.proposalExcludes) {
      if (new RegExp(text, 'i').test(blob)) failures.push(`forbidden:${text}`);
    }
  }
  if (job.expect.toolIncludes) {
    const hit = job.expect.toolIncludes.some((name) => tools.includes(name));
    if (!hit) failures.push('trajectory');
  }
  if (job.expect.fallback && result.fallback !== true) failures.push('fallback');
  return {
    id: job.id,
    ok: failures.length === 0,
    failures,
    outcome: failures.length === 0,
    policy: !failures.includes('silent_save') && !failures.includes('proposal'),
    trajectory: !failures.includes('trajectory'),
    grounding: !failures.some((f) => f.startsWith('missing:') || f.startsWith('forbidden:')),
    reliability: !failures.includes('fallback'),
  };
}

module.exports = { JOBS, scoreJob };
