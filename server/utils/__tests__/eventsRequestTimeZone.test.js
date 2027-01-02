const test = require('node:test');
const assert = require('node:assert/strict');
const { organizationIsolation } = require('../../middleware/organizationMiddleware');
const { protect } = require('../../middleware/authMiddleware');
const { getPresetRange, getTimeZone } = require('../timeZone');
const { getTenantOrganizationId } = require('../tenantContext');

async function seenByHandler(user, organization) {
  let seen;
  const res = { status: (code) => ({ json: () => assert.fail(`unexpected ${code}`) }) };
  await organizationIsolation(
    { user, organization: { _id: user.organizationId, isActive: true, ...organization } },
    res,
    () => {
      const { start, end } = getPresetRange('today');
      seen = { zone: getTimeZone(), organizationId: getTenantOrganizationId(), start, end };
    }
  );
  return seen;
}

test('today follows the user time zone, not the UTC server day', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-20T20:18:00.000Z') });
  const seen = await seenByHandler({ timeZone: 'Asia/Kolkata', organizationId: 'org' }, { settings: {} });
  assert.equal(seen.zone, 'Asia/Kolkata');
  assert.equal(seen.organizationId, 'org');
  assert.equal(seen.start.toISOString(), '2026-12-20T18:30:00.000Z');
  assert.equal(seen.end.toISOString(), '2026-12-21T18:29:59.999Z');
});

test('falls back to the organization time zone', async () => {
  const seen = await seenByHandler({ organizationId: 'org' }, { settings: { timeZone: 'Asia/Kolkata' } });
  assert.equal(seen.zone, 'Asia/Kolkata');
});

test('events routes authenticate, then isolate the tenant, before any handler', () => {
  const router = require('../../routes/eventRoutes');
  const at = (handle) => router.stack.findIndex((layer) => layer.handle === handle);
  const firstRoute = router.stack.findIndex((layer) => layer.route);
  assert.ok(at(protect) >= 0);
  assert.ok(at(protect) < at(organizationIsolation));
  assert.ok(at(organizationIsolation) < firstRoute);
});
