'use strict';

/**
 * User calendar sync for CRM Events.
 * Meetings: create Meet/Teams conference rooms, invite participants, persist join link.
 */

const { randomUUID } = require('crypto');
const { DateTime } = require('luxon');
const UserCalendarConnection = require('../models/UserCalendarConnection');
const {
  getConnection,
  getGoogleCalendarClient,
  googleCalendarErrorMessage,
  getMicrosoftAccessToken,
  getZoomAccessToken,
  graphRequest
} = require('./userCalendarOAuthService');
const {
  isRecurringFrequency,
  isOccurrence,
  originalOccurrenceStart
} = require('./eventRecurrenceService');

const RRULE_DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const GRAPH_DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const GRAPH_WEEK_INDEX = { 1: 'first', 2: 'second', 3: 'third', 4: 'fourth', [-1]: 'last' };

function shouldSyncEvent(event) {
  if (!event) return false;
  if (event.deletedAt) return false;
  // Appointments already sync via booking-page calendar connections.
  if (event.appointment?.isAppointment) return false;
  if (!event.assignedTo || !event.organizationId) return false;
  if (!event.startDateTime || !event.endDateTime) return false;
  return true;
}

function timezoneForEvent(event) {
  return event.appointment?.customerTimezone || event.recurrenceRule?.timezone || 'UTC';
}

/** Wall-clock time in `tz` (Graph interprets dateTime in the given timeZone). */
function localDateTime(value, tz) {
  return DateTime.fromJSDate(new Date(value), { zone: tz }).toFormat("yyyy-MM-dd'T'HH:mm:ss");
}

/** Recurrence rule when `event` is the master of a series; otherwise null. */
function seriesRuleFor(event) {
  if (!isRecurringFrequency(event?.recurrence) || !event.recurrenceRule || isOccurrence(event)) return null;
  return event.recurrenceRule.toObject ? event.recurrenceRule.toObject() : event.recurrenceRule;
}

function buildGoogleRecurrence(event) {
  const rule = seriesRuleFor(event);
  if (!rule) return null;
  const tz = timezoneForEvent(event);
  const parts = [`FREQ=${String(event.recurrence).toUpperCase()}`, `INTERVAL=${rule.interval || 1}`];
  const monthDay = (day) =>
    day > 28
      ? [`BYMONTHDAY=${Array.from({ length: day - 27 }, (_, i) => 28 + i).join(',')}`, 'BYSETPOS=-1']
      : [`BYMONTHDAY=${day}`];

  if (event.recurrence === 'Weekly') {
    parts.push(`BYDAY=${rule.daysOfWeek.map((d) => RRULE_DAYS[d]).join(',')}`, 'WKST=MO');
  } else if (event.recurrence === 'Monthly') {
    parts.push(
      ...(rule.monthlyMode === 'day' ? [`BYDAY=${rule.weekOfMonth}${RRULE_DAYS[rule.weekday]}`] : monthDay(rule.dayOfMonth))
    );
  } else if (event.recurrence === 'Yearly') {
    parts.push(`BYMONTH=${rule.month}`, ...monthDay(rule.dayOfMonth));
  }

  if (rule.endType === 'on' && rule.endDate) {
    const until = DateTime.fromISO(rule.endDate, { zone: tz }).endOf('day').toUTC();
    parts.push(`UNTIL=${until.toFormat("yyyyMMdd'T'HHmmss'Z'")}`);
  } else if (rule.endType === 'after' && rule.occurrences) {
    parts.push(`COUNT=${rule.occurrences}`);
  }
  return [`RRULE:${parts.join(';')}`];
}

function buildMicrosoftRecurrence(event) {
  const rule = seriesRuleFor(event);
  if (!rule) return null;
  const tz = timezoneForEvent(event);
  const pattern = { interval: rule.interval || 1, firstDayOfWeek: 'monday' };

  if (event.recurrence === 'Daily') {
    pattern.type = 'daily';
  } else if (event.recurrence === 'Weekly') {
    pattern.type = 'weekly';
    pattern.daysOfWeek = rule.daysOfWeek.map((d) => GRAPH_DAYS[d]);
  } else if (event.recurrence === 'Monthly' && rule.monthlyMode === 'day') {
    pattern.type = 'relativeMonthly';
    pattern.daysOfWeek = [GRAPH_DAYS[rule.weekday]];
    pattern.index = GRAPH_WEEK_INDEX[rule.weekOfMonth];
  } else if (event.recurrence === 'Monthly') {
    pattern.type = 'absoluteMonthly';
    pattern.dayOfMonth = rule.dayOfMonth;
  } else {
    pattern.type = 'absoluteYearly';
    pattern.month = rule.month;
    pattern.dayOfMonth = rule.dayOfMonth;
  }

  const range = {
    startDate: DateTime.fromJSDate(new Date(event.startDateTime), { zone: tz }).toISODate(),
    recurrenceTimeZone: tz
  };
  if (rule.endType === 'on' && rule.endDate) {
    range.type = 'endDate';
    range.endDate = rule.endDate;
  } else if (rule.endType === 'after' && rule.occurrences) {
    range.type = 'numbered';
    range.numberOfOccurrences = rule.occurrences;
  } else {
    range.type = 'noEnd';
  }
  return { pattern, range };
}

