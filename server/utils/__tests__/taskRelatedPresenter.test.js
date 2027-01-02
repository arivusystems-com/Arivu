const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const Case = require('../../models/Case');
const Task = require('../../models/Task');
const {
  toTaskResponse,
  snapshotRelatedTo,
  formatRelatedToLabel,
  presentRelatedToLogs
} = require('../../services/taskRelatedPresenter');

const ORG = new mongoose.Types.ObjectId();
const CASE = new mongoose.Types.ObjectId();

describe('task Related To presentation', () => {
  let server;

  before(async () => {
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    await Case.collection.insertOne({ _id: CASE, organizationId: ORG, title: 'Broken printer' });
  });

  after(async () => {
    await mongoose.disconnect();
    await server.stop();
  });

  it('keeps the old value after the task is reassigned', () => {
    const task = new Task({ relatedTo: { type: 'none', id: null } });
    const previous = snapshotRelatedTo(task.relatedTo);
    task.relatedTo = { type: 'case', id: CASE };
    assert.equal(previous.type, 'none');
  });

  it('returns the name with the task and labels it without an ID', async () => {
    const data = await toTaskResponse(new Task({ relatedTo: { type: 'case', id: CASE } }), ORG);
    assert.equal(data.relatedTo.name, 'Broken printer');
    assert.equal(await formatRelatedToLabel({ type: 'case', id: CASE }, ORG), 'Case: Broken printer');
    assert.equal(await formatRelatedToLabel({ type: 'case', id: new mongoose.Types.ObjectId() }, ORG), 'Case');
    assert.equal(await formatRelatedToLabel({ type: 'none', id: null }, ORG), 'None');
  });

  it('makes older stored entries readable', async () => {
    const [raw, legacy] = await presentRelatedToLogs([
      { details: { field: 'relatedTo', from: '{"type":"none","id":null}', to: `{"type":"case","id":"${CASE}"}` } },
      { details: { field: 'relatedTo', from: 'None', to: `case (${CASE})` } }
    ], ORG);
    assert.deepEqual([raw.details.from, raw.details.to], ['None', 'Case: Broken printer']);
    assert.deepEqual([legacy.details.from, legacy.details.to], ['None', 'Case: Broken printer']);
  });
});
