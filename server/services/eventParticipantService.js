/**
 * Event participants: Contacts, Leads and external emails.
 * Internal users stay in Event.attendees.
 */
const mongoose = require('mongoose');
const { isValidWorkEmail } = require('../utils/emailValidation');

const MAX_PARTICIPANTS = 200;

class ParticipantError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
  }
}

const asId = (v) => String(v?._id ?? v ?? '');
const asEmail = (v) => String(v || '').trim().toLowerCase();
const keyOf = (p) => (p.personId ? `person:${asId(p.personId)}` : `email:${asEmail(p.email)}`);

/**
 * Build the stored list from client input. Only type, personId, and (external) email/name
 * are read from the client. Entries already on the event are kept as stored.
 */
async function resolveParticipants({ incoming, existing = [], attendeeEmails = [], loadPeople, actorId }) {
  if (incoming == null || incoming === '') return [];
  if (!Array.isArray(incoming)) throw new ParticipantError('participants must be a list');
  if (incoming.length > MAX_PARTICIPANTS) {
    throw new ParticipantError(`An event can have at most ${MAX_PARTICIPANTS} participants`);
  }

  const stored = new Map(existing.map((p) => [keyOf(p), p]));
  const items = incoming.map((raw) => {
    if (raw?.type === 'external') {
      const email = asEmail(raw.email);
      if (!isValidWorkEmail(email)) throw new ParticipantError(`Invalid participant email: ${email || '(empty)'}`);
      return { type: 'external', email, name: String(raw.name || '').trim().slice(0, 200) };
    }
    if (raw?.type === 'contact' || raw?.type === 'lead') {
      const personId = asId(raw.personId);
      if (!mongoose.Types.ObjectId.isValid(personId)) throw new ParticipantError('Invalid participant record');
      return { type: raw.type, personId };
    }
    throw new ParticipantError('Participant type must be contact, lead or external');
  });

  const newIds = items.filter((p) => p.personId && !stored.has(keyOf(p))).map((p) => p.personId);
  const found = newIds.length ? await loadPeople(newIds) : [];
  const people = new Map(found.map((p) => [asId(p._id), p]));

  const seenKeys = new Set();
  const seenEmails = new Set(attendeeEmails.map(asEmail).filter(Boolean));
  const out = [];

  for (const item of items) {
    const key = keyOf(item);
    let entry = stored.get(key);
    if (!entry) {
      const base = { rsvp: 'pending', invitedBy: actorId, invitedAt: null };
      if (item.type === 'external') {
        entry = { ...item, ...base };
      } else {
        const person = people.get(item.personId);
        if (!person) throw new ParticipantError('Participant record not found or not accessible');
        entry = {
          // Lead vs Contact comes from the record, not the client
          type: person.participations?.SALES?.role === 'Lead' ? 'lead' : 'contact',
          personId: person._id,
          email: asEmail(person.email),
          name: [person.first_name, person.last_name].filter(Boolean).join(' '),
          ...base
        };
      }
    }
    const email = asEmail(entry.email);
    if (seenKeys.has(key) || (email && seenEmails.has(email))) continue;
    seenKeys.add(key);
    if (email) seenEmails.add(email);
    out.push(entry);
  }
  return out;
}

/** auditHistory entries for participants added or removed. */
function participantAuditEntries(previous = [], next = [], actorId) {
  const before = new Map(previous.map((p) => [keyOf(p), p]));
  const after = new Map(next.map((p) => [keyOf(p), p]));
  const snapshot = (p) => ({ type: p.type, personId: p.personId || null, email: p.email || null });
  const entry = (action, field, p) => ({
    timestamp: new Date(),
    actorUserId: actorId,
    action,
    [field]: snapshot(p)
  });
  return [
    ...[...after].filter(([k]) => !before.has(k)).map(([, p]) => entry('attendee_added', 'to', p)),
    ...[...before].filter(([k]) => !after.has(k)).map(([, p]) => entry('attendee_removed', 'from', p))
  ];
}

/** Run an Express permission middleware as a yes/no check. */
function passes(middleware, req) {
  return new Promise((resolve, reject) => {
    const res = { status() { return this; }, json() { resolve(false); } };
    Promise.resolve(middleware(req, res, () => resolve(true))).catch(reject);
  });
}

/** People the requester may view: tenant, permission and record sharing. */
async function loadVisiblePeople(req, ids) {
  const { checkPermission, applySharingFilter } = require('../middleware/permissionMiddleware');
  const { applyListSharingToQuery } = require('../utils/sharingQueryUtils');
  const { APP_KEYS } = require('../constants/appKeys');
  const People = require('../models/People');

  const scoped = Object.create(req);
  scoped.appKey = APP_KEYS.SALES;
  const allowed = await passes(checkPermission('people', 'view'), scoped)
    && await passes(applySharingFilter('people'), scoped);
  if (!allowed) throw new ParticipantError('You do not have access to Contacts and Leads', 403);

  const query = { _id: { $in: ids }, organizationId: req.user.organizationId, deletedAt: null };
  applyListSharingToQuery(query, scoped, 'people');
  return People.find(query).select('first_name last_name email participations').lean();
}

/**
 * Validate req-supplied attendees/participants. Mutates data.participants.
 * @returns auditHistory entries for participant changes
 */
async function applyEventParticipants(req, data, current = null) {
  const hasAttendees = Array.isArray(data.attendees);
  const hasParticipants = data.participants !== undefined;
  if (!hasAttendees && !hasParticipants) return [];

  const User = require('../models/User');
  const organizationId = req.user.organizationId;
  const attendeeIds = (hasAttendees ? data.attendees : current?.attendees || []).map(asId);
  const known = new Set((current?.attendees || []).map(asId));
  const added = [...new Set(attendeeIds.filter((id) => !known.has(id)))];

  if (added.length) {
    const valid = added.every((id) => mongoose.Types.ObjectId.isValid(id))
      && (await User.countDocuments({ _id: { $in: added }, organizationId })) === added.length;
    if (!valid) throw new ParticipantError('One or more selected users were not found');
  }
  if (!hasParticipants) return [];

  const users = attendeeIds.length
    ? await User.find({ _id: { $in: attendeeIds }, organizationId }).select('email').lean()
    : [];
  const existing = current?.toObject ? current.toObject().participants : current?.participants;

  data.participants = await resolveParticipants({
    incoming: data.participants,
    existing: existing || [],
    attendeeEmails: users.map((u) => u.email),
    loadPeople: (ids) => loadVisiblePeople(req, ids),
    actorId: req.user._id
  });
  return participantAuditEntries(existing || [], data.participants, req.user._id);
}

module.exports = { applyEventParticipants, resolveParticipants, participantAuditEntries, ParticipantError };