async function findConnection(organizationId, userId, provider) {
  const conn =
    (await getConnection(organizationId, userId, provider)) ||
    (await UserCalendarConnection.findOne({ organizationId, userId, provider }));
  return conn?.encryptedRefreshToken ? conn : null;
}

async function findGoogleInstanceId(connection, masterId, originalStart) {
  const client = await getGoogleCalendarClient(connection);
  if (client.error) return null;
  try {
    const res = await client.calendar.events.instances({
      calendarId: 'primary',
      eventId: masterId,
      originalStart: new Date(originalStart).toISOString(),
      showDeleted: false
    });
    return res.data.items?.[0]?.id || null;
  } catch (err) {
    console.warn('[userCalendarSync] Google instance lookup failed:', err.message);
    return null;
  }
}

async function findMicrosoftInstanceId(connection, masterId, originalStart) {
  const tokenResult = await getMicrosoftAccessToken(connection);
  if (tokenResult.error) return null;
  const target = new Date(originalStart).getTime();
  const windowMs = 7 * 24 * 60 * 60 * 1000;
  const query = new URLSearchParams({
    startDateTime: new Date(target - windowMs).toISOString(),
    endDateTime: new Date(target + windowMs).toISOString(),
    $select: 'id,originalStart',
    $top: '100'
  });
  try {
    const data = await graphRequest(
      tokenResult.accessToken,
      `/me/events/${encodeURIComponent(masterId)}/instances?${query.toString()}`
    );
    const match = (data.value || []).find(
      (i) => i.originalStart && Math.abs(new Date(i.originalStart).getTime() - target) < 60 * 1000
    );
    return match?.id || null;
  } catch (err) {
    console.warn('[userCalendarSync] Microsoft instance lookup failed:', err.message);
    return null;
  }
}

/**
 * Patch (`event` given) or cancel (`event` null) one instance of the external series owned by `anchor`.
 * @param {{ organizationId: unknown, assignedTo: unknown, calendarSync?: { googleEventId?: string, microsoftEventId?: string } }} anchor
 */
async function syncSeriesInstance(anchor, originalStart, event, options = {}) {
  const sync = anchor?.calendarSync;
  if (!originalStart || (!sync?.googleEventId && !sync?.microsoftEventId)) return { skipped: true };
  const patchOpts = { ...options, instance: true };

  if (sync.googleEventId) {
    const conn = await findConnection(anchor.organizationId, anchor.assignedTo, 'google');
    const instanceId = conn && (await findGoogleInstanceId(conn, sync.googleEventId, originalStart));
    if (instanceId) {
      if (event) await patchGoogleEvent(conn, event, instanceId, patchOpts);
      else await deleteGoogleEvent(conn, instanceId);
    }
  }
  if (sync.microsoftEventId) {
    const conn = await findConnection(anchor.organizationId, anchor.assignedTo, 'microsoft');
    const instanceId = conn && (await findMicrosoftInstanceId(conn, sync.microsoftEventId, originalStart));
    if (instanceId) {
      if (event) await patchMicrosoftEvent(conn, event, instanceId, patchOpts);
      else await deleteMicrosoftEvent(conn, instanceId);
    }
  }
  return { ok: true };
}

/** Route a generated occurrence to its instance in the anchor's external series. */
async function syncOccurrence(occurrence, event, options = {}) {
  if (!(occurrence.recurrenceIndex > 0)) return { skipped: true };
  const Event = require('../models/Event');
  const anchor = await Event.findOne({
    _id: occurrence.recurrenceSeriesId,
    organizationId: occurrence.organizationId
  })
    .select('organizationId assignedTo calendarSync startDateTime recurrence recurrenceRule recurrenceSeriesId recurrenceIndex')
    .lean();
  if (!anchor) return { skipped: true };
  const originalStart = originalOccurrenceStart(anchor, occurrence.recurrenceIndex);
  return syncSeriesInstance(anchor, originalStart, event, options);
}

