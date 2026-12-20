'use strict';

const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');

describe('processDesignTools', () => {
  let runProcessDesignPropose;
  let runProcessDesignApply;
  let toolRegistry;
  let ensureBootstrapped;

  before(() => {
    ({ runProcessDesignPropose, runProcessDesignApply } = require('../processDesignTools'));
    ({ toolRegistry, ensureBootstrapped } = require('../../index'));
    ensureBootstrapped();
  });

  it('registers propose and apply tools', () => {
    assert.ok(toolRegistry.hasTool('process.design.propose'));
    assert.ok(toolRegistry.hasTool('process.design.apply'));
    const apply = toolRegistry.getTool('process.design.apply');
    assert.equal(apply.risk, 'write');
  });

  it('denies propose without admin', async () => {
    const result = await runProcessDesignPropose(
      { prompt: 'When a deal is created, notify the owner' },
      { organizationId: 'org1', user: { role: 'user' } },
    );
    assert.equal(result.ok, false);
    assert.equal(result.denied, true);
  });

  it('proposes a grounded graph for admin', async () => {
    const result = await runProcessDesignPropose(
      { prompt: 'When a deal moves to Proposal, create a follow-up task' },
      { organizationId: 'org1', user: { role: 'admin', isOwner: false } },
    );
    assert.equal(result.ok, true);
    assert.ok(result.process?.nodes?.length > 0);
    assert.equal(result.process.status, 'draft');
  });

  it('returns confirmation contract before apply', async () => {
    const result = await runProcessDesignApply(
      { prompt: 'When a deal is created, notify the owner' },
      { organizationId: 'org1', user: { role: 'admin' } },
    );
    assert.equal(result.type, 'confirm_action');
    assert.equal(result.toolName, 'process.design.apply');
    assert.equal(result.payload?.process?.status, 'draft');
  });
});
