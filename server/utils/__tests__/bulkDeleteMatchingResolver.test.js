const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveMatchingRecordIds, MODEL_BY_KEY } = require('../../services/bulkDeleteMatchingResolver');

const ORG = '507f1f77bcf86cd799439011';
const OTHER_ORG = '507f1f77bcf86cd799439022';

async function capture(t, listQuery, moduleKey = 'tasks') {
  let captured;
  const cursor = { select: () => cursor, sort: () => cursor, lean: () => cursor, cursor: () => [] };
  t.mock.method(MODEL_BY_KEY, moduleKey, () => ({
    find: (query) => {
      captured = query;
      return cursor;
    },
  }));
  await resolveMatchingRecordIds({ moduleKey, organizationId: ORG, listQuery });
  return captured;
}

test('bulk matching: client keys cannot replace tenant or soft-delete scope', async (t) => {
  const query = await capture(t, {
    organizationId: OTHER_ORG,
    deletedAt: { $ne: null },
    status: 'open',
  });
  assert.equal(String(query.organizationId), ORG);
  assert.equal(query.deletedAt, null);
  assert.equal(query.status, 'open');
  assert.deepEqual(query.$and, [{ organizationId: OTHER_ORG }, { deletedAt: { $ne: null } }]);
});

test('bulk matching: top-level operators are rejected', async (t) => {
  await assert.rejects(capture(t, { $or: [{ organizationId: OTHER_ORG }] }), /Unsupported list filter/);
});

test('bulk matching: people status selects the same records as the list', async (t) => {
  const { applyListFilterQueryParam } = require('../listFilterQuery');
  const filterQuery = JSON.stringify({
    logic: 'AND',
    children: [{ fieldKey: 'derivedStatus', operator: 'is_any_of', value: ['New'] }],
  });
  for (const params of [{ derivedStatus: 'New' }, { lead_status: 'New' }, { filterQuery }]) {
    const query = await capture(t, { ...params, appKey: 'PLATFORM' }, 'people');
    assert.equal(String(query.organizationId), ORG);
    assert.equal(query.deletedAt, null);
    assert.equal(query.derivedStatus, undefined);
    assert.equal(query.lead_status, undefined);
    assert.deepEqual(query.$and, applyListFilterQueryParam({}, params, 'people').$and);
  }
});

test('bulk matching: date filters select the same records as the list', async (t) => {
  const { applyDateFilterQueryParams } = require('../listFilterQuery');
  const params = { createdAtPreset: 'today', status: 'open' };
  const query = await capture(t, params);
  assert.equal(query.createdAtPreset, undefined);
  assert.equal(query.status, 'open');
  assert.ok(query.$and[0].createdAt);
  assert.deepEqual(query.$and[0], applyDateFilterQueryParams({}, { createdAtPreset: 'today' }));
});

test('bulk matching: a date filter that cannot be read never widens the selection', async (t) => {
  const query = await capture(t, { createdAtPreset: 'no-such-preset' });
  assert.equal(query.createdAtPreset, 'no-such-preset');
});
