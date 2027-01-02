'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const Item = require('../../models/Item');
const Quote = require('../../models/Quote');
require('../../models/User');
require('../../models/Organization');
const { getQuotes } = require('../quoteController');
const items = require('../itemController');

let mongo;
const organizationId = new mongoose.Types.ObjectId();
const me = new mongoose.Types.ObjectId();
const other = new mongoose.Types.ObjectId();

function call(handler, extra = {}) {
  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(body) { resolve({ status: this.statusCode, body }); }
    };
    Promise.resolve(
      handler({ user: { _id: me, organizationId }, query: {}, params: {}, ...extra }, res)
    ).catch(reject);
  });
}

const limited = { filterByUser: me, sharingOwnerField: 'assignedTo' };

test.before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri('quote-item-own-records'));
  for (const [index, assignedTo] of [me, other].entries()) {
    await Quote.collection.insertOne({
      organizationId, assignedTo, deletedAt: null, quoteNumber: `Q-${index}`, status: 'Draft'
    });
    await Item.collection.insertOne({
      organizationId, assignedTo, deletedAt: null, item_name: `Item ${index}`, item_id: `I-${index}`,
      item_type: 'Product', status: 'Active', stock_quantity: 0, reorder_level: 1
    });
  }
});

test.after(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

test('quote list and totals only include own records for a limited user', async () => {
  const res = await call(getQuotes, limited);
  assert.equal(res.status, 200, res.body.message);
  assert.deepEqual(res.body.data.map((quote) => quote.quoteNumber), ['Q-0']);
  assert.equal(res.body.pagination.totalRecords, 1);
  assert.equal((await call(getQuotes)).body.pagination.totalRecords, 2);
});

test('item endpoints only include own records for a limited user', async () => {
  const list = await call(items.getItems, limited);
  assert.equal(list.status, 200, list.body.message);
  assert.deepEqual(list.body.data.map((item) => item.item_name), ['Item 0']);
  for (const handler of [items.getLowStockItems, items.getItemsByType]) {
    const res = await call(handler, { ...limited, params: { type: 'Product' } });
    assert.deepEqual(res.body.data.map((item) => item.item_name), ['Item 0']);
  }
  assert.equal((await call(items.getItemStatistics, limited)).body.data.totalItems, 1);
  assert.equal((await call(items.getItemStatistics)).body.data.totalItems, 2);
});
