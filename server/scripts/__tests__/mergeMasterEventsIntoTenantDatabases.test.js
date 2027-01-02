'use strict';

const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { MongoClient, ObjectId } = require('mongodb');
const { MongoMemoryServer } = require('mongodb-memory-server');

const { mergeOrganizationEvents, BACKUP_COLLECTION } = require('../mergeMasterEventsIntoTenantDatabases');

const organizationId = new ObjectId();
const older = new Date('2026-01-01T00:00:00Z');
const newer = new Date('2026-02-01T00:00:00Z');

function event(fields = {}) {
  const _id = fields._id || new ObjectId();
  return { _id, organizationId, eventId: String(_id), eventName: 'E', modifiedTime: older, ...fields };
}

describe('mergeOrganizationEvents', () => {
  let server;
  let client;
  let masterDb;
  let tenantDb;
  let calls;
  const numbering = {
    resync: async () => calls.push('resync'),
    allocate: async () => 'EVT-9'
  };
  const run = (options) => mergeOrganizationEvents({ masterDb, tenantDb, organizationId, numbering, ...options });

  before(async () => {
    server = await MongoMemoryServer.create();
    client = await MongoClient.connect(server.getUri());
    masterDb = client.db('master');
    tenantDb = client.db('tenant');
  });

  after(async () => {
    await client.close();
    await server.stop();
  });

  beforeEach(async () => {
    calls = [];
    await masterDb.dropDatabase();
    await tenantDb.dropDatabase();
  });

  it('writes nothing on a dry run', async () => {
    await masterDb.collection('events').insertOne(event());
    const reports = await run();
    assert.equal(reports.events.inserted, 1);
    assert.equal(await tenantDb.collection('events').countDocuments(), 0);
    assert.deepEqual(calls, []);
  });

  it('inserts missing events, leaves other organizations and master alone, and is idempotent', async () => {
    const mine = event();
    await masterDb.collection('events').insertMany([mine, event({ organizationId: new ObjectId() })]);
    await run({ apply: true });
    const again = await run({ apply: true });
    assert.deepEqual(await tenantDb.collection('events').find().toArray(), [mine]);
    assert.equal(again.events.unchanged, 1);
    assert.equal(await masterDb.collection('events').countDocuments(), 2);
    assert.deepEqual(calls, ['resync']);
  });

  it('keeps the newer copy and backs up what it overwrites', async () => {
    const a = new ObjectId();
    const b = new ObjectId();
    await masterDb.collection('events').insertMany([
      event({ _id: a, eventName: 'master newer', modifiedTime: newer }),
      event({ _id: b, eventName: 'master older' })
    ]);
    await tenantDb.collection('events').insertMany([
      event({ _id: a, eventName: 'tenant older' }),
      event({ _id: b, eventName: 'tenant newer', modifiedTime: newer })
    ]);
    const reports = await run({ apply: true });
    const names = (await tenantDb.collection('events').find().toArray()).map((d) => d.eventName).sort();
    assert.deepEqual(names, ['master newer', 'tenant newer']);
    assert.equal(reports.events.updated, 1);
    assert.equal(reports.events.keptTenant, 1);
    const backups = await tenantDb.collection(BACKUP_COLLECTION).find().toArray();
    assert.deepEqual(backups.map((d) => d.document.eventName), ['tenant older']);
  });

  it('blocks a duplicate event number unless renumbering is requested', async () => {
    const clashing = event({ eventNumber: 'EVT-1' });
    await masterDb.collection('events').insertOne(clashing);
    await tenantDb.collection('events').insertOne(event({ eventNumber: 'EVT-1' }));

    const blocked = await run({ apply: true });
    assert.equal(blocked.events.blocked.length, 1);
    assert.equal(await tenantDb.collection('events').countDocuments(), 1);

    await run({ apply: true, renumber: true });
    assert.equal((await tenantDb.collection('events').findOne({ _id: clashing._id })).eventNumber, 'EVT-9');

    await masterDb.collection('events').updateOne({ _id: clashing._id }, { $set: { modifiedTime: newer } });
    await run({ apply: true, renumber: true });
    assert.equal((await tenantDb.collection('events').findOne({ _id: clashing._id })).eventNumber, 'EVT-9');
  });

  it('copies only event activity from record activities', async () => {
    await masterDb.collection('recordactivities').insertMany([
      { organizationId, moduleKey: 'events' },
      { organizationId, moduleKey: 'deals' }
    ]);
    await run({ apply: true });
    assert.equal(await tenantDb.collection('recordactivities').countDocuments(), 1);
  });
});
