const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const { assignOwners } = require('../../scripts/assignRelationshipDefinitionOwners');

const A = new mongoose.Types.ObjectId();
const B = new mongoose.Types.ObjectId();
const definition = (relationshipKey) => ({ relationshipKey, organizationId: null, enabled: true });
const settings = (organizationId, ...keys) => ({ organizationId, key: 'tasks', relationships: keys.map((relationshipKey) => ({ relationshipKey })) });

describe('assigning owners to relationship definitions', () => {
  let server;
  let db;
  const run = (options) => assignOwners(db, (name) => mongoose.connection.useDb(name).db, new Set(['platform_rel']), options);
  const rows = async () => (await db.collection('relationshipdefinitions').find().toArray())
    .map((d) => `${d.relationshipKey}:${String(d.organizationId)}:${d.enabled}`).sort();

  before(async () => {
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    db = mongoose.connection.db;
    await db.collection('relationshipdefinitions').createIndex({ relationshipKey: 1 }, { unique: true });
    await db.collection('relationshipdefinitions').insertMany(['platform_rel', 'one', 'two', 'unused', 'kept'].map(definition));
    await db.collection('organizations').insertMany([{ _id: A }, { _id: B }]);
    await db.collection('moduledefinitions').insertMany([settings(A, 'one', 'two', 'kept'), settings(B, 'two')]);
  });

  after(async () => {
    await mongoose.disconnect();
    await server.stop();
  });

  it('writes nothing on a dry run', async () => {
    const before = await rows();
    const { changes } = await run();
    assert.deepEqual(
      Object.fromEntries(changes.map((c) => [c.relationshipKey, c.action])),
      { one: 'ASSIGN_TO_TENANT', two: 'COPY_PER_TENANT', unused: 'DISABLE', kept: 'ASSIGN_TO_TENANT' }
    );
    assert.deepEqual(await rows(), before);
  });

  it('refuses to apply while the old index exists', async () => {
    await assert.rejects(run({ apply: true }), /migrateRelationshipDefinitionIndex/);
  });

  it('assigns, copies and disables, leaving skipped and platform rows alone', async () => {
    await db.collection('relationshipdefinitions').dropIndex('relationshipKey_1');
    await run({ apply: true, skip: new Set(['kept']) });
    const expected = [
      `kept:null:true`, `one:${A}:true`, 'platform_rel:null:true',
      `two:${A}:true`, `two:${B}:true`, 'unused:null:false'
    ].sort();
    assert.deepEqual(await rows(), expected);
    await run({ apply: true, skip: new Set(['kept']) });
    assert.deepEqual(await rows(), expected);
  });
});
