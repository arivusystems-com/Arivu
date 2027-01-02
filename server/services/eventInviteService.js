/**
 * Invite emails for Contacts, Leads and external participants.
 * Connected host calendars already invite them (see resolveAttendeeEmails);
 * this emails an .ics to those no calendar reached.
 */
const {
  escapeHtml,
  formatWhen,
  buildEmailShell,
  loadEmailContext,
  sendMailSafe,
  buildIcsAttachment
} = require('../utils/appointmentEmailUtils');
const { createRsvpToken, buildRsvpUrl } = require('../utils/eventRsvpToken');

const RESEND_FIELDS = ['eventName', 'startDateTime', 'endDateTime', 'location', 'meetingLink', 'meetingMode'];

const comparable = (v) => (v instanceof Date ? v.toISOString() : String(v ?? '').trim());
const oneLine = (v) => String(v || '').replace(/[\r\n]+/g, ' ').trim();

function needsResend(previous, event) {
  return !!previous && RESEND_FIELDS.some((k) => comparable(previous[k]) !== comparable(event[k]));
}

/** Everyone when guest-visible details changed, otherwise only the not-yet-invited. */
function pickRecipients(event, previous) {
  const all = (event.participants || []).filter((p) => p.email);
  return needsResend(previous, event) ? all : all.filter((p) => !p.invitedAt);
}

function isInvitable(event, now = new Date()) {
  return event?.eventType === 'Meeting'
    && !event.deletedAt
    && (!event.statusCategory || event.statusCategory === 'OPEN')
    && new Date(event.endDateTime) > now;
}

function calendarDelivered(event, calendarResult) {
  if (!calendarResult?.sentInvites) return false;
  const sync = event.calendarSync;
  // Series occurrences are stored inside the anchor's external event.
  return !!(sync?.googleEventId || sync?.microsoftEventId || event.recurrenceSeriesId);
}

async function markInvited(event, emails, at) {
  const Event = require('../models/Event');
  await Event.updateOne(
    { _id: event._id, organizationId: event.organizationId },
    { $set: { 'participants.$[p].invitedAt': at } },
    { arrayFilters: [{ 'p.email': { $in: emails } }] }
  );
}

async function emailInvite(event, participant, context) {
  const timezone = event.recurrenceRule?.timezone || 'UTC';
  const { dateLine, timeLine } = formatWhen(event.startDateTime, event.endDateTime, timezone);
  const name = oneLine(event.eventName) || 'Meeting';
  const link = oneLine(event.meetingLink);
  const location = oneLine(event.location);
  const lines = [
    `${context.hostName} invited you to ${name}.`,
    `${dateLine}, ${timeLine}`,
    link ? `Join: ${link}` : '',
    location && !link ? `Location: ${location}` : '',
    event.recurrence && event.recurrence !== 'One Time' ? `Repeats: ${event.recurrence}` : ''
  ].filter(Boolean);
  const rsvpUrl = buildRsvpUrl(createRsvpToken({
    organizationId: event.organizationId,
    eventId: event._id,
    email: participant.email,
    expiresAt: event.endDateTime
  }));

  return sendMailSafe({
    organizationId: event.organizationId,
    to: participant.email,
    subject: `Invitation: ${name} (${dateLine})`,
    text: [...lines, `Accept or decline: ${rsvpUrl}`].join('\n'),
    html: buildEmailShell({
      title: name,
      bodyHtml: lines.map((l) => `<p style="margin:0 0 8px;color:#3f3f46;">${escapeHtml(l)}</p>`).join('')
        + `<p style="margin:16px 0 0;"><a href="${escapeHtml(rsvpUrl)}" style="color:#4f46e5;font-weight:600;">Accept or decline</a></p>`
    }),
    replyTo: context.hostEmail || undefined,
    attachments: [buildIcsAttachment({
      event: { eventId: event.eventId, _id: event._id, eventName: name, startDateTime: event.startDateTime, endDateTime: event.endDateTime },
      hostName: context.hostName,
      organizerEmail: context.hostEmail,
      guestEmail: participant.email,
      meetingLink: link || location,
      sequence: Math.floor(new Date(event.modifiedTime || Date.now()).getTime() / 1000),
      requestReply: false,
      filename: 'invite.ics'
    })]
  });
}

const defaultDeps = { loadEmailContext, emailInvite, markInvited };

/** Best-effort; never throws. Each email goes to one recipient only. */
async function sendParticipantInvites({ event, previous = null, sendInvites, calendarResult }, deps = defaultDeps) {
  const summary = { emailed: 0, failed: 0 };
  try {
    if (!sendInvites || !isInvitable(event)) return summary;
    const viaCalendar = calendarDelivered(event, calendarResult);
    const recipients = viaCalendar
      ? (event.participants || []).filter((p) => p.email && !p.invitedAt)
      : pickRecipients(event, previous);
    if (!recipients.length) return summary;

    let delivered = recipients;
    if (!viaCalendar) {
      const context = await deps.loadEmailContext(event.organizationId, event.assignedTo?._id || event.assignedTo);
      delivered = [];
      for (const participant of recipients) {
        const result = await deps.emailInvite(event, participant, context);
        if (result?.success) delivered.push(participant);
      }
      summary.emailed = delivered.length;
      summary.failed = recipients.length - delivered.length;
    }

    if (delivered.length) {
      const at = new Date();
      await deps.markInvited(event, delivered.map((p) => p.email), at);
      delivered.forEach((p) => { p.invitedAt = at; });
    }
  } catch (err) {
    console.warn('[eventInvites] failed:', err.message);
  }
  return summary;
}

module.exports = { sendParticipantInvites, pickRecipients, isInvitable };
