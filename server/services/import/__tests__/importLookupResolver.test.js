const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildLookupIndex,
  resolveLookupValue,
  applyImportLookups,
  fullNameKey,
} = require('../importLookupResolver');

const darshanId = '6a4cf8545595091b7983b1b5';
const otherUserId = '6a4cf8545595091b7983b1b6';
const userIndex = buildLookupIndex(
  [
    { _id: darshanId, firstName: 'Darshan', lastName: 'Admin', email: 'hello@arivusystems.com', username: 'Arivu Admin' },
    { _id: otherUserId, firstName: 'Arivu', lastName: 'Admin', email: 'other@arivusystems.com', username: 'other' },
  ],
  [
    (user) => user.email,
    (user) => user.username,
    (user) => fullNameKey(user.firstName, user.lastName),
  ]
);

const asterId = '6a4cf8545595091b7983c001';
const acmeOneId = '6a4cf8545595091b7983c002';
const acmeTwoId = '6a4cf8545595091b7983c003';
const orgIndex = buildLookupIndex(
  [
    { _id: asterId, name: 'Aster Technology Solutions' },
    { _id: acmeOneId, name: 'Acme' },
    { _id: acmeTwoId, name: 'ACME ' },
  ],
  [(organization) => organization.name]
);

test('resolveLookupValue returns empty for blank cells', () => {
  assert.deepEqual(resolveLookupValue('', userIndex, 'User'), {});
  assert.deepEqual(resolveLookupValue('   ', userIndex, 'User'), {});
  assert.deepEqual(resolveLookupValue(undefined, userIndex, 'User'), {});
});

test('resolveLookupValue resolves users by full name, email and username', () => {
  assert.deepEqual(resolveLookupValue('Darshan Admin', userIndex, 'User'), { id: darshanId });
  assert.deepEqual(resolveLookupValue('  darshan   admin  ', userIndex, 'User'), { id: darshanId });
  assert.deepEqual(resolveLookupValue('HELLO@arivusystems.com', userIndex, 'User'), { id: darshanId });
});

test('resolveLookupValue prefers earlier tiers over later ones', () => {
  // "Arivu Admin" is Darshan's username and the other user's full name.
  assert.deepEqual(resolveLookupValue('Arivu Admin', userIndex, 'User'), { id: darshanId });
});

test('resolveLookupValue resolves organizations by name, case-insensitively', () => {
  assert.deepEqual(resolveLookupValue('aster technology solutions', orgIndex, 'Organization'), { id: asterId });
});

test('resolveLookupValue rejects ambiguous names', () => {
  assert.deepEqual(resolveLookupValue('acme', orgIndex, 'Organization'), {
    error: 'Multiple Organization records match "acme"',
  });
});

test('resolveLookupValue accepts in-tenant ids and rejects unknown ids', () => {
  assert.deepEqual(resolveLookupValue(asterId, orgIndex, 'Organization'), { id: asterId });
  assert.deepEqual(resolveLookupValue('6a4cf8545595091b7983ffff', orgIndex, 'Organization'), {
    error: 'Organization not found: "6a4cf8545595091b7983ffff"',
  });
});

test('resolveLookupValue reports unknown names', () => {
  assert.deepEqual(resolveLookupValue('Aster Tech', orgIndex, 'Organization'), {
    error: 'Organization not found: "Aster Tech"',
  });
});

test('applyImportLookups replaces resolved values and leaves other fields alone', () => {
  const lookupContext = {
    fields: [
      { field: 'organization', target: 'Organization' },
      { field: 'lead_owner', target: 'User' },
    ],
    indexes: new Map([['Organization', orgIndex], ['User', userIndex]]),
  };
  const payload = { first_name: 'Asha', organization: 'Aster Technology Solutions', lead_owner: 'Darshan Admin' };

  assert.equal(applyImportLookups(payload, lookupContext), null);
  assert.deepEqual(payload, { first_name: 'Asha', organization: asterId, lead_owner: darshanId });
});

test('applyImportLookups combines every failed lookup into one row error', () => {
  const lookupContext = {
    fields: [
      { field: 'organization', target: 'Organization' },
      { field: 'lead_owner', target: 'User' },
    ],
    indexes: new Map([['Organization', orgIndex], ['User', userIndex]]),
  };
  const payload = { organization: 'Unknown Co', lead_owner: 'Nobody' };

  assert.equal(
    applyImportLookups(payload, lookupContext),
    'organization: Organization not found: "Unknown Co"; lead_owner: User not found: "Nobody"'
  );
});

test('applyImportLookups drops blank lookup cells so defaults apply', () => {
  const lookupContext = {
    fields: [{ field: 'assignedTo', target: 'User' }],
    indexes: new Map([['User', userIndex]]),
  };
  const payload = { name: 'Deal', assignedTo: '  ' };

  assert.equal(applyImportLookups(payload, lookupContext), null);
  assert.deepEqual(payload, { name: 'Deal' });
});

test('applyImportLookups requires ids for targets without name matching', () => {
  const projectIndex = buildLookupIndex([{ _id: asterId }], []);
  const lookupContext = {
    fields: [{ field: 'projectId', target: 'Project' }],
    indexes: new Map([['Project', projectIndex]]),
  };

  assert.equal(
    applyImportLookups({ projectId: 'Website Revamp' }, lookupContext),
    'projectId: expected a record ID, got "Website Revamp"'
  );
  assert.equal(applyImportLookups({ projectId: asterId }, lookupContext), null);
  assert.equal(
    applyImportLookups({ projectId: '6a4cf8545595091b7983ffff' }, lookupContext),
    'projectId: Project not found: "6a4cf8545595091b7983ffff"'
  );
});

test('applyImportLookups rejects ids that were not loaded for the tenant', () => {
  const lookupContext = {
    fields: [{ field: 'projectId', target: 'Project' }],
    indexes: new Map(),
  };

  assert.equal(
    applyImportLookups({ projectId: asterId }, lookupContext),
    `projectId: Project not found: "${asterId}"`
  );
});

test('applyImportLookups resolves every value of a multi-reference field', () => {
  const lookupContext = {
    fields: [{ field: 'linked_orgs', target: 'Organization', multiple: true }],
    indexes: new Map([['Organization', orgIndex]]),
  };

  const fromCell = { linked_orgs: 'aster technology solutions, ' };
  assert.equal(applyImportLookups(fromCell, lookupContext), null);
  assert.deepEqual(fromCell.linked_orgs, [asterId]);

  const fromArray = { linked_orgs: ['Aster Technology Solutions', 'Acme', 'Missing Co'] };
  assert.equal(
    applyImportLookups(fromArray, lookupContext),
    'linked_orgs: Multiple Organization records match "Acme"; linked_orgs: Organization not found: "Missing Co"'
  );

  const blank = { linked_orgs: [] };
  assert.equal(applyImportLookups(blank, lookupContext), null);
  assert.equal('linked_orgs' in blank, false);
});
