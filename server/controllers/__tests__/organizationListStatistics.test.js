const test = require('node:test');
const assert = require('node:assert/strict');
const User = require('../../models/User');
const Organization = require('../../models/Organization');
const { buildOrganizationListMongoQuery } = require('../../utils/organizationsListQuery');
const { computeOrganizationsListStatistics } = require('../organizationV2Controller');

test('organizations list: Active card counts exactly what the Active filter lists', async (t) => {
  const lean = (value) => ({ select: () => ({ lean: async () => value }) });
  const userId = '507f1f77bcf86cd799439011';
  t.mock.method(User, 'find', () => lean([{ _id: userId }]));
  t.mock.method(Organization, 'findById', () => lean({ name: 'Acme' }));
  const counted = [];
  t.mock.method(Organization, 'countDocuments', async (query) => {
    counted.push(query);
    return counted.length;
  });
  const build = (params) =>
    buildOrganizationListMongoQuery({ tenantOrganizationId: 't1', params, appKey: 'PLATFORM' });

  const stats = await computeOrganizationsListStatistics(await build({}), userId);

  assert.deepEqual(Object.keys(stats), ['assignedToMe', 'unassigned', 'activeOrganizations']);
  assert.deepEqual(counted[2], await build({ derivedStatus: 'Active' }));
});
