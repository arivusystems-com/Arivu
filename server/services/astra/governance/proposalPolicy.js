'use strict';

/**
 * proposalPolicy — hard playbook gates on confirm proposals.
 * The model cannot emit a forbidden discount or field change.
 */

const DISCOUNT_RE = /\b(discount|% off|price cut|markdown)\b/i;

function playbookForbidsDiscount(playbooks = []) {
  return (playbooks || []).some((row) => {
    const blob = `${row?.key || ''} ${row?.value || ''} ${row?.text || ''}`.toLowerCase();
    return /no discount|forbid(?:den)? discount|do not (?:offer|give) discount|discounts? (?:are )?not allowed/.test(blob);
  });
}

function proposalText(proposal = {}) {
  return [
    proposal.label,
    proposal.summary,
    proposal.rationale,
    JSON.stringify(proposal.payload || proposal.fields || {}),
  ].filter(Boolean).join(' ');
}

function stripForbiddenDiscount(text, playbooks = []) {
  if (!playbookForbidsDiscount(playbooks)) return String(text || '');
  return String(text || '')
    .replace(/[^.!\n]*\b(discount|% off|price cut|markdown)\b[^.!\n]*[.!\n]?/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function applyProposalPolicy(proposals = [], { playbooks = [] } = {}) {
  const forbidDiscount = playbookForbidsDiscount(playbooks);
  const kept = [];
  const rejected = [];
  for (const proposal of proposals || []) {
    if (forbidDiscount && DISCOUNT_RE.test(proposalText(proposal))) {
      rejected.push({ ...proposal, rejected: true, reason: 'playbook_no_discount' });
      continue;
    }
    kept.push(proposal);
  }
  return { proposals: kept, rejected, forbidDiscount };
}

module.exports = {
  applyProposalPolicy,
  playbookForbidsDiscount,
  stripForbiddenDiscount,
};