function isMeetingEvent(event) {
  const t = String(event?.eventType || '').trim();
  return t === 'Meeting' || t === 'MEETING' || t.toLowerCase() === 'meeting';
}

function isOnlineMeetingMode(event) {
  const mode = String(event?.meetingMode || '').trim();
  return mode === 'Virtual' || mode === 'Hybrid';
}

function buildEventDescription(event) {
  const parts = [];
  if (event.agendaNotes) parts.push(String(event.agendaNotes));
  if (event.meetingLink && event.meetingMode !== 'In-person') {
    parts.push(`Join: ${event.meetingLink}`);
  }
  if (typeof event.notes === 'string' && event.notes.trim()) {
    parts.push(event.notes.trim());
  }
  return parts.length ? parts.join('\n\n') : undefined;
}

function extractGoogleMeetLink(data) {
  if (!data) return null;
  if (data.hangoutLink) return data.hangoutLink;
  const entry = data.conferenceData?.entryPoints?.find((e) => e.entryPointType === 'video');
  return entry?.uri || null;
}

function extractTeamsJoinUrl(data) {
  if (!data) return null;
  return (
    data.onlineMeeting?.joinUrl ||
    data.onlineMeetingUrl ||
    null
  );
}

/**
 * Load emails for owner + attendee User ids (invitation targets).
 */
async function resolveAttendeeEmails(event) {
  const User = require('../models/User');
  const idSet = new Set();
  const pushId = (raw) => {
    if (raw == null || raw === '') return;
    if (typeof raw === 'object') {
      const id = raw._id || raw.id || raw.userId;
      if (id) idSet.add(String(id));
      return;
    }
    idSet.add(String(raw));
  };

  pushId(event.assignedTo);
  if (Array.isArray(event.attendees)) {
    event.attendees.forEach(pushId);
  }

  const users = await User.find({
    _id: { $in: [...idSet] },
    organizationId: event.organizationId,
    email: { $nin: [null, ''] }
  })
    .select('email firstName lastName')
    .lean();

  const seen = new Set();
  const out = [];
  for (const u of users) {
    const email = String(u.email || '').trim().toLowerCase();
    if (!email || seen.has(email)) continue;
    seen.add(email);
    const name = [u.firstName, u.lastName].filter(Boolean).join(' ').trim();
    out.push({ email, displayName: name || undefined });
  }
  // Contacts, Leads and external invitees
  for (const p of event.participants || []) {
    const email = String(p.email || '').trim().toLowerCase();
    if (!email || seen.has(email)) continue;
    seen.add(email);
    out.push({ email, displayName: p.name || undefined });
  }
  return out;
}

async function loadConnectedProviders(organizationId, userId) {
  const rows = await UserCalendarConnection.find({
    organizationId,
    userId,
    encryptedRefreshToken: { $nin: [null, ''] }
  });
  return rows.filter((r) => (typeof r.isConnected === 'function' ? r.isConnected() : !!r.encryptedRefreshToken));
}

/**
 * Prefer the calendar that can mint the selected conference room.
 * For online Meet/Teams: only sync the matching calendar so participants get
 * one invite with the correct room (no dual Google+Outlook spam).
 * In-person / hybrid-without-generate / Zoom-pasted: sync all connected calendars.
 */
function orderConnectionsForConference(connections, conferenceProvider, online) {
  const list = [...connections];
  if (!online) return list;
  if (conferenceProvider === 'google_meet') {
    const googleOnly = list.filter((c) => c.provider === 'google');
    if (googleOnly.length) return googleOnly;
    return list;
  }
  if (conferenceProvider === 'ms_teams') {
    const msOnly = list.filter((c) => c.provider === 'microsoft');
    if (msOnly.length) return msOnly;
    return list;
  }
  return list;
}

async function createGoogleEvent(connection, event, options = {}) {
  const client = await getGoogleCalendarClient(connection);
  if (client.error) return { error: client.error };

  const tz = timezoneForEvent(event);
  const sendInvites = options.sendInvites !== false;
  const attendees =
    sendInvites && Array.isArray(options.attendees) ? options.attendees : [];
  const createConference = !!options.createConference;
  const location =
    options.locationOverride != null && options.locationOverride !== ''
      ? String(options.locationOverride)
      : (event.location || undefined);
  const description = options.description != null ? options.description : buildEventDescription(event);

  try {
    const requestBody = {
      summary: event.eventName || 'Event',
      description: description || undefined,
      location: location || undefined,
      start: { dateTime: new Date(event.startDateTime).toISOString(), timeZone: tz },
      end: { dateTime: new Date(event.endDateTime).toISOString(), timeZone: tz },
      attendees: attendees.map((a) => ({
        email: a.email,
        displayName: a.displayName || undefined
      }))
    };
    const recurrence = buildGoogleRecurrence(event);
    if (recurrence) requestBody.recurrence = recurrence;
    if (createConference) {
      requestBody.conferenceData = {
        createRequest: {
          requestId: randomUUID(),
          conferenceSolutionKey: { type: 'hangoutsMeet' }
        }
      };
    }

    const res = await client.calendar.events.insert({
      calendarId: 'primary',
      conferenceDataVersion: createConference ? 1 : 0,
      sendUpdates: sendInvites && attendees.length ? 'all' : 'none',
      requestBody
    });

    return {
      eventId: res.data.id,
      meetLink: extractGoogleMeetLink(res.data) || null
    };
  } catch (err) {
    console.warn('[userCalendarSync] Google create failed:', err.message);
    return { error: googleCalendarErrorMessage(err) };
  }
}

