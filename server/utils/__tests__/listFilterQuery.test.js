const test = require('node:test');
const assert = require('node:assert/strict');
const {
  applyFlatAssignedToQueryParam,
  applyListFilterQueryParam,
} = require('../listFilterQuery');

const userId = '507f1f77bcf86cd799439011';

test('applyFlatAssignedToQueryParam: me resolves to context userId', () => {
  const query = applyFlatAssignedToQueryParam(
    { organizationId: 'org1' },
    { assignedTo: 'me' },
    'events',
    { userId }
  );
  assert.deepEqual(query, { organizationId: 'org1', assignedTo: userId });
});

test('applyFlatAssignedToQueryParam: rewrites stamped me on query', () => {
  const query = applyFlatAssignedToQueryParam(
    { assignedTo: 'me' },
    {},
    'deals',
    { userId }
  );
  assert.deepEqual(query, { assignedTo: userId });
});

test('applyFlatAssignedToQueryParam: unassigned uses null-or-missing clause', () => {
  const query = applyFlatAssignedToQueryParam(
    { organizationId: 'org1' },
    { assignedTo: 'unassigned' },
    'invoices',
    { userId }
  );
  assert.equal(query.organizationId, 'org1');
  assert.equal(query.assignedTo, undefined);
  assert.deepEqual(query.$and, [
    { $or: [{ assignedTo: null }, { assignedTo: { $exists: false } }] },
  ]);
});

test('applyFlatAssignedToQueryParam: ignored for modules without assignedTo', () => {
  const query = applyFlatAssignedToQueryParam(
    { organizationId: 'org1' },
    { assignedTo: 'me' },
    'items',
    { userId }
  );
  assert.deepEqual(query, { organizationId: 'org1' });
});

test('applyListFilterQueryParam: applies assignedTo even without filterQuery', () => {
  const query = applyListFilterQueryParam(
    { organizationId: 'org1' },
    { assignedTo: 'me' },
    'quotes',
    { userId }
  );
  assert.deepEqual(query, { organizationId: 'org1', assignedTo: userId });
});

test('applyListFilterQueryParam: applies flat createdBy me', () => {
  const query = applyListFilterQueryParam(
    { organizationId: 'org1' },
    { createdBy: 'me' },
    'tasks',
    { userId }
  );
  assert.deepEqual(query, { organizationId: 'org1', createdBy: userId });
});

test('applyListFilterQueryParam: applies flat createdBy unassigned', () => {
  const query = applyListFilterQueryParam(
    { organizationId: 'org1' },
    { createdBy: 'unassigned' },
    'tasks',
    { userId }
  );
  assert.equal(query.organizationId, 'org1');
  assert.equal(query.createdBy, undefined);
  assert.deepEqual(query.$and, [
    { $or: [{ createdBy: null }, { createdBy: { $exists: false } }] },
  ]);
});

test('applyListFilterQueryParam: createdBy via filterQuery AST', () => {
  const filterQuery = JSON.stringify({
    logic: 'AND',
    children: [{ fieldKey: 'createdBy', operator: 'is', value: userId }],
  });
  const query = applyListFilterQueryParam(
    { organizationId: 'org1' },
    { filterQuery },
    'tasks',
    { userId }
  );
  assert.deepEqual(query, {
    organizationId: 'org1',
    $and: [{ createdBy: userId }],
  });
});

test('date params never replace tenant or soft-delete scope', () => {
  const scope = { organizationId: 'org1', deletedAt: null };
  for (const [suffix, extra] of [['Op', 'notEmpty'], ['Op', 'empty'], ['Preset', 'today']]) {
    const query = applyListFilterQueryParam(
      scope,
      { [`organizationId${suffix}`]: extra, [`deletedAt${suffix}`]: extra },
      'tasks',
      { userId }
    );
    assert.equal(query.organizationId, 'org1');
    assert.equal(query.deletedAt, null);
    assert.ok(query.$and.length >= 2);
  }
});

test('date params: plain fields keep their top-level condition and operators are ignored', () => {
  const query = applyListFilterQueryParam(
    { organizationId: 'org1' },
    { dueDateOp: 'notEmpty', $orOp: 'notEmpty' },
    'tasks'
  );
  assert.deepEqual(query, { organizationId: 'org1', dueDate: { $exists: true, $ne: null } });
});

test('identity params narrow an existing visibility scope instead of replacing it', () => {
  const other = '507f1f77bcf86cd799439022';
  const visible = { organizationId: 'org1', assignedTo: userId };
  for (const [raw, clause] of [
    [other, { assignedTo: other }],
    ['unassigned', { $or: [{ assignedTo: null }, { assignedTo: { $exists: false } }] }],
    ['assigned', { assignedTo: { $ne: null, $exists: true } }],
  ]) {
    const query = applyListFilterQueryParam(visible, { assignedTo: raw }, 'invoices', { userId });
    assert.deepEqual(query, { ...visible, $and: [clause] });
  }
  assert.deepEqual(
    applyListFilterQueryParam(visible, { assignedTo: 'me' }, 'invoices', { userId }),
    visible
  );
  const scopedCreator = { createdBy: { $in: [userId] } };
  assert.deepEqual(applyListFilterQueryParam(scopedCreator, { createdBy: other }, 'people', {}), {
    ...scopedCreator,
    $and: [{ createdBy: other }],
  });
});

test('identity params: a raw token copied by the builder is still dropped', () => {
  const query = applyListFilterQueryParam(
    { organizationId: 'org1', assignedTo: 'unassigned' },
    { assignedTo: 'unassigned' },
    'deals',
    { userId }
  );
  assert.equal('assignedTo' in query, false);
});

test('deals list: request assignedTo cannot widen the ownership filter', async () => {
  const { buildDealsListQuery } = require('../listQueryBuilders/dealsListQuery');
  const query = await buildDealsListQuery({
    user: { _id: userId, organizationId: 'org1' },
    filterByUser: userId,
    sharingOwnerField: 'assignedTo',
    query: { assignedTo: '507f1f77bcf86cd799439022' },
  });
  assert.deepEqual(query.$and, [{ assignedTo: userId }]);
  assert.equal(query.assignedTo, '507f1f77bcf86cd799439022');
});
