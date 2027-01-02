const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const RelationshipDefinition = require('../../models/RelationshipDefinition');
const RelationshipInstance = require('../../models/RelationshipInstance');
const ModuleDefinition = require('../../models/ModuleDefinition');
const CustomModuleRecord = require('../../models/CustomModuleRecord');
const Task = require('../../models/Task');
const { getTaskRelatedTypes } = require('../../services/taskRelatedTypesService');
const { populateTaskRelatedNames } = require('../../services/taskRelatedNames');
const { applyLinkToTask } = require('../../services/taskRelatedLinkSync');
const { runWithTenantContext } = require('../tenantContext');

const ORG = new mongoose.Types.ObjectId();
const OTHER = new mongoose.Types.ObjectId();
const USER = new mongoose.Types.ObjectId();
const RECORD = new mongoose.Types.ObjectId();
const as = (organizationId, fn) => runWithTenantContext({ organizationId }, async () => fn());
const vehicleTypes = async (organizationId) =>
  (await as(organizationId, () => getTaskRelatedTypes(organizationId))).filter((t) => t.moduleKey === 'vehicles');

describe('task related to a custom module', () => {
  let server;

  before(async () => {
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    await ModuleDefinition.collection.insertOne({
      organizationId: ORG,
      key: 'vehicles',
      moduleKey: 'vehicles',
      type: 'custom',
      label: 'Vehicle',
      fields: [{ key: 'plate', type: 'Text' }]
    });
    await RelationshipDefinition.create({
      organizationId: ORG,
      relationshipKey: 'tasks_vehicles',
      source: { appKey: 'platform', moduleKey: 'tasks' },
      target: { appKey: 'platform', moduleKey: 'vehicles' },
      cardinality: 'MANY_TO_MANY',
      ownership: 'SOURCE'
    });
    await CustomModuleRecord.collection.insertOne({ _id: RECORD, organizationId: ORG, moduleKey: 'vehicles', plate: 'KA-01' });
  });

  after(async () => {
    await mongoose.disconnect();
    await server.stop();
  });

  it('is offered to its own tenant only', async () => {
    const [entry] = await vehicleTypes(ORG);
    assert.deepEqual(
      [entry.type, entry.label, entry.endpoint, entry.displayField, entry.allowed],
      ['custom:vehicles', 'Vehicle', '/vehicles', 'plate', true]
    );
    assert.deepEqual(await vehicleTypes(OTHER), []);
  });

  it('saves, names and links the record', async () => {
    const task = await as(ORG, () => Task.create({
      organizationId: ORG, title: 'T', createdBy: USER, assignedTo: USER,
      relatedTo: { type: 'custom:vehicles', id: RECORD }
    }));
    const links = await RelationshipInstance.find({ organizationId: ORG }).lean();
    assert.equal(links.length, 1);
    assert.equal(String(links[0].target.recordId), String(RECORD));

    const rows = [{ relatedTo: { type: 'custom:vehicles', id: RECORD } }];
    await populateTaskRelatedNames(rows, ORG);
    assert.equal(rows[0].relatedTo.name, 'KA-01');

    const foreign = [{ relatedTo: { type: 'custom:vehicles', id: RECORD } }];
    await populateTaskRelatedNames(foreign, OTHER);
    assert.equal(foreign[0].relatedTo.name, undefined);
    assert.ok(task);
  });

  it('fills Related To when linked from the custom record', async () => {
    await RelationshipInstance.collection.deleteMany({});
    const task = await as(ORG, () => Task.create({ organizationId: ORG, title: 'U', createdBy: USER, assignedTo: USER }));
    await as(ORG, () => applyLinkToTask({
      organizationId: ORG,
      source: { moduleKey: 'tasks', recordId: task._id },
      target: { moduleKey: 'vehicles', recordId: RECORD }
    }));
    assert.equal((await Task.findById(task._id).lean()).relatedTo.type, 'custom:vehicles');
  });

  it('rejects a malformed type', () => {
    for (const type of ['custom:', 'custom:Bad Key', 'vehicles']) {
      assert.ok(new Task({ relatedTo: { type } }).validateSync()?.errors?.['relatedTo.type'], type);
    }
  });
});
