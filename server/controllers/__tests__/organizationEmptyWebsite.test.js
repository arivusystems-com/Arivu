'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const User = require('../../models/User');
const Organization = require('../../models/Organization');
const RecordActivity = require('../../models/RecordActivity');
const { update } = require('../organizationV2Controller');
const { create } = require('../organizationCreateController');

let mongo;
let user;

function call(handler, req) {
  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(body) { resolve({ status: this.statusCode, body }); }
    };
    Promise.resolve(
      handler({ params: {}, query: {}, headers: {}, get() {}, user, appKey: 'SALES', ...req }, res)
    ).catch(reject);
  });
}

async function seedOrganization(fields = {}) {
  const _id = new mongoose.Types.ObjectId();
  await Organization.collection.insertOne({
    _id, name: `Org ${_id}`, isTenant: false, createdBy: user._id, assignedTo: user._id, types: [], ...fields
  });
  return _id;
}

const save = (id, body) => call(update, { params: { id: String(id) }, body });
const storedWebsite = async (id) => (await Organization.collection.findOne({ _id: id })).website;

test.before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri('organization-empty-website'));
  const organizationId = new mongoose.Types.ObjectId();
  const userId = new mongoose.Types.ObjectId();
  await Organization.collection.insertOne({ _id: organizationId, name: 'Tenant', isTenant: true, enabledApps: ['SALES', 'PORTAL'].map((appKey) => ({ appKey, status: 'ACTIVE' })) });
  await User.collection.insertOne({
    _id: userId, organizationId, email: 'owner@example.test', firstName: 'Test', isOwner: true, role: 'owner'
  });
  user = await User.findById(userId);
});

test.after(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

test('saving an unchanged organization with an empty website succeeds and logs nothing', async () => {
  const id = await seedOrganization();
  const res = await save(id, { website: null, phone: null, industry: null });
  assert.equal(res.status, 200, res.body.message);
  assert.equal(await RecordActivity.countDocuments({ recordId: id }), 0);
});

test('an existing website can be cleared', async () => {
  const id = await seedOrganization({ website: 'example.com' });
  const res = await save(id, { website: null });
  assert.equal(res.status, 200, res.body.message);
  assert.equal(await storedWebsite(id), '');
  assert.equal(await RecordActivity.countDocuments({ recordId: id, action: 'updated this record' }), 1);
});

test('an entered website is still validated', async () => {
  const id = await seedOrganization({ website: 'example.com' });
  for (const website of ['not a url', 5]) {
    const res = await save(id, { website });
    assert.equal(res.status, 400);
    assert.ok(res.body.errors.website);
  }
  assert.equal(await storedWebsite(id), 'example.com');
});

test('an organization can be created with a null website', async () => {
  const res = await call(create, { body: { name: 'Created without website', website: null } });
  assert.ok(res.status < 300, res.body.message);
});

test('saving unchanged types logs nothing, and changing them is still saved and logged', async () => {
  const id = await seedOrganization({ types: ['Customer'] });
  const updates = () => RecordActivity.countDocuments({ recordId: id, action: 'updated this record' });
  const stored = () => Organization.collection.findOne({ _id: id });

  // The first save fills in the missing participation data
  assert.equal((await save(id, { types: ['Customer'] })).status, 200);
  const { participations } = await stored();
  assert.ok(Object.keys(participations).length > 0);
  const logged = await updates();

  assert.equal((await save(id, { types: ['Customer'] })).status, 200);
  assert.equal(await updates(), logged);

  const res = await save(id, { types: ['Customer', 'Partner'] });
  assert.equal(res.status, 200, res.body.message);
  assert.equal(await updates(), logged + 1);
  assert.notDeepEqual((await stored()).participations, participations);
});

test('creating stores custom fields and does not copy the vendor catalog into them', async () => {
  const { create: createV2 } = require('../organizationV2Controller');
  for (const [index, handler] of [create, createV2].entries()) {
    const res = await call(handler, { body: { name: `Custom ${index}`, testing: 'hello', vendorCatalog: [] } });
    assert.ok(res.status < 300, res.body.message);
    const stored = await Organization.collection.findOne({ name: `Custom ${index}` });
    assert.deepEqual(stored.customFields, { testing: 'hello' });
  }
});