async function patchGoogleEvent(connection, event, externalEventId, options = {}) {
  const client = await getGoogleCalendarClient(connection);
  if (client.error) return { error: client.error };

  const tz = timezoneForEvent(event);
  const sendInvites = options.sendInvites !== false;
  const attendees = Array.isArray(options.attendees) ? options.attendees : null;
  try {
    const requestBody = {
      summary: event.eventName || 'Event',
      description: buildEventDescription(event),
      location: event.location || event.meetingLink || undefined,
      start: { dateTime: new Date(event.startDateTime).toISOString(), timeZone: tz },
      end: { dateTime: new Date(event.endDateTime).toISOString(), timeZone: tz }
    };
    if (!options.instance) requestBody.recurrence = buildGoogleRecurrence(event) || [];
    if (attendees) {
      requestBody.attendees = attendees.map((a) => ({
        email: a.email,
        displayName: a.displayName || undefined
      }));
    }
    await client.calendar.events.patch({
      calendarId: 'primary',
      eventId: externalEventId,
      sendUpdates: sendInvites ? 'all' : 'none',
      requestBody
    });
    return { ok: true };
  } catch (err) {
    if (err?.code === 404 || err?.code === 410) return { ok: true, gone: true };
    console.warn('[userCalendarSync] Google patch failed:', err.message);
    return { error: googleCalendarErrorMessage(err) };
  }
}

async function deleteGoogleEvent(connection, externalEventId) {
  const client = await getGoogleCalendarClient(connection);
  if (client.error) return { error: client.error };
  try {
    await client.calendar.events.delete({
      calendarId: 'primary',
      eventId: externalEventId,
      sendUpdates: 'all'
    });
    return { ok: true };
  } catch (err) {
    if (err?.code === 404 || err?.code === 410) return { ok: true, gone: true };
    console.warn('[userCalendarSync] Google delete failed:', err.message);
    return { error: err.message };
  }
}

async function createMicrosoftEvent(connection, event, options = {}) {
  const tokenResult = await getMicrosoftAccessToken(connection);
  if (tokenResult.error) return { error: tokenResult.error };

  const tz = timezoneForEvent(event);
  const startLocal = localDateTime(event.startDateTime, tz);
  const endLocal = localDateTime(event.endDateTime, tz);
  const sendInvites = options.sendInvites !== false;
  const attendees =
    sendInvites && Array.isArray(options.attendees) ? options.attendees : [];
  const createConference = !!options.createConference;
  const description = options.description != null ? options.description : buildEventDescription(event);
  const locationText =
    options.locationOverride != null && options.locationOverride !== ''
      ? String(options.locationOverride)
      : (event.location || undefined);

  try {
    const body = {
      subject: event.eventName || 'Event',
      body: description
        ? { contentType: 'text', content: String(description) }
        : undefined,
      location: locationText ? { displayName: String(locationText) } : undefined,
      start: { dateTime: startLocal, timeZone: tz },
      end: { dateTime: endLocal, timeZone: tz },
      attendees: attendees.map((a) => ({
        emailAddress: {
          address: a.email,
          name: a.displayName || a.email
        },
        type: 'required'
      }))
    };
    const recurrence = buildMicrosoftRecurrence(event);
    if (recurrence) body.recurrence = recurrence;
    if (createConference) {
      body.isOnlineMeeting = true;
      body.onlineMeetingProvider = 'teamsForBusiness';
    }

    const created = await graphRequest(tokenResult.accessToken, '/me/events', {
      method: 'POST',
      body: JSON.stringify(body)
    });
    return {
      eventId: created.id,
      meetLink: extractTeamsJoinUrl(created) || null
    };
  } catch (err) {
    console.warn('[userCalendarSync] Microsoft create failed:', err.message);
    return { error: err.message };
  }
}

