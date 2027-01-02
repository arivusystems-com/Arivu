const { test } = require('node:test');
const assert = require('node:assert');
const { sendParticipantInvites } = require('../eventInviteService');
const { buildIcsAttachment } = require('../../utils/appointmentEmailUtils');

const event = (extra = {}) => ({
  eventType: 'Meeting',
  statusCategory: 'OPEN',
  eventName: 'Demo',
  startDateTime: new Date(Date.now() + 3600e3),
  endDateTime: new Date(Date.now() + 7200e3),
  participants: [{ email: 'a@x.com', invitedAt: null }, { email: 'b@x.com', invitedAt: new Date() }, { email: '' }],
  ...extra
});
const stubs = (result = { success: true }) => {
  const sent = [];
  return {
    sent,
    deps: {
      loadEmailContext: async () => ({ hostName: 'H' }),
      emailInvite: async (_e, p) => { sent.push(p.email); return result; },
      markInvited: async () => {}
    }
  };
};

test('emails only the not-yet-invited, then everyone when details change', async () => {
  const first = stubs();
  await sendParticipantInvites({ event: event(), sendInvites: true }, first.deps);
  assert.deepStrictEqual(first.sent, ['a@x.com']);
  const second = stubs();
  const next = event();
  await sendParticipantInvites({ event: next, previous: { ...next, location: 'Old' }, sendInvites: true }, second.deps);
  assert.deepStrictEqual(second.sent, ['a@x.com', 'b@x.com']);
});

test('sends nothing when declined, cancelled, past, or already sent by calendar', async () => {
  const s = stubs();
  await sendParticipantInvites({ event: event(), sendInvites: false }, s.deps);
  await sendParticipantInvites({ event: event({ statusCategory: 'CANCELLED' }), sendInvites: true }, s.deps);
  await sendParticipantInvites({ event: event({ endDateTime: new Date(0) }), sendInvites: true }, s.deps);
  await sendParticipantInvites({
    event: event({ calendarSync: { googleEventId: 'g' } }), sendInvites: true, calendarResult: { sentInvites: true }
  }, s.deps);
  assert.deepStrictEqual(s.sent, []);
});

test('a failed send stays uninvited', async () => {
  const s = stubs({ success: false });
  const e = event();
  const summary = await sendParticipantInvites({ event: e, sendInvites: true }, s.deps);
  assert.deepStrictEqual([summary.emailed, summary.failed, e.participants[0].invitedAt], [0, 1, null]);
});

test('ics carries sequence and organizer, appointment defaults unchanged', () => {
  const base = { event: event({ eventId: 'e1' }), hostName: 'H', guestEmail: 'a@x.com' };
  const custom = buildIcsAttachment({ ...base, organizerEmail: 'h@x.com', sequence: 5, filename: 'invite.ics' });
  assert.match(custom.content.toString(), /SEQUENCE:5\r\n/);
  assert.match(custom.content.toString(), /MAILTO:h@x\.com/);
  const plain = buildIcsAttachment(base);
  assert.strictEqual(plain.filename, 'appointment.ics');
  assert.doesNotMatch(plain.content.toString(), /SEQUENCE/);
});
