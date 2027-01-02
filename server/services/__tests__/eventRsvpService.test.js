const { test } = require('node:test');
const assert = require('node:assert');
process.env.JWT_SECRET = 'test-secret';
const { createRsvpToken, verifyRsvpToken } = require('../../utils/eventRsvpToken');
const { applyCalendarResponses, isRescheduled } = require('../eventRsvpService');

const claims = { organizationId: 'o1', eventId: 'e1', email: 'A@x.com' };

test('token round-trips; tampered and expired tokens are rejected', () => {
  const token = createRsvpToken({ ...claims, expiresAt: Date.now() + 1000 });
  assert.deepStrictEqual(verifyRsvpToken(token), { organizationId: 'o1', eventId: 'e1', email: 'a@x.com' });
  assert.strictEqual(verifyRsvpToken(`x${token}`), null);
  assert.strictEqual(verifyRsvpToken(createRsvpToken({ ...claims, expiresAt: Date.now() - 1 })), null);
  assert.strictEqual(verifyRsvpToken('junk'), null);
});

test('calendar answers update matching participants only', () => {
  const event = {
    assignedTo: 'u1',
    auditHistory: [],
    participants: [{ email: 'a@x.com', rsvp: 'pending' }, { email: 'b@x.com', rsvp: 'accepted' }]
  };
  const changed = applyCalendarResponses(event, [
    { email: 'A@x.com', responseStatus: 'declined' },
    { email: 'b@x.com', responseStatus: 'needsAction' },
    { email: 'other@x.com', responseStatus: 'accepted' }
  ]);
  assert.strictEqual(changed, 1);
  assert.deepStrictEqual(event.participants.map((p) => p.rsvp), ['declined', 'accepted']);
  assert.strictEqual(event.auditHistory[0].action, 'attendee_status_changed');
});

test('only a time change counts as a reschedule', () => {
  const a = { startDateTime: new Date(1000), endDateTime: new Date(2000), location: 'x' };
  assert.strictEqual(isRescheduled(a, { ...a, location: 'y' }), false);
  assert.strictEqual(isRescheduled(a, { ...a, startDateTime: new Date(1500) }), true);
});
