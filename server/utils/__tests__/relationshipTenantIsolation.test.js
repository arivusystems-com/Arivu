const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const RelationshipDefinition = require('../../models/RelationshipDefinition');
const registry = require('../relationshipRegistry');
const { getEffectiveRelationships } = require('../tenantMetadata');
const { runWithTenantContext } = require('../tenantContext');
const { migrateIndex } = require('../../scripts/migrateRelationshipDefinitionIndex');

const TENANT_A = new mongoose.Types.ObjectId();
const TENANT_B = new mongoose.Types.ObjectId();
const as = (organizationId, fn) => runWithTenantContext({ organizationId }, async () => fn());

const definition = (relationshipKey, organizationId) => ({
  ...(organizationId ? { organizationId } : {}),
  relationshipKey,
  source: { appKey: 'platform', moduleKey: 'tasks' },
  target: { appKey: 'sales', moduleKey: 'quotes' },
  cardinality: 'MANY_TO_MANY',
  ownership: 'SOURCE'
});

const keys = async () => (await RelationshipDefinition.find().lean()).map((d) => d.relationshipKey).sort();

describe('relationship definition tenant isolation', () => {
  let server;

  before(async () => {
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri(), { autoIndex: false });
    await RelationshipDefinition.collection.createIndex({ relationshipKey: 1 }, { unique: true });
    await migrateIndex(RelationshipDefinition.collection, true);
    await RelationshipDefinition.create(definition('platform_rel'));
    await RelationshipDefinition.create(definition('a_only', TENANT_A));
    await registry.refreshRelationshipKeyCache();
  });

  after(async () => {
    await mongoose.disconnect();
    await server.stop();
  });

  it('shows a tenant only platform rows and its own', async () => {
    assert.deepEqual(await as(TENANT_A, keys), ['a_only', 'platform_rel']);
    assert.deepEqual(await as(TENANT_B, keys), ['platform_rel']);
    assert.deepEqual(await keys(), ['platform_rel']);
  });

  it('scopes the shared registry cache per tenant', async () => {
    await as(TENANT_A, () => {
      assert.equal(registry.has('a_only'), true);
      assert.equal(registry.getIncomingRelationships('sales', 'quotes').length, 2);
    });
    await as(TENANT_B, () => {
      assert.equal(registry.has('a_only'), false);
      assert.equal(registry.get('a_only'), undefined);
      assert.equal(registry.getIncomingRelationships('sales', 'quotes').length, 1);
    });
  });

  it('scopes by an explicit tenant when there is no request context', async () => {
    const effective = await getEffectiveRelationships(TENANT_B, 'platform', 'tasks');
    assert.deepEqual(effective.map((d) => d.relationshipKey), ['platform_rel']);
  });

  it('lets two tenants define the same key, and keeps platform writes off both', async () => {
    await RelationshipDefinition.create(definition('a_only', TENANT_B));
    await as(TENANT_A, () =>
      RelationshipDefinition.updateOne({ relationshipKey: 'a_only' }, { $set: { enabled: false } }, { upsert: true })
    ).catch(() => {});
    const tenantRows = await RelationshipDefinition.find({ organizationId: { $in: [TENANT_A, TENANT_B] } }).lean();
    assert.equal(tenantRows.length, 2);
    assert.ok(tenantRows.every((row) => row.enabled));
  });
});
