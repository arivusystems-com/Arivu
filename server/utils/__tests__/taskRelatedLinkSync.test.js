const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const RelationshipDefinition = require('../../models/RelationshipDefinition');
const RelationshipInstance = require('../../models/RelationshipInstance');
const Task = require('../../models/Task');
const Case = require('../../models/Case');
const { applyLinkToTask, applyUnlinkToTask } = require('../../services/taskRelatedLinkSync');
const { backfill } = require('../../scripts/backfillTaskRelatedLinks');
const { runWithTenantContext } = require('../tenantContext');

const ORG = new mongoose.Types.ObjectId();
const USER = new mongoose.Types.ObjectId();
const CASE_1 = new mongoose.Types.ObjectId();
const CASE_2 = new mongoose.Types.ObjectId();
const FOREIGN_CASE = new mongoose.Types.ObjectId();

const links = async (connection) => {
  const Model = connection ? connection.model('RelationshipInstance') : RelationshipInstance;
  return (await Model.find({ organizationId: ORG }).lean()).map((l) => String(l.target.recordId)).sort();
};
const createTask = (relatedTo) => Task.create({
  organizationId: ORG, title: 'T', createdBy: USER, assignedTo: USER, ...(relatedTo ? { relatedTo } : {})
});
const caseEnd = (recordId) => ({ appKey: 'helpdesk', moduleKey: 'cases', recordId });
const taskEnd = (recordId) => ({ appKey: 'platform', moduleKey: 'tasks', recordId });

describe('task related-to link sync', () => {
  let server;

  before(async () => {
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    await RelationshipDefinition.create({
      relationshipKey: 'task_cases',
      source: { appKey: 'platform', moduleKey: 'tasks' },
      target: { appKey: 'helpdesk', moduleKey: 'cases' },
      cardinality: 'MANY_TO_MANY',
      ownership: 'SOURCE'
    });
    await Case.collection.insertMany([
      { _id: CASE_1, organizationId: ORG },
      { _id: CASE_2, organizationId: ORG },
      { _id: FOREIGN_CASE, organizationId: new mongoose.Types.ObjectId() }
    ]);
  });

  after(async () => {
    await mongoose.disconnect();
    await server.stop();
  });

  beforeEach(async () => {
    await Task.collection.deleteMany({});
    await RelationshipInstance.collection.deleteMany({});
  });

  it('follows the task through create, change and clear', async () => {
    const task = await createTask({ type: 'case', id: CASE_1 });
    assert.deepEqual(await links(), [String(CASE_1)]);

    const loaded = await Task.findById(task._id);
    loaded.relatedTo = { type: 'case', id: CASE_2 };
    await loaded.save();
    assert.deepEqual(await links(), [String(CASE_2)]);

    await Task.findByIdAndUpdate(task._id, { relatedTo: { type: 'none', id: null } });
    assert.deepEqual(await links(), []);
  });

  it('never links a record from another tenant', async () => {
    await createTask({ type: 'case', id: FOREIGN_CASE });
    assert.deepEqual(await links(), []);
  });

  it('fills an empty Related To on link and clears it on unlink', async () => {
    const task = await createTask();
    const pair = { organizationId: ORG, source: taskEnd(task._id), target: caseEnd(CASE_1) };
    await applyLinkToTask(pair);
    assert.equal(String((await Task.findById(task._id)).relatedTo.id), String(CASE_1));

    await applyLinkToTask({ ...pair, target: caseEnd(CASE_2) });
    assert.equal(String((await Task.findById(task._id)).relatedTo.id), String(CASE_1));

    await applyUnlinkToTask(pair);
    assert.equal((await Task.findById(task._id)).relatedTo.type, 'none');
  });

  it('works on a tenant database connection', async () => {
    const connection = mongoose.connection.useDb('tenant_db');
    await runWithTenantContext({ organizationId: ORG, connection }, async () => {
      await Case.collection.insertOne({ _id: CASE_1, organizationId: ORG });
      await createTask({ type: 'case', id: CASE_1 });
      assert.deepEqual(await links(connection), [String(CASE_1)]);
    });
    assert.deepEqual(await links(), []);
  });

  it('backfills existing tasks, writing nothing on a dry run', async () => {
    const Organization = require('../../models/Organization');
    await Organization.collection.insertOne({ _id: ORG, name: 'Org' });
    await Task.collection.insertOne({ organizationId: ORG, createdBy: USER, relatedTo: { type: 'case', id: CASE_1 }, deletedAt: null });

    assert.equal((await backfill({ apply: false })).created, 1);
    assert.deepEqual(await links(), []);
    assert.equal((await backfill({ apply: true })).created, 1);
    assert.equal((await backfill({ apply: true })).exists, 1);
  });
});