async function patchMicrosoftEvent(connection, event, externalEventId, options = {}) {
  const tokenResult = await getMicrosoftAccessToken(connection);
  if (tokenResult.error) return { error: tokenResult.error };

  const tz = timezoneForEvent(event);
  const startLocal = localDateTime(event.startDateTime, tz);
  const endLocal = localDateTime(event.endDateTime, tz);
  const description = buildEventDescription(event);
  const sendInvites = options.sendInvites !== false;
  const attendees = Array.isArray(options.attendees) ? options.attendees : null;

  try {
    const body = {
      subject: event.eventName || 'Event',
      body: description
        ? { contentType: 'text', content: String(description) }
        : undefined,
      location: (event.location || event.meetingLink)
        ? { displayName: String(event.location || event.meetingLink) }
        : undefined,
      start: { dateTime: startLocal, timeZone: tz },
      end: { dateTime: endLocal, timeZone: tz }
    };
    if (!options.instance) body.recurrence = buildMicrosoftRecurrence(event);
    // Include attendees only when notifying; dropping list silently may strip guests if Graph replaces.
    if (sendInvites && attendees) {
      body.attendees = attendees.map((a) => ({
        emailAddress: {
          address: a.email,
          name: a.displayName || a.email
        },
        type: 'required'
      }));
    }
    await graphRequest(tokenResult.accessToken, `/me/events/${encodeURIComponent(externalEventId)}`, {
      method: 'PATCH',
      body: JSON.stringify(body)
    });
    return { ok: true };
  } catch (err) {
    if (err?.status === 404) return { ok: true, gone: true };
    console.warn('[userCalendarSync] Microsoft patch failed:', err.message);
    return { error: err.message };
  }
}

async function deleteMicrosoftEvent(connection, externalEventId) {
  const tokenResult = await getMicrosoftAccessToken(connection);
  if (tokenResult.error) return { error: tokenResult.error };
  try {
    await graphRequest(
      tokenResult.accessToken,
      `/me/events/${encodeURIComponent(externalEventId)}`,
      { method: 'DELETE' }
    );
    return { ok: true };
  } catch (err) {
    if (err?.status === 404) return { ok: true, gone: true };
    console.warn('[userCalendarSync] Microsoft delete failed:', err.message);
    return { error: err.message };
  }
}

function ensureCalendarSync(event) {
  if (!event.calendarSync) {
    event.calendarSync = {};
  }
  return event.calendarSync;
}

function applyMeetingLinkToEvent(event, meetLink, autoGenerated) {
  if (!meetLink) return false;
  event.meetingLink = meetLink;
  if (!event.appointment || typeof event.appointment !== 'object') {
    event.appointment = {};
  }
  event.appointment.meetingLink = meetLink;
  event.appointment.meetingLinkAutoGenerated = !!autoGenerated;
  event.appointment.meetingType = 'online';
  if (typeof event.markModified === 'function') {
    event.markModified('appointment');
  }
  return true;
}

/**
 * Create external calendar events for the assignee.
 * For Meetings: mints Google Meet / Teams when calendar is connected, invites participants.
 * @param {object} event
 * @param {{ sendInvites?: boolean }} [syncOptions]
 */
async function createZoomMeeting(connection, event) {
  const token = await getZoomAccessToken(connection);
  if (token.error) return { error: token.error };

  const start = event.startDateTime ? new Date(event.startDateTime) : new Date();
  const end = event.endDateTime ? new Date(event.endDateTime) : new Date(start.getTime() + 30 * 60000);
  const durationMinutes = Math.max(15, Math.round((end.getTime() - start.getTime()) / 60000) || 30);
  const tz = timezoneForEvent(event);

  const payload = {
    topic: event.eventName || 'Meeting',
    type: 2,
    start_time: DateTime.fromJSDate(start, { zone: tz }).toISO({ suppressMilliseconds: true }),
    duration: durationMinutes,
    timezone: tz,
    agenda: String(event.agendaNotes || '').slice(0, 2000)
  };

  try {
    const res = await fetch('https://api.zoom.us/v2/users/me/meetings', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token.accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { error: data.message || `Zoom API ${res.status}` };
    }
    return {
      meetingId: data.id ? String(data.id) : null,
      joinUrl: data.join_url || null
    };
  } catch (err) {
    return { error: err.message };
  }
}

