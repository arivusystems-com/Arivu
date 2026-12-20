'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  inferProcessIntentHeuristic,
  normalizeEntityType,
  normalizeCoreTrigger,
  normalizeActionType,
} = require('../processIntent');
const { buildProcessGraphFromIntent } = require('../processGraphBuilder');

describe('processIntent', () => {
  it('normalizes entity aliases', () => {
    assert.equal(normalizeEntityType('deals'), 'deal');
    assert.equal(normalizeEntityType('case'), 'cases');
    assert.equal(normalizeEntityType('contact'), 'people');
  });

  it('normalizes triggers and actions', () => {
    assert.equal(normalizeCoreTrigger('record_updated'), 'record_updated');
    assert.equal(normalizeCoreTrigger('when created'), 'record_created');
    assert.equal(normalizeActionType('create_task'), 'create_task');
    assert.equal(normalizeActionType('follow-up task'), 'create_task');
  });

  it('infers deal stage follow-up intent', () => {
    const intent = inferProcessIntentHeuristic({
      prompt: 'When a deal moves to Proposal, create a follow-up task due in 2 days and email the owner',
    });
    assert.equal(intent.entityType, 'deal');
    assert.equal(intent.coreTrigger, 'record_updated');
    assert.equal(intent.updateWatchField, 'stage');
    assert.ok(intent.conditions.some((c) => c.field === 'stage'));
    assert.ok(intent.actions.some((a) => a.actionType === 'create_task'));
    assert.ok(intent.actions.some((a) => a.actionType === 'send_email'));
  });
});

describe('processGraphBuilder', () => {
  it('builds a valid draft graph with IF branches', () => {
    const intent = inferProcessIntentHeuristic({
      prompt: 'When a deal moves to Proposal, create a follow-up task and notify the owner',
      appKey: 'SALES',
      entityType: 'deal',
    });
    const built = buildProcessGraphFromIntent(intent);
    assert.equal(built.ok, true);
    assert.equal(built.process.status, 'draft');
    assert.equal(built.process.trigger.type, 'domain_event');
    assert.ok(built.process.nodes.some((n) => n.type === 'trigger'));
    assert.ok(built.process.nodes.some((n) => n.type === 'condition'));
    assert.ok(built.process.nodes.some((n) => n.type === 'action'));
    const condition = built.process.nodes.find((n) => n.type === 'condition');
    const outs = built.process.edges.filter((e) => e.fromNodeId === condition.id);
    assert.ok(outs.some((e) => e.condition === true));
    assert.ok(outs.some((e) => e.condition === false));
  });

  it('builds a manual process without trigger node', () => {
    const built = buildProcessGraphFromIntent({
      name: 'Manual notify',
      appKey: 'SALES',
      entityType: 'deal',
      coreTrigger: 'manual',
      conditions: [],
      actions: [{ actionType: 'notify_user', params: { message: 'Hi', recipient: 'owner' } }],
      summary: 'Manual notify',
    });
    assert.equal(built.ok, true);
    assert.equal(built.process.trigger.type, 'manual');
    assert.equal(built.process.nodes.some((n) => n.type === 'trigger'), false);
  });
});
