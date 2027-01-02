const test = require('node:test');
const assert = require('node:assert/strict');
const User = require('../../models/User');
const Organization = require('../../models/Organization');
const { runWithTimeZone } = require('../timeZone');
const { buildOrganizationListMongoQuery } = require('../organizationsListQuery');

const TENANT_USER = '507f1f77bcf86cd799439011';
const SCOPE = { deletedAt: null, createdBy: { $in: [TENANT_USER] }, isTenant: false };

function build(t, params) {
  const lean = (value) => ({ select: () => ({ lean: async () => value }) });
  t.mock.method(User, 'find', () => lean([{ _id: TENANT_USER }]));
  t.mock.method(Organization, 'findById', () => lean({ name: 'Acme' }));
  return runWithTimeZone('Asia/Kolkata', () =>
    buildOrganizationListMongoQuery({ tenantOrganizationId: 't1', params, appKey: 'PLATFORM' })
  );
}

function assertScoped(query) {
  const { deletedAt, createdBy, isTenant } = query;
  assert.deepEqual({ deletedAt, createdBy, isTenant }, SCOPE);
}

test('organizations list: no date params leaves the query unchanged', async (t) => {
  assert.deepEqual(await build(t, {}), SCOPE);
});

test('organizations list: Created On Today covers the current day in the user time zone', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-23T20:00:00.000Z') });
  const query = await build(t, { createdAtPreset: 'today' });
  assertScoped(query);
  assert.deepEqual(query.$and, [
    {
      createdAt: {
        $gte: new Date('2026-12-23T18:30:00.000Z'),
        $lte: new Date('2026-12-24T18:29:59.999Z'),
      },
    },
  ]);
});

test('organizations list: Created On specific dates', async (t) => {
  const start = new Date('2026-12-21T18:30:00.000Z');
  const end = new Date('2026-12-22T18:29:59.999Z');
  const cases = [
    [{ createdAtOp: 'on', createdAt: '2026-12-22' }, { $gte: start, $lte: end }],
    [{ createdAtOp: 'before', createdAtTo: '2026-12-22' }, { $lte: end }],
    [{ createdAtOp: 'after', createdAtFrom: '2026-12-22' }, { $gte: start }],
    [
      { createdAtOp: 'between', createdAtFrom: '2026-12-22', createdAtTo: '2026-12-22' },
      { $gte: start, $lte: end },
    ],
  ];
  for (const [params, createdAt] of cases) {
    const query = await build(t, params);
    assertScoped(query);
    assert.deepEqual(query.$and, [{ createdAt }], params.createdAtOp);
  }
});

test('organizations list: date filter combines with search and unassigned', async (t) => {
  const withoutDate = await build(t, { search: 'acme', assignedTo: 'unassigned' });
  const query = await build(t, {
    search: 'acme',
    assignedTo: 'unassigned',
    createdAtOp: 'notEmpty',
  });
  assertScoped(query);
  assert.deepEqual(query.$and, [
    ...withoutDate.$and,
    { createdAt: { $exists: true, $ne: null } },
  ]);
});

test('organizations list: date params cannot replace tenant scoping', async (t) => {
  assertScoped(
    await build(t, {
      createdByOp: 'notEmpty',
      isTenantOp: 'notEmpty',
      deletedAtOp: 'notEmpty',
    })
  );
});

test('merging search and assignee keeps existing $and scope', () => {
  const { mergeSearchAndAssignedToFilters } = require('../organizationsListQuery');
  const scope = { assignedTo: TENANT_USER };
  const query = mergeSearchAndAssignedToFilters(
    { $or: [{ a: 1 }], $and: [scope] },
    { $or: [{ name: 'x' }] },
    null
  );
  assert.deepEqual(query, { $and: [scope, { $or: [{ a: 1 }] }, { $or: [{ name: 'x' }] }] });
});

/** Evaluates the operators the status filters emit, after Mongoose casting. */
function matchesQuery(doc, query) {
  const read = (path) => path.split('.').reduce((value, key) => value?.[key], doc) ?? null;
  const matchesValue = (actual, expected) => {
    if (expected instanceof RegExp) return typeof actual === 'string' && expected.test(actual);
    if (expected?.$in) return expected.$in.includes(actual);
    if (expected?.$nin) return !expected.$nin.includes(actual);
    if (expected?.$ne) return actual !== expected.$ne;
    if (typeof expected === 'string') return actual === expected;
    assert.fail(`unexpected condition ${JSON.stringify(expected)}`);
  };
  return Object.entries(query).every(([key, value]) => {
    if (key === '$and') return value.every((clause) => matchesQuery(doc, clause));
    if (key === '$or') return value.some((clause) => matchesQuery(doc, clause));
    if (key === '$nor') return !value.some((clause) => matchesQuery(doc, clause));
    return matchesValue(read(key), value);
  });
}

const STATUS_DOCS = {
  customerActive: { types: ['Customer'], customerStatus: 'Active' },
  leadProspect: { types: ['Marketing Lead', 'Vendor'], customerStatus: 'Prospect', vendorStatus: 'Approved' },
  partnerActive: { types: ['partner'], partnerStatus: 'Active', customerStatus: 'Churned' },
  vendorApproved: { types: ['Vendor'], vendorStatus: 'Approved' },
  derived: { types: ['Customer'], customerStatus: 'Active', derivedStatus: 'On Hold' },
  customerBlank: { types: ['Customer'], customerStatus: '' },
  untyped: { types: [], customerStatus: 'Active' },
};

async function matchingDocs(t, params) {
  const query = await build(t, params);
  assertScoped(query);
  const { $and } = Organization.find({ $and: query.$and }).cast();
  return Object.keys(STATUS_DOCS).filter((name) => matchesQuery(STATUS_DOCS[name], { $and }));
}

