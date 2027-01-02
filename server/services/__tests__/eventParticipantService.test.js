const { test } = require('node:test');
const assert = require('node:assert');
const { resolveParticipants, participantAuditEntries } = require('../eventParticipantService');

const ID = 'a'.repeat(24);
const person = { _id: ID, first_name: 'Ana', email: 'Ana@x.com', participations: { SALES: { role: 'Lead' } } };
const run = (incoming, opts = {}) =>
  resolveParticipants({ incoming, loadPeople: async () => [person], actorId: 'u1', ...opts });

test('takes type and email from the record, not the client', async () => {
  const [p] = await run([{ type: 'contact', personId: ID, email: 'spoof@x.com', rsvp: 'accepted' }]);
  assert.deepStrictEqual([p.type, p.email, p.rsvp], ['lead', 'ana@x.com', 'pending']);
});

test('deduplicates by email across types and internal users', async () => {
  const out = await run([{ type: 'lead', personId: ID }, { type: 'external', email: 'ana@x.com' }]);
  assert.strictEqual(out.length, 1);
  const none = await run([{ type: 'external', email: 'me@x.com' }], { attendeeEmails: ['ME@x.com'] });
  assert.strictEqual(none.length, 0);
});

test('rejects bad input and records that are not accessible', async () => {
  await assert.rejects(run([{ type: 'external', email: 'nope' }]), /Invalid participant email/);
  await assert.rejects(run([{ type: 'user', personId: ID }]), /type must be/);
  await assert.rejects(run([{ type: 'lead', personId: ID }], { loadPeople: async () => [] }), /not accessible/);
});

test('keeps stored entries without reloading and audits changes', async () => {
  const existing = [{ type: 'lead', personId: ID, email: 'ana@x.com', rsvp: 'accepted' }];
  const out = await run([{ type: 'lead', personId: ID }], { existing, loadPeople: async () => assert.fail() });
  assert.strictEqual(out[0].rsvp, 'accepted');
  assert.deepStrictEqual(participantAuditEntries(existing, [], 'u1').map((e) => e.action), ['attendee_removed']);
});
