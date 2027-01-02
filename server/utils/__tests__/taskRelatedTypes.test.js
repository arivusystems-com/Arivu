const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const RelationshipDefinition = require('../../models/RelationshipDefinition');
const TenantRelationshipConfiguration = require('../../models/TenantRelationshipConfiguration');
const Case = require('../../models/Case');
const Task = require('../../models/Task');
const { getTaskRelatedTypes } = require('../../services/taskRelatedTypesService');
const { populateTaskRelatedNames } = require('../../services/taskRelatedNames');
const { TASK_RELATED_MODULES } = require('../../constants/taskRelatedModules');

const TENANT_A = new mongoose.Types.ObjectId();
const TENANT_B = new mongoose.Types.ObjectId();

const link = (relationshipKey, moduleKey, organizationId) => ({
  ...(organizationId ? { organizationId } : {}),
  relationshipKey,
  source: { appKey: 'platform', moduleKey: 'tasks' },
  target: { appKey: 'platform', moduleKey },
  cardinality: 'MANY_TO_MANY',
  ownership: 'SOURCE'
});

const allowed = async (organizationId) =>
  (await getTaskRelatedTypes(organizationId)).filter((t) => t.allowed).map((t) => t.type);

describe('task related types', () => {
  let server;

  before(async () => {
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    await RelationshipDefinition.create([link('task_cases', 'cases'), link('tasks_quotes', 'quotes', TENANT_A)]);
  });

  after(async () => {
    await mongoose.disconnect();
    await server.stop();
  });

  it('offers built-ins plus what is configured for the tenant', async () => {
    const builtIns = ['contact', 'deal', 'organization', 'project'];
    assert.deepEqual(await allowed(TENANT_A), [...builtIns, 'case', 'quote']);
    assert.deepEqual(await allowed(TENANT_B), [...builtIns, 'case']);
  });

  it('drops a type the tenant disabled', async () => {
    await TenantRelationshipConfiguration.create({ organizationId: TENANT_B, relationshipKey: 'task_cases', enabled: false });
    assert.equal((await allowed(TENANT_B)).includes('case'), false);
    assert.equal((await allowed(TENANT_A)).includes('case'), true);
  });

  it('accepts every registered type on a task and rejects others', () => {
    const errorFor = (type) => new Task({ relatedTo: { type } }).validateSync()?.errors?.['relatedTo.type'];
    for (const entry of TASK_RELATED_MODULES) assert.equal(errorFor(entry.type), undefined, entry.type);
    assert.ok(errorFor('nonsense'));
  });

  it('resolves a case name only for its own tenant', async () => {
    const id = new mongoose.Types.ObjectId();
    await Case.collection.insertOne({ _id: id, organizationId: TENANT_A, title: 'Broken printer' });
    const task = () => [{ relatedTo: { type: 'case', id } }];

    const own = task();
    await populateTaskRelatedNames(own, TENANT_A);
    assert.equal(own[0].relatedTo.name, 'Broken printer');

    const foreign = task();
    await populateTaskRelatedNames(foreign, TENANT_B);
    assert.equal(foreign[0].relatedTo.name, undefined);
  });

  it('names a display field that exists on each model', () => {
    for (const entry of TASK_RELATED_MODULES.filter((e) => e.model)) {
      const { schema } = require(`../../models/${entry.model}`);
      for (const field of entry.displayFields) assert.ok(schema.path(field), `${entry.model}.${field}`);
    }
  });
});