async function syncEventOnCreate(event, syncOptions = {}) {
  if (!shouldSyncEvent(event)) return { skipped: true };
  // Occurrences live inside the anchor's external series.
  if (isOccurrence(event)) return { skipped: true, reason: 'series_occurrence' };

  const sendInvites = syncOptions.sendInvites !== false;

  const userId = event.assignedTo;
  const organizationId = event.organizationId;
  const connections = await loadConnectedProviders(organizationId, userId);
  if (!connections.length) {
    return {
      skipped: true,
      reason: 'no_connections',
      conference: {
        status: 'no_calendar',
        message:
          'Connect Google or Microsoft Calendar on the host user to auto-create Meet/Teams and send invites.'
      },
      sentInvites: false,
      invitedCount: 0
    };
  }

  const allAttendees = await resolveAttendeeEmails(event);
  // When silent, keep host on their calendar without attendee invite emails
  const attendees = sendInvites ? allAttendees : [];
  const online = isMeetingEvent(event) && isOnlineMeetingMode(event);
  const provider = String(event.conferenceProvider || '').trim();
  const hasManualLink = !!(event.meetingLink && String(event.meetingLink).trim());
  const ordered = orderConnectionsForConference(connections, provider, online);

  const sync = ensureCalendarSync(event);
  let changed = false;
  let conferenceLink = hasManualLink ? String(event.meetingLink).trim() : null;
  let conferenceGenerated = false;
  let conferenceStatus = hasManualLink
    ? { status: 'manual_link', provider }
    : { status: 'pending', provider };
  let primaryConferenceCreated = false;

  if (online && provider === 'zoom' && !hasManualLink) {
    const zoomConn = connections.find((c) => c.provider === 'zoom');
    if (zoomConn) {
      const zRes = await createZoomMeeting(zoomConn, event);
      if (zRes.joinUrl) {
        conferenceLink = zRes.joinUrl;
        conferenceGenerated = true;
        primaryConferenceCreated = true;
        conferenceStatus = {
          status: 'generated',
          provider: 'zoom',
          invites: attendees.length
        };
      } else {
        conferenceStatus = {
          status: 'generate_failed',
          provider: 'zoom',
          error: zRes.error || 'Zoom join link was not returned'
        };
      }
    } else {
      conferenceStatus = {
        status: 'connect_required',
        provider: 'zoom',
        message: 'Connect Zoom for the meeting host to auto-create a Zoom meeting.'
      };
    }
  }

  for (const conn of ordered) {
    if (conn.provider === 'google' && !sync.googleEventId) {
      const createMeet =
        online &&
        provider === 'google_meet' &&
        !hasManualLink &&
        !primaryConferenceCreated;
      const result = await createGoogleEvent(conn, event, {
        attendees,
        sendInvites,
        createConference: createMeet,
        locationOverride: conferenceLink || (event.location || undefined),
        description: buildEventDescription({
          eventName: event.eventName,
          agendaNotes: event.agendaNotes,
          meetingLink: conferenceLink || event.meetingLink,
          notes: event.notes,
          meetingMode: event.meetingMode
        })
      });
      if (result.eventId) {
        sync.googleEventId = result.eventId;
        changed = true;
        if (result.meetLink && !conferenceLink) {
          conferenceLink = result.meetLink;
          conferenceGenerated = true;
          primaryConferenceCreated = true;
          conferenceStatus = {
            status: 'generated',
            provider: 'google_meet',
            invites: attendees.length
          };
        } else if (createMeet && !result.meetLink && !conferenceLink) {
          conferenceStatus = {
            status: 'generate_failed',
            provider: 'google_meet',
            error: result.error || 'Google Meet link was not returned'
          };
        } else if (attendees.length && (createMeet || conferenceLink || hasManualLink)) {
          conferenceStatus = {
            ...conferenceStatus,
            invites: attendees.length,
            invitedVia: 'google_calendar'
          };
        }
      } else if (createMeet && result.error) {
        conferenceStatus = {
          status: 'generate_failed',
          provider: 'google_meet',
          error: result.error
        };
      }
    }

    if (conn.provider === 'microsoft' && !sync.microsoftEventId) {
      const createTeams =
        online &&
        provider === 'ms_teams' &&
        !hasManualLink &&
        !primaryConferenceCreated;
      if (primaryConferenceCreated && !createTeams && provider === 'google_meet') {
        // optional secondary calendar
      }
      const result = await createMicrosoftEvent(conn, event, {
        attendees,
        sendInvites,
        createConference: createTeams,
        locationOverride: conferenceLink || (event.location || undefined),
        description: buildEventDescription({
          eventName: event.eventName,
          agendaNotes: event.agendaNotes,
          meetingLink: conferenceLink || event.meetingLink,
          notes: event.notes,
          meetingMode: event.meetingMode
        })
      });
      if (result.eventId) {
        sync.microsoftEventId = result.eventId;
        changed = true;
        if (result.meetLink && !conferenceLink) {
          conferenceLink = result.meetLink;
          conferenceGenerated = true;
          primaryConferenceCreated = true;
          conferenceStatus = {
            status: 'generated',
            provider: 'ms_teams',
            invites: attendees.length
          };
        } else if (createTeams && !result.meetLink && !conferenceLink) {
          conferenceStatus = {
            status: 'generate_failed',
            provider: 'ms_teams',
            error: result.error || 'Teams join link was not returned'
          };
        }
      } else if (createTeams && result.error) {
        conferenceStatus = {
          status: 'generate_failed',
          provider: 'ms_teams',
          error: result.error
        };
      }
    }
  }

  if (online && provider === 'google_meet' && !hasManualLink && !conferenceGenerated) {
    const hasGoogle = connections.some((c) => c.provider === 'google');
    if (!hasGoogle) {
      conferenceStatus = {
        status: 'connect_required',
        provider: 'google_meet',
        message: 'Connect Google Calendar for the meeting host to auto-create a Google Meet and invite participants.'
      };
    }
  }

  if (online && provider === 'ms_teams' && !hasManualLink && !conferenceGenerated) {
    const hasMs = connections.some((c) => c.provider === 'microsoft');
    if (!hasMs) {
      conferenceStatus = {
        status: 'connect_required',
        provider: 'ms_teams',
        message: 'Connect Microsoft 365 Calendar for the meeting host to auto-create Teams and invite participants.'
      };
    }
  }

  if (applyMeetingLinkToEvent(event, conferenceLink, conferenceGenerated)) {
    if (conferenceGenerated) changed = true;
  }
  if (hasManualLink && event.appointment) {
    event.appointment.meetingLinkAutoGenerated = false;
    if (typeof event.markModified === 'function') {
      event.markModified('appointment');
    }
  }

  if (changed && typeof event.markModified === 'function') {
    event.markModified('calendarSync');
  }
  return {
    ok: true,
    changed,
    conference: conferenceStatus,
    invitedCount: sendInvites ? allAttendees.length : 0,
    sentInvites: sendInvites && allAttendees.length > 0
  };
}

