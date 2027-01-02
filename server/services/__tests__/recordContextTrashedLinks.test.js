const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const Case = require('../../models/Case');
const Task = require('../../models/Task');
const RelationshipDefinition = require('../../models/RelationshipDefinition');
const RelationshipInstance = require('../../models/RelationshipInstance');
const { getRecordContext } = require('../recordContextService');
const { getRecordLinks } = require('../../controllers/relationshipController');

const ORG = new mongoose.Types.ObjectId();
const CASE = new mongoose.Types.ObjectId();
const TASK = new mongoose.Types.ObjectId();

async function linkedTaskIds() {
  const context = await getRecordContext(ORG, 'HELPDESK', 'cases', CASE);
  const fromContext = context.relationships.flatMap((rel) => rel.records || []).map((rec) => String(rec.recordId));
  let body;
  const res = { status() { return this; }, json(value) { body = value; return this; } };
  await getRecordLinks({ user: { organizationId: ORG }, query: { appKey: 'helpdesk', moduleKey: 'cases', recordId: String(CASE) } }, res);
  return { fromContext, fromLinks: body.data.map((link) => String(link.relatedRecord.recordId)) };
}

test('a trashed task is hidden from its case and returns when restored', async () => {
  const server = await MongoMemoryServer.create();
  try {
    await mongoose.connect(server.getUri());
    await RelationshipDefinition.create({
      relationshipKey: 'task_cases',
      source: { appKey: 'platform', moduleKey: 'tasks' },
      target: { appKey: 'helpdesk', moduleKey: 'cases' },
      cardinality: 'MANY_TO_MANY',
      ownership: 'SOURCE',
      cascade: { onDelete: 'DETACH' },
      ui: { source: { showAs: 'TAB', label: 'Cases' }, target: { showAs: 'TAB', label: 'Tasks' } }
    });
    await Case.collection.insertOne({ _id: CASE, organizationId: ORG, title: 'Case', deletedAt: null });
    await Task.collection.insertOne({ _id: TASK, organizationId: ORG, title: 'Task', deletedAt: null });
    await RelationshipInstance.create({
      organizationId: ORG,
      createdBy: new mongoose.Types.ObjectId(),
      relationshipKey: 'task_cases',
      source: { appKey: 'platform', moduleKey: 'tasks', recordId: TASK },
      target: { appKey: 'helpdesk', moduleKey: 'cases', recordId: CASE }
    });
    const linked = { fromContext: [String(TASK)], fromLinks: [String(TASK)] };
    assert.deepEqual(await linkedTaskIds(), linked);

    await Task.collection.updateOne({ _id: TASK }, { $set: { deletedAt: new Date() } });
    assert.deepEqual(await linkedTaskIds(), { fromContext: [], fromLinks: [] });
    assert.equal(await RelationshipInstance.countDocuments({ organizationId: ORG }), 1);

    await Task.collection.updateOne({ _id: TASK }, { $set: { deletedAt: null } });
    assert.deepEqual(await linkedTaskIds(), linked);
  } finally {
    await mongoose.disconnect();
    await server.stop();
  }
});
