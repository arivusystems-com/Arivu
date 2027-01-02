/**
 * Accept / decline tracking for Contacts, Leads and external participants.
 */
const RESPONSES = ['accepted', 'declined', 'tentative'];
const GOOGLE_STATUS = { accepted: 'accepted', declined: 'declined', tentative: 'tentative' };

const asEmail = (v) => String(v || '').trim().toLowerCase();
const time = (v) => new Date(v || 0).getTime();

const isRescheduled = (previous, next) =>
  time(previous.startDateTime) !== time(next.startDateTime) || time(previous.endDateTime) !== time(next.endDateTime);

// actorUserId is required by the schema; metadata records who actually responded.
const auditEntry = (event, participant, to, via) => ({
  timestamp: new Date(),
  actorUserId: participant.invitedBy || event.assignedTo,
  action: 'attendee_status_changed',
  from: participant.rsvp || 'pending',
  to,
  metadata: { respondedBy: participant.email, via }
});

/** Mutates event; the caller saves. Unanswered calendar guests never overwrite a response. */
function applyCalendarResponses(event, guests = []) {
  const byEmail = new Map(guests.map((g) => [asEmail(g.email), GOOGLE_STATUS[g.responseStatus]]));
  let changed = 0;
  for (const participant of event.participants || []) {
    const rsvp = byEmail.get(asEmail(participant.email));
    if (!participant.email || !rsvp || rsvp === participant.rsvp) continue;
    event.auditHistory.push(auditEntry(event, participant, rsvp, 'google_calendar'));
    participant.rsvp = rsvp;
    participant.respondedAt = new Date();
    changed += 1;
  }
  return changed;
}

function resetResponses(event) {
  for (const participant of event.participants || []) {
    participant.rsvp = 'pending';
    participant.respondedAt = null;
  }
}

/** A new time needs a new answer. Persists and updates the given document. */
async function resetResponsesOnReschedule(event, previous) {
  if (!event?.participants?.length || !isRescheduled(previous, event)) return;
  const Event = require('../models/Event');
  await Event.updateOne(
    { _id: event._id, organizationId: event.organizationId },
    { $set: { 'participants.$[].rsvp': 'pending', 'participants.$[].respondedAt': null } }
  );
  resetResponses(event);
}

async function findInvitation({ organizationId, eventId, email }) {
  const Event = require('../models/Event');
  const event = await Event.findOne({ _id: eventId, organizationId, deletedAt: null });
  const participant = event?.participants?.find((p) => asEmail(p.email) === email);
  if (!participant) return null;
  const open = (!event.statusCategory || event.statusCategory === 'OPEN') && time(event.endDateTime) > Date.now();
  return { event, participant, open };
}

async function recordResponse(invitation, rsvp) {
  const Event = require('../models/Event');
  const { event, participant } = invitation;
  if (!RESPONSES.includes(rsvp) || participant.rsvp === rsvp) return;
  await Event.updateOne(
    { _id: event._id, organizationId: event.organizationId },
    {
      $set: { 'participants.$[p].rsvp': rsvp, 'participants.$[p].respondedAt': new Date() },
      $push: { auditHistory: auditEntry(event, participant, rsvp, 'email_link') }
    },
    { arrayFilters: [{ 'p.email': participant.email }] }
  );
  participant.rsvp = rsvp;
}

module.exports = {
  RESPONSES,
  isRescheduled,
  applyCalendarResponses,
  resetResponses,
  resetResponsesOnReschedule,
  findInvitation,
  recordResponse
};