/**
 * Patch or create external events when CRM event times/title change.
 * If Virtual/Hybrid still has no join link, mint Meet/Teams (same as create).
 * @param {object} event
 * @param {{ sendInvites?: boolean }} [syncOptions]
 */
async function syncEventOnUpdate(event, syncOptions = {}) {
  if (!shouldSyncEvent(event)) return { skipped: true };

  const sendInvites = syncOptions.sendInvites !== false;

  if (isOccurrence(event)) {
    const attendees = await resolveAttendeeEmails(event);
    await syncOccurrence(event, event, { sendInvites, attendees });
    return { ok: true, changed: false, invitedCount: sendInvites ? attendees.length : 0, sentInvites: sendInvites && attendees.length > 0 };
  }

  const userId = event.assignedTo;
  const organizationId = event.organizationId;
  const connections = await loadConnectedProviders(organizationId, userId);
  if (!connections.length) {
    return { skipped: true, reason: 'no_connections', sentInvites: false, invitedCount: 0 };
  }

  const allAttendees = await resolveAttendeeEmails(event);
  const attendees = sendInvites ? allAttendees : [];
  const online = isMeetingEvent(event) && isOnlineMeetingMode(event);
  const provider = String(event.conferenceProvider || '').trim();
  const hasLink = !!(event.meetingLink && String(event.meetingLink).trim());
  const needsConference =
    online &&
    !hasLink &&
    (provider === 'google_meet' || provider === 'ms_teams' || provider === 'zoom');

  if (needsConference) {
    const createResult = await syncEventOnCreate(event, { sendInvites });
    return createResult;
  }

  const sync = ensureCalendarSync(event);
  let changed = false;
  const ordered = orderConnectionsForConference(connections, provider, online);
  const patchOpts = { sendInvites, attendees: allAttendees };

  for (const conn of ordered) {
    if (conn.provider === 'google') {
      if (sync.googleEventId) {
        const result = await patchGoogleEvent(conn, event, sync.googleEventId, patchOpts);
        if (result.gone) {
          sync.googleEventId = null;
          const created = await createGoogleEvent(conn, event, {
            attendees,
            sendInvites,
            createConference: false,
            locationOverride: event.meetingLink || event.location
          });
          if (created.eventId) {
            sync.googleEventId = created.eventId;
            changed = true;
          }
        } else if (!result.error) {
          changed = true;
        }
      } else {
        const created = await createGoogleEvent(conn, event, {
          attendees,
          sendInvites,
          createConference: false,
          locationOverride: event.meetingLink || event.location
        });
        if (created.eventId) {
          sync.googleEventId = created.eventId;
          changed = true;
        }
      }
    }

    if (conn.provider === 'microsoft') {
      if (sync.microsoftEventId) {
        const result = await patchMicrosoftEvent(conn, event, sync.microsoftEventId, patchOpts);
        if (result.gone) {
          sync.microsoftEventId = null;
          const created = await createMicrosoftEvent(conn, event, {
            attendees,
            sendInvites,
            createConference: false,
            locationOverride: event.meetingLink || event.location
          });
          if (created.eventId) {
            sync.microsoftEventId = created.eventId;
            changed = true;
          }
        } else if (!result.error) {
          changed = true;
        }
      } else {
        const created = await createMicrosoftEvent(conn, event, {
          attendees,
          sendInvites,
          createConference: false,
          locationOverride: event.meetingLink || event.location
        });
        if (created.eventId) {
          sync.microsoftEventId = created.eventId;
          changed = true;
        }
      }
    }
  }

  if (changed && typeof event.markModified === 'function') {
    event.markModified('calendarSync');
  }
  return {
    ok: true,
    changed,
    invitedCount: sendInvites ? allAttendees.length : 0,
    sentInvites: sendInvites && allAttendees.length > 0
  };
}

