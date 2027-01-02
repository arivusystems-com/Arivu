const { describe, it, expect } = require('../../tests/helpers/jestStyle');
const { resolveGraphStartNodeId } = require('../processGraphUtils');

const graph = (type) => ({
  trigger: { type },
  nodes: [{ id: 't', type: 'trigger' }, { id: 'e', type: 'end' }],
  edges: [{ fromNodeId: 't', toNodeId: 'e' }]
});

describe('resolveGraphStartNodeId', () => {
  it('starts at the wired trigger node for every trigger type', () => {
    for (const type of ['domain_event', 'schedule', 'manual', 'webhook']) {
      expect(resolveGraphStartNodeId(graph(type))).toBe('t');
    }
  });

  it('starts at the first step when there is no trigger node', () => {
    expect(resolveGraphStartNodeId({ trigger: { type: 'schedule' }, nodes: [{ id: 'e', type: 'end' }] })).toBe('e');
  });
});