const statusQuery = (operator, value) => ({
  filterQuery: JSON.stringify({ logic: 'AND', children: [{ fieldKey: 'derivedStatus', operator, value }] }),
});

test('organizations list: Status filter matches the displayed status', async (t) => {
  const cases = [
    [statusQuery('is_any_of', ['Active']), ['customerActive', 'partnerActive']],
    [statusQuery('is_any_of', ['Prospect', 'Approved']), ['leadProspect', 'vendorApproved']],
    [statusQuery('is', 'On Hold'), ['derived']],
    [statusQuery('is', ['Active', 'On Hold']), ['customerActive', 'partnerActive', 'derived']],
    [statusQuery('contains', 'appro'), ['vendorApproved']],
    [statusQuery('is_not', 'Active'), ['leadProspect', 'vendorApproved', 'derived', 'customerBlank', 'untyped']],
    [statusQuery('is_empty', null), ['customerBlank', 'untyped']],
    [statusQuery('is_not_empty', '__not_empty__'), ['customerActive', 'leadProspect', 'partnerActive', 'vendorApproved', 'derived']],
    [{ derivedStatus: 'Active' }, ['customerActive', 'partnerActive']],
    [{ derivedStatus: 'On Hold,Approved' }, ['vendorApproved', 'derived']],
    [{ derivedStatus: 'null' }, ['customerBlank', 'untyped']],
  ];
  for (const [params, expected] of cases) {
    assert.deepEqual(await matchingDocs(t, params), expected, JSON.stringify(params));
  }
});

test('organizations list: Status combines with search, assignee and dates', async (t) => {
  const others = { search: 'acme', assignedTo: 'unassigned', createdAtOp: 'notEmpty' };
  const without = await build(t, others);
  const query = await build(t, { ...others, ...statusQuery('is_any_of', ['Active']) });
  assertScoped(query);
  assert.deepEqual(query.$and.slice(0, -1), without.$and);
  assert.equal(query.$and.length, without.$and.length + 1);
});

const PEOPLE_DOCS = {
  leadNew: { participations: { SALES: { role: 'Lead', lead_status: 'New', contact_status: 'Active' } } },
  contactActive: { participations: { SALES: { role: 'Contact', lead_status: 'New', contact_status: 'Active' } } },
  inquiryNew: { participations: { SALES: { role: 'Inquiry', lead_status: 'New', contact_status: 'Active' } } },
  noRoleActive: { participations: { SALES: { contact_status: 'Active' } } },
  derived: { derivedStatus: 'Qualified', participations: { SALES: { role: 'Lead', lead_status: 'New' } } },
  contactBlank: { participations: { SALES: { role: 'Contact', lead_status: 'New' } } },
  helpdeskOnly: { participations: { HELPDESK: { role: 'Customer' } } },
};

/** What the list shows: client resolvePeopleListStatus over the flattened record. */
function displayedPeopleStatus({ derivedStatus, participations: { SALES = {} } }) {
  if (derivedStatus) return derivedStatus;
  if (SALES.role === 'Lead') return SALES.lead_status || null;
  if (SALES.role === 'Contact') return SALES.contact_status || null;
  return SALES.lead_status || SALES.contact_status || null;
}

test('people list: status filters match what the list shows', () => {
  const { applyListFilterQueryParam } = require('../listFilterQuery');
  const People = require('../../models/People');
  const find = (params) => {
    const query = applyListFilterQueryParam({ deletedAt: null }, params, 'people');
    assert.equal(query.deletedAt, null);
    const { $and } = People.find({ $and: query.$and }).cast();
    return Object.keys(PEOPLE_DOCS).filter((name) => matchesQuery(PEOPLE_DOCS[name], { $and }));
  };
  const rule = (fieldKey, operator, value) => ({
    filterQuery: JSON.stringify({ logic: 'AND', children: [{ fieldKey, operator, value }] }),
  });
  const shown = (predicate) =>
    Object.keys(PEOPLE_DOCS).filter((name) => predicate(displayedPeopleStatus(PEOPLE_DOCS[name])));

  assert.deepEqual(shown((s) => s === 'New'), ['leadNew', 'inquiryNew']);
  assert.deepEqual(find(rule('derivedStatus', 'is_any_of', ['New'])), shown((s) => s === 'New'));
  assert.deepEqual(find(rule('derivedStatus', 'is_any_of', ['Active', 'Qualified'])), shown((s) => ['Active', 'Qualified'].includes(s)));
  assert.deepEqual(find(rule('derivedStatus', 'is_not', 'New')), shown((s) => s !== 'New'));
  assert.deepEqual(find(rule('derivedStatus', 'is_empty')), shown((s) => !s));
  assert.deepEqual(find(rule('derivedStatus', 'is_not_empty')), shown(Boolean));
  assert.deepEqual(find({ derivedStatus: 'New,Active' }), shown((s) => ['New', 'Active'].includes(s)));

  assert.deepEqual(find(rule('lead_status', 'is_any_of', ['New'])), ['leadNew', 'contactActive', 'inquiryNew', 'derived', 'contactBlank']);
  assert.deepEqual(find(rule('contact_status', 'is_empty')), ['derived', 'contactBlank', 'helpdeskOnly']);
  assert.deepEqual(find({ contact_status: 'Active' }), ['leadNew', 'contactActive', 'inquiryNew', 'noRoleActive']);
});

test('status rules outside lists keep matching the stored field', () => {
  const { compileNode } = require('../filterQueryCompiler');
  for (const moduleKey of ['organizations', 'people']) {
    assert.deepEqual(
      compileNode({ fieldKey: 'derivedStatus', operator: 'is_any_of', value: ['Active'] }, moduleKey),
      { derivedStatus: { $in: ['Active'] } }
    );
  }
});
