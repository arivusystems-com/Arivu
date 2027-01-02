'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const RelationshipInstance = require('../../models/RelationshipInstance');
const RelationshipDefinition = require('../../models/RelationshipDefinition');
const TenantRelationshipConfiguration = require('../../models/TenantRelationshipConfiguration');
const { linkRecords } = require('../relationshipController');

const PERSON = '65a000000000000000000001';
const ORG = '65a000000000000000000002';
const OTHER_ORG = '65a000000000000000000003';

/** The person is already linked to ORG, as creating a person with an organization does. */
async function linkPersonTo(t, orgId) {
  const existing = { target: { recordId: ORG } };
  t.mock.method(RelationshipDefinition, 'findOne', async () => ({
    cardinality: 'MANY_TO_ONE',
    source: { appKey: 'sales', moduleKey: 'people' },
    target: { appKey: 'sales', moduleKey: 'organizations' }
  }));
  t.mock.method(TenantRelationshipConfiguration, 'findOne', async () => null);
  t.mock.method(RelationshipInstance, 'findOne', (query) => {
    const target = query['target.recordId'];
    const found = target && target !== ORG ? null : existing;
    return Object.assign(Promise.resolve(found), { lean: async () => found });
  });
  const create = t.mock.method(RelationshipInstance, 'create', async () => ({}));

  const res = {
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
  await linkRecords({
    user: { organizationId: '65a0000000000000000000aa', _id: '65a0000000000000000000bb' },
    body: {
      relationshipKey: 'people_organizations',
      source: { appKey: 'SALES', moduleKey: 'people', recordId: PERSON },
      target: { appKey: 'SALES', moduleKey: 'organizations', recordId: orgId }
    }
  }, res);
  assert.equal(create.mock.callCount(), 0);
  return res;
}

test('linking an existing many-to-one pair again reports a duplicate, not a cardinality failure', async (t) => {
  const res = await linkPersonTo(t, ORG);
  assert.equal(res.statusCode, 409);
});

test('linking a second organization to the person is still rejected', async (t) => {
  const res = await linkPersonTo(t, OTHER_ORG);
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.message, 'Cardinality validation failed');
});