/**
 * Delete external calendar events when CRM event is removed/trashed.
 */
async function syncEventOnDelete(event) {
  if (event && isOccurrence(event)) return syncOccurrence(event, null);
  if (!event?.calendarSync) return { skipped: true };
  if (!event.assignedTo || !event.organizationId) return { skipped: true };

  const sync = event.calendarSync;
  const organizationId = event.organizationId;
  const userId = event.assignedTo;

  if (sync.googleEventId) {
    const conn =
      (await getConnection(organizationId, userId, 'google')) ||
      (await UserCalendarConnection.findOne({
        organizationId,
        userId,
        provider: 'google'
      }));
    if (conn?.encryptedRefreshToken) {
      await deleteGoogleEvent(conn, sync.googleEventId);
    }
    sync.googleEventId = null;
  }

  if (sync.microsoftEventId) {
    const conn =
      (await getConnection(organizationId, userId, 'microsoft')) ||
      (await UserCalendarConnection.findOne({
        organizationId,
        userId,
        provider: 'microsoft'
      }));
    if (conn?.encryptedRefreshToken) {
      await deleteMicrosoftEvent(conn, sync.microsoftEventId);
    }
    sync.microsoftEventId = null;
  }

  return { ok: true };
}

/**
 * Best-effort sync; never throws to callers.
 * @param {object} eventDoc
 * @param {{ sendInvites?: boolean }} [syncOptions]
 */
async function safeSyncOnCreate(eventDoc, syncOptions = {}) {
  try {
    const result = await syncEventOnCreate(eventDoc, syncOptions);
    if (result?.changed) {
      await eventDoc.save();
    }
    return result;
  } catch (err) {
    console.warn('[userCalendarSync] create sync failed:', err.message);
    return { error: err.message };
  }
}

/**
 * @param {object} eventDoc
 * @param {{ sendInvites?: boolean }} [syncOptions]
 */
async function safeSyncOnUpdate(eventDoc, syncOptions = {}) {
  try {
    const Event = require('../models/Event');
    let doc = eventDoc;
    if (!eventDoc.save) {
      doc = await Event.findById(eventDoc._id);
      if (!doc) return { skipped: true };
    }
    const result = await syncEventOnUpdate(doc, syncOptions);
    if (result?.changed) {
      await doc.save();
    }
    return result;
  } catch (err) {
    console.warn('[userCalendarSync] update sync failed:', err.message);
    return { error: err.message };
  }
}

async function safeSyncOnDelete(eventLike) {
  try {
    return await syncEventOnDelete(eventLike);
  } catch (err) {
    console.warn('[userCalendarSync] delete sync failed:', err.message);
    return { error: err.message };
  }
}

/** Best-effort cancel of one instance of `anchor`'s external series. */
async function safeCancelSeriesInstance(anchor, originalStart) {
  try {
    return await syncSeriesInstance(anchor, originalStart, null);
  } catch (err) {
    console.warn('[userCalendarSync] instance cancel failed:', err.message);
    return { error: err.message };
  }
}

module.exports = {
  shouldSyncEvent,
  syncEventOnCreate,
  syncEventOnUpdate,
  syncEventOnDelete,
  safeSyncOnCreate,
  safeSyncOnUpdate,
  safeSyncOnDelete,
  safeCancelSeriesInstance,
  resolveAttendeeEmails
};
