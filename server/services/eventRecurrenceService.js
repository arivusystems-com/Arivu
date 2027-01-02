'use strict';

/**
 * Event recurrence: rule validation, occurrence calculation, and series materialization.
 *
 * Each occurrence is persisted as its own Event (first occurrence = series anchor holding
 * generation progress). Open-ended series are generated up to a rolling horizon and
 * topped up by `tickRecurringEventSeries`.
 */

const { DateTime, IANAZone } = require('luxon');
const Event = require('../models/Event');
const Organization = require('../models/Organization');
const dbConnectionManager = require('../utils/databaseConnectionManager');
const { runWithTenantContext } = require('../utils/tenantContext');
const eventStatusService = require('./eventStatusService');

const ONE_TIME = 'One Time';
const RECURRING_FREQUENCIES = ['Daily', 'Weekly', 'Monthly', 'Yearly'];
const MAX_INTERVAL = 99;
const MAX_OCCURRENCES = 500;
const GENERATION_HORIZON_DAYS = 365;
const GENERATION_BATCH = 100;
const MAX_ITERATIONS = 20000;

const SERIES_SYSTEM_FIELDS = [
  'recurrenceSeriesId',
  'recurrenceIndex',
  'recurrenceException',
  'recurrenceGeneratedCount',
  'recurrenceComplete'
];

/** Details every occurrence inherits from the series anchor. */
const TEMPLATE_FIELDS = [
  'eventName',
  'eventType',
  'relatedToId',
  'assignedTo',
  'location',
  'meetingMode',
  'meetingLink',
  'conferenceProvider',
  'attendees',
  'participants',
  'agendaNotes',
  'geoRequired',
  'geoLocation',
  'minVisitDuration',
  'auditorId',
  'reviewerId',
  'correctiveOwnerId',
  'allowSelfReview',
  'backgroundTracking',
  'minTimePerStop',
  'partnerVisibility',
  'allowedActions',
  'kpiTargets',
  'visibility',
  'linkedFormId',
  'notes',
  'description',
  'customFields'
];

function isRecurringFrequency(value) {
  return RECURRING_FREQUENCIES.includes(value);
}

function normalizeFrequency(value) {
  if (value == null) return ONE_TIME;
  const raw = String(value).trim();
  // Legacy 'Custom' was stored without any schedule and never generated occurrences.
  if (!raw || ['onetime', 'none', 'custom'].includes(raw.toLowerCase().replace(/[\s_-]/g, ''))) return ONE_TIME;
  return RECURRING_FREQUENCIES.find((f) => f.toLowerCase() === raw.toLowerCase()) || null;
}

function toInt(value) {
  const n = Number(value);
  return Number.isInteger(n) ? n : null;
}

/**
 * Validate and canonicalize a recurrence config against the event start.
 * @returns {{ ok: true, recurrence: string, recurrenceRule: object|null } | { ok: false, message: string }}
 */
function normalizeRecurrenceInput(recurrence, rule, startDateTime) {
  const frequency = normalizeFrequency(recurrence);
  if (!frequency) {
    return { ok: false, message: `Unsupported recurrence "${recurrence}".` };
  }
  if (frequency === ONE_TIME) {
    return { ok: true, recurrence: ONE_TIME, recurrenceRule: null };
  }

  const input = rule && typeof rule === 'object' ? rule : {};
  const timezone = input.timezone && IANAZone.isValidZone(String(input.timezone)) ? String(input.timezone) : 'UTC';
  const start = DateTime.fromJSDate(new Date(startDateTime), { zone: timezone });
  if (!start.isValid) {
    return { ok: false, message: 'A valid start date/time is required for recurring events.' };
  }

  const interval = input.interval == null || input.interval === '' ? 1 : toInt(input.interval);
  if (!interval || interval < 1 || interval > MAX_INTERVAL) {
    return { ok: false, message: `Repeat interval must be between 1 and ${MAX_INTERVAL}.` };
  }

  const out = { interval, timezone };
  const startWeekday = start.weekday % 7; // 0 = Sunday

  if (frequency === 'Weekly') {
    const raw = Array.isArray(input.daysOfWeek) && input.daysOfWeek.length ? input.daysOfWeek : [startWeekday];
    const days = [...new Set(raw.map(toInt))];
    if (days.some((d) => d == null || d < 0 || d > 6)) {
      return { ok: false, message: 'Weekly recurrence days must be between Sunday and Saturday.' };
    }
    out.daysOfWeek = days.sort((a, b) => a - b);
  }

  if (frequency === 'Monthly') {
    out.monthlyMode = input.monthlyMode === 'day' ? 'day' : 'date';
    if (out.monthlyMode === 'date') {
      const day = input.dayOfMonth == null ? start.day : toInt(input.dayOfMonth);
      if (!day || day < 1 || day > 31) {
        return { ok: false, message: 'Monthly day of month must be between 1 and 31.' };
      }
      out.dayOfMonth = day;
    } else {
      const week = input.weekOfMonth == null ? Math.min(Math.ceil(start.day / 7), 4) : toInt(input.weekOfMonth);
      const weekday = input.weekday == null ? startWeekday : toInt(input.weekday);
      if (![1, 2, 3, 4, -1].includes(week)) {
        return { ok: false, message: 'Monthly week must be first, second, third, fourth, or last.' };
      }
      if (weekday == null || weekday < 0 || weekday > 6) {
        return { ok: false, message: 'Monthly weekday must be between Sunday and Saturday.' };
      }
      out.weekOfMonth = week;
      out.weekday = weekday;
    }
  }

  if (frequency === 'Yearly') {
    const month = input.month == null ? start.month : toInt(input.month);
    const day = input.dayOfMonth == null ? start.day : toInt(input.dayOfMonth);
    if (!month || month < 1 || month > 12) {
      return { ok: false, message: 'Yearly month must be between January and December.' };
    }
    const maxDay = DateTime.fromObject({ year: 2024, month }).daysInMonth;
    if (!day || day < 1 || day > maxDay) {
      return { ok: false, message: `Yearly day must be between 1 and ${maxDay} for the selected month.` };
    }
    out.month = month;
    out.dayOfMonth = day;
  }

  const endType = ['on', 'after'].includes(input.endType) ? input.endType : 'never';
  out.endType = endType;
  if (endType === 'on') {
    const endDate = String(input.endDate || '').slice(0, 10);
    const end = DateTime.fromISO(endDate, { zone: timezone });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(endDate) || !end.isValid) {
      return { ok: false, message: 'A valid recurrence end date is required.' };
    }
    if (end.endOf('day') < start.startOf('day')) {
      return { ok: false, message: 'Recurrence end date must be on or after the event start date.' };
    }
    out.endDate = endDate;
  } else if (endType === 'after') {
    const count = toInt(input.occurrences);
    if (!count || count < 1 || count > MAX_OCCURRENCES) {
      return { ok: false, message: `Number of occurrences must be between 1 and ${MAX_OCCURRENCES}.` };
    }
    out.occurrences = count;
  }

  return { ok: true, recurrence: frequency, recurrenceRule: out };
}

function clampDay(year, month, day, zone) {
  const first = DateTime.fromObject({ year, month, day: 1 }, { zone });
  return first.set({ day: Math.min(day, first.daysInMonth) });
}

function nthWeekdayOfMonth(monthStart, weekOfMonth, weekday) {
  const luxonWeekday = weekday === 0 ? 7 : weekday;
  if (weekOfMonth === -1) {
    const last = monthStart.endOf('month').startOf('day');
    return last.minus({ days: (last.weekday - luxonWeekday + 7) % 7 });
  }
  const first = monthStart.plus({ days: (luxonWeekday - monthStart.weekday + 7) % 7 });
  return first.plus({ weeks: weekOfMonth - 1 });
}

/** Candidate occurrence days (start of local day), ascending, on/after the anchor day. */
function* candidateDays(frequency, rule, anchorDay) {
  const zone = anchorDay.zone;
  const step = rule.interval || 1;
  for (let k = 0; k < MAX_ITERATIONS; k += 1) {
    if (frequency === 'Daily') {
      yield anchorDay.plus({ days: k * step });
    } else if (frequency === 'Weekly') {
      const weekStart = anchorDay.startOf('week').plus({ weeks: k * step }); // ISO week (Monday)
      const days = [...rule.daysOfWeek].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
      for (const d of days) {
        const day = weekStart.plus({ days: (d + 6) % 7 });
        if (day >= anchorDay) yield day;
      }
    } else if (frequency === 'Monthly') {
      const monthStart = anchorDay.startOf('month').plus({ months: k * step });
      const day = rule.monthlyMode === 'day'
        ? nthWeekdayOfMonth(monthStart, rule.weekOfMonth, rule.weekday)
        : clampDay(monthStart.year, monthStart.month, rule.dayOfMonth, zone);
      if (day >= anchorDay) yield day;
    } else if (frequency === 'Yearly') {
      const day = clampDay(anchorDay.year + k * step, rule.month, rule.dayOfMonth, zone);
      if (day >= anchorDay) yield day;
    } else {
      return;
    }
  }
}

/**
 * Occurrence start instants for a series, preserving local wall-clock time.
 * @returns {{ starts: Date[], exhausted: boolean }} exhausted = series end condition reached
 */
function computeOccurrenceStarts({ startDateTime, frequency, rule, until, limit }) {
  const zone = rule.timezone || 'UTC';
  const anchor = DateTime.fromJSDate(new Date(startDateTime), { zone });
  const time = { hour: anchor.hour, minute: anchor.minute, second: anchor.second, millisecond: anchor.millisecond };
  const endDay = rule.endType === 'on' ? DateTime.fromISO(rule.endDate, { zone }).startOf('day') : null;
  const maxCount = rule.endType === 'after' ? rule.occurrences : MAX_OCCURRENCES;
  const untilMs = until ? until.getTime() : Infinity;

  const starts = [];
  for (const day of candidateDays(frequency, rule, anchor.startOf('day'))) {
    if (endDay && day > endDay) return { starts, exhausted: true };
    if (starts.length >= maxCount) return { starts, exhausted: true };
    if (starts.length >= limit) return { starts, exhausted: false };
    const instant = day.set(time).toJSDate();
    if (instant.getTime() > untilMs) return { starts, exhausted: false };
    starts.push(instant);
  }
  return { starts, exhausted: true };
}

function horizonDate() {
  return new Date(Date.now() + GENERATION_HORIZON_DAYS * 24 * 60 * 60 * 1000);
}

/**
 * Move a new/reconfigured series start onto the first date matching the pattern, keeping duration.
 * @returns {{ ok: true, startDateTime: Date, endDateTime: Date } | { ok: false, message: string }}
 */
function alignStartToPattern(startDateTime, endDateTime, frequency, rule) {
  const { starts } = computeOccurrenceStarts({ startDateTime, frequency, rule, until: null, limit: 1 });
  if (!starts.length) {
    return { ok: false, message: 'The recurrence settings do not produce any occurrence.' };
  }
  const rawDuration = new Date(endDateTime).getTime() - new Date(startDateTime).getTime();
  const durationMs = Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : 30 * 60 * 1000;
  return { ok: true, startDateTime: starts[0], endDateTime: new Date(starts[0].getTime() + durationMs) };
}

function stripSeriesSystemFields(body) {
  for (const key of SERIES_SYSTEM_FIELDS) delete body[key];
}

function pickTemplate(anchor) {
  const src = anchor.toObject ? anchor.toObject() : anchor;
  const template = {};
  for (const key of TEMPLATE_FIELDS) {
    if (src[key] !== undefined) template[key] = src[key];
  }
  return template;
}

function buildOccurrence(anchor, template, start, index, openStatus) {
  const durationMs = new Date(anchor.endDateTime).getTime() - new Date(anchor.startDateTime).getTime();
  const end = new Date(start.getTime() + Math.max(durationMs, 60 * 1000));
  const occurrence = {
    ...template,
    organizationId: anchor.organizationId,
    createdBy: anchor.createdBy,
    modifiedBy: anchor.modifiedBy || anchor.createdBy,
    source: anchor.source,
    startDateTime: start,
    endDateTime: end,
    status: openStatus,
    statusCategory: 'OPEN',
    recurrence: anchor.recurrence,
    recurrenceRule: anchor.recurrenceRule,
    recurrenceSeriesId: anchor._id,
    recurrenceIndex: index
  };
  if (Array.isArray(anchor.orgList) && anchor.orgList.length) {
    occurrence.orgList = anchor.orgList.map((o) => ({ organizationId: o.organizationId, sequence: o.sequence }));
  }
  if (anchor.linkedFormId && anchor.formAssignment?.assignedAuditor) {
    occurrence.formAssignment = {
      assignedAuditor: anchor.formAssignment.assignedAuditor,
      dueDate: end,
      assignedAt: new Date()
    };
  }
  return occurrence;
}

/**
 * Create the next batch of occurrences for a series anchor (index >= recurrenceGeneratedCount).
 * @returns {Promise<number>} occurrences created
 */
async function extendSeries(anchor) {
  if (!isRecurringFrequency(anchor.recurrence) || !anchor.recurrenceRule || anchor.recurrenceComplete) return 0;

  const generated = anchor.recurrenceGeneratedCount || 1;
  const rule = anchor.recurrenceRule.toObject ? anchor.recurrenceRule.toObject() : anchor.recurrenceRule;
  const { starts, exhausted } = computeOccurrenceStarts({
    startDateTime: anchor.startDateTime,
    frequency: anchor.recurrence,
    rule,
    until: horizonDate(),
    limit: generated + GENERATION_BATCH
  });

  const pending = starts.slice(generated);
  const template = pickTemplate(anchor);
  const { label: openStatus } = await eventStatusService.getDefaultOpenStatus(anchor.organizationId, anchor.eventType);
  // Slots already materialized (incl. trashed occurrences) are never recreated.
  const existing = await Event.find({
    organizationId: anchor.organizationId,
    recurrenceSeriesId: anchor._id,
    recurrenceIndex: { $gte: generated, $lt: generated + pending.length }
  })
    .select('recurrenceIndex')
    .lean();
  const taken = new Set(existing.map((e) => e.recurrenceIndex));

  let processed = 0;
  let created = 0;
  try {
    for (let i = 0; i < pending.length; i += 1) {
      if (!taken.has(generated + i)) {
        await new Event(buildOccurrence(anchor, template, pending[i], generated + i, openStatus)).save();
        created += 1;
      }
      processed += 1;
    }
  } finally {
    const complete = exhausted && processed === pending.length;
    await Event.updateOne(
      { _id: anchor._id, organizationId: anchor.organizationId },
      { $set: { recurrenceGeneratedCount: generated + processed, recurrenceComplete: complete } }
    );
    anchor.recurrenceGeneratedCount = generated + processed;
    anchor.recurrenceComplete = complete;
  }
  return created;
}

/** Make a saved event the anchor of a new/reconfigured series and generate occurrences. */
async function startSeries(anchor) {
  const rule = anchor.recurrenceRule.toObject ? anchor.recurrenceRule.toObject() : anchor.recurrenceRule;
  const { starts } = computeOccurrenceStarts({
    startDateTime: anchor.startDateTime,
    frequency: anchor.recurrence,
    rule,
    until: new Date(),
    limit: MAX_OCCURRENCES
  });
  const generatedCount = Math.max(1, starts.length);
  await Event.updateOne(
    { _id: anchor._id, organizationId: anchor.organizationId },
    {
      $set: {
        recurrenceSeriesId: anchor._id,
        recurrenceIndex: 0,
        recurrenceGeneratedCount: generatedCount,
        recurrenceComplete: false
      }
    }
  );
  Object.assign(anchor, {
    recurrenceSeriesId: anchor._id,
    recurrenceIndex: 0,
    recurrenceGeneratedCount: generatedCount,
    recurrenceComplete: false
  });
  return extendSeries(anchor);
}

function untouchedFutureQuery(anchor) {
  return {
    organizationId: anchor.organizationId,
    recurrenceSeriesId: anchor._id,
    recurrenceIndex: { $gt: 0 },
    recurrenceException: { $ne: true },
    statusCategory: 'OPEN',
    executionStartTime: null,
    'checkIn.timestamp': null,
    deletedAt: null,
    startDateTime: { $gt: new Date() }
  };
}

function stableStringify(value) {
  return JSON.stringify(value ?? null, (_key, val) => {
    if (!val || typeof val !== 'object' || Array.isArray(val)) return val;
    return Object.keys(val).sort().reduce((acc, k) => {
      acc[k] = val[k];
      return acc;
    }, {});
  });
}

function sameValue(a, b) {
  return stableStringify(a) === stableStringify(b);
}

function toTime(value) {
  const t = value ? new Date(value).getTime() : NaN;
  return Number.isNaN(t) ? null : t;
}

const DETACHED_FIELDS = {
  recurrenceSeriesId: null,
  recurrenceIndex: null,
  recurrenceException: false,
  recurrence: ONE_TIME,
  recurrenceRule: null
};

function plainRule(rule) {
  if (!rule) return null;
  return rule.toObject ? rule.toObject() : { ...rule };
}

/** Generated occurrence (or historical past occurrence) of a series — not the anchor. */
function isOccurrence(event) {
  return !!event?.recurrenceSeriesId && event.recurrenceIndex !== 0;
}

function isSeriesAnchor(event) {
  return !!event?.recurrenceSeriesId && event.recurrenceIndex === 0 && isRecurringFrequency(event.recurrence);
}

function hasOccurrenceEdits(current, updateData) {
  const scheduleEdited = ['startDateTime', 'endDateTime'].some(
    (k) => k in updateData && toTime(updateData[k]) !== toTime(current[k])
  );
  return scheduleEdited || TEMPLATE_FIELDS.some((k) => k in updateData && !sameValue(updateData[k], current[k]));
}

/** Scheduled (pre-edit) start of occurrence `index`, as the external calendar series knows it. */
function originalOccurrenceStart(anchor, index) {
  if (index === 0) return new Date(anchor.startDateTime);
  if (!(index > 0) || !isRecurringFrequency(anchor.recurrence) || !anchor.recurrenceRule) return null;
  const { starts } = computeOccurrenceStarts({
    startDateTime: anchor.startDateTime,
    frequency: anchor.recurrence,
    rule: plainRule(anchor.recurrenceRule),
    until: null,
    limit: index + 1
  });
  return starts[index] || null;
}

function notStartedFilter() {
  return { statusCategory: 'OPEN', executionStartTime: null, 'checkIn.timestamp': null, deletedAt: null };
}

/** Stop `anchor`'s series on the day before occurrence `index`. */
async function endSeriesBefore(anchor, index) {
  const rule = plainRule(anchor.recurrenceRule);
  const original = originalOccurrenceStart(anchor, index);
  const prevDay = DateTime.fromJSDate(original, { zone: rule.timezone || 'UTC' }).minus({ days: 1 }).toISODate();
  const endRule = { ...rule, endType: 'on', endDate: prevDay };
  delete endRule.occurrences;
  await Event.updateOne(
    { _id: anchor._id, organizationId: anchor.organizationId },
    { $set: { recurrenceRule: endRule, recurrenceComplete: true } }
  );
  anchor.recurrenceRule = endRule;
  anchor.recurrenceComplete = true;
}

/**
 * "This and following": occurrence becomes the anchor of a new series continuing the old schedule;
 * the old series ends the day before. Mutates `body.recurrenceRule` when the user kept the old rule.
 * @returns {Promise<string|null>} id of the old anchor (needs external calendar re-sync)
 */
async function splitSeriesAt(occurrence, body) {
  const anchor = await Event.findOne({ _id: occurrence.recurrenceSeriesId, organizationId: occurrence.organizationId });
  if (!anchor || !isRecurringFrequency(anchor.recurrence) || !anchor.recurrenceRule) return null;

  const index = occurrence.recurrenceIndex;
  const oldRule = plainRule(anchor.recurrenceRule);
  const newRule = { ...oldRule };
  if (oldRule.endType === 'after') newRule.occurrences = Math.max(1, oldRule.occurrences - index);

  const filter = { organizationId: anchor.organizationId, recurrenceSeriesId: anchor._id, recurrenceIndex: { $gt: index } };
  await Event.updateMany(
    { ...filter, startDateTime: { $lte: new Date() } },
    { $set: { recurrenceSeriesId: occurrence._id, recurrenceIndex: -1 } }
  );
  await Event.deleteMany({ ...filter, ...notStartedFilter(), recurrenceException: { $ne: true } });
  await Event.updateMany(filter, { $set: DETACHED_FIELDS });
  await endSeriesBefore(anchor, index);

  await Event.updateOne(
    { _id: occurrence._id, organizationId: occurrence.organizationId },
    {
      $set: {
        recurrence: anchor.recurrence,
        recurrenceRule: newRule,
        recurrenceSeriesId: occurrence._id,
        recurrenceIndex: 0,
        recurrenceException: false,
        recurrenceGeneratedCount: 1,
        recurrenceComplete: false
      }
    }
  );

  if (body) {
    const kept = normalizeRecurrenceInput(body.recurrence ?? anchor.recurrence, body.recurrenceRule ?? oldRule, anchor.startDateTime);
    const before = normalizeRecurrenceInput(anchor.recurrence, oldRule, anchor.startDateTime);
    if (kept.ok && before.ok && kept.recurrence === before.recurrence && sameValue(kept.recurrenceRule, before.recurrenceRule)) {
      body.recurrence = anchor.recurrence;
      body.recurrenceRule = newRule;
    }
  }
  return String(anchor._id);
}

/**
 * Hand the series to its next occurrence (anchor leaves the series). External calendar
 * linkage moves with it, so the existing series keeps its guests.
 * @returns {Promise<{ promotedId: string, originalStart: Date } | null>}
 */
async function promoteNextAnchor(anchor) {
  const next = await Event.findOne({
    organizationId: anchor.organizationId,
    recurrenceSeriesId: anchor._id,
    recurrenceIndex: { $gt: 0 },
    recurrenceException: { $ne: true },
    deletedAt: null
  }).sort({ recurrenceIndex: 1 });

  const originalStart = new Date(anchor.startDateTime);
  if (!next || !isRecurringFrequency(anchor.recurrence)) return null;

  const k = next.recurrenceIndex;
  const rule = plainRule(anchor.recurrenceRule);
  if (rule.endType === 'after') rule.occurrences = Math.max(1, rule.occurrences - k);

  await Event.updateMany(
    { organizationId: anchor.organizationId, recurrenceSeriesId: anchor._id, _id: { $ne: anchor._id } },
    { $set: { recurrenceSeriesId: next._id }, $inc: { recurrenceIndex: -k } }
  );
  await Event.updateOne(
    { _id: next._id, organizationId: anchor.organizationId },
    {
      $set: {
        recurrenceRule: rule,
        recurrenceException: false,
        recurrenceGeneratedCount: Math.max(1, (anchor.recurrenceGeneratedCount || 1) - k),
        recurrenceComplete: !!anchor.recurrenceComplete,
        calendarSync: anchor.calendarSync || null
      }
    }
  );
  return { promotedId: String(next._id), originalStart };
}

/**
 * "Only this event" on the anchor: next occurrence takes over the series; anchor becomes standalone.
 * @returns {Promise<{ promotedId: string, originalStart: Date } | null>}
 */
async function detachAnchor(anchor) {
  const promoted = await promoteNextAnchor(anchor);
  await Event.updateOne(
    { _id: anchor._id, organizationId: anchor.organizationId },
    { $set: { ...DETACHED_FIELDS, recurrenceGeneratedCount: null, recurrenceComplete: null, ...(promoted ? { calendarSync: null } : {}) } }
  );
  return promoted;
}

/**
 * Series effects of deleting `event` with scope 'this' | 'following'.
 * @returns {Promise<{ trashIds: string[], skipCalendarDelete: boolean, resyncId: string|null, promoted: object|null }>}
 */
async function prepareSeriesDelete(event, scope) {
  const plan = { trashIds: [], skipCalendarDelete: false, resyncId: null, promoted: null };
  if (!event?.recurrenceSeriesId) return plan;

  const anchorDoc = event.recurrenceIndex === 0
    ? await Event.findOne({ _id: event._id, organizationId: event.organizationId })
    : null;

  if (scope !== 'following' || !(event.recurrenceIndex >= 0)) {
    if (anchorDoc && isSeriesAnchor(anchorDoc)) {
      const hasNext = await Event.exists({
        organizationId: anchorDoc.organizationId,
        recurrenceSeriesId: anchorDoc._id,
        recurrenceIndex: { $gt: 0 },
        recurrenceException: { $ne: true },
        deletedAt: null
      });
      if (hasNext) {
        plan.promoted = await detachAnchor(anchorDoc);
        plan.skipCalendarDelete = !!plan.promoted;
      }
    }
    return plan;
  }

  const seriesId = event.recurrenceIndex === 0 ? event._id : event.recurrenceSeriesId;
  const following = await Event.find({
    organizationId: event.organizationId,
    recurrenceSeriesId: seriesId,
    recurrenceIndex: { $gt: event.recurrenceIndex },
    ...notStartedFilter()
  })
    .select('_id')
    .lean();
  plan.trashIds = following.map((e) => String(e._id));

  if (event.recurrenceIndex === 0) {
    await Event.updateOne({ _id: event._id, organizationId: event.organizationId }, { $set: { recurrenceComplete: true } });
    return plan;
  }

  const anchor = await Event.findOne({ _id: seriesId, organizationId: event.organizationId });
  if (anchor && isRecurringFrequency(anchor.recurrence) && anchor.recurrenceRule) {
    await endSeriesBefore(anchor, event.recurrenceIndex);
    plan.resyncId = String(anchor._id);
    // Series truncation removes these instances from external calendars.
    plan.skipCalendarDelete = !!(anchor.calendarSync?.googleEventId || anchor.calendarSync?.microsoftEventId);
  }
  return plan;
}

/**
 * Inspect an update before persistence. Mutates `updateData` (series system fields,
 * occurrence exception flag, canonical recurrence) and returns the post-save plan.
 */
function prepareSeriesUpdate(currentEvent, updateData, options = {}) {
  stripSeriesSystemFields(updateData);
  const current = currentEvent.toObject ? currentEvent.toObject() : currentEvent;

  if (isOccurrence(current)) {
    delete updateData.recurrence;
    delete updateData.recurrenceRule;
    if (hasOccurrenceEdits(current, updateData)) updateData.recurrenceException = true;
    return { ok: true, isOccurrence: true };
  }

  const touchesRecurrence = 'recurrence' in updateData || 'recurrenceRule' in updateData;
  const nextStart = updateData.startDateTime || current.startDateTime;
  let recurrence = current.recurrence;
  let rule = current.recurrenceRule;
  if (touchesRecurrence || (isRecurringFrequency(current.recurrence) && 'startDateTime' in updateData)) {
    const normalized = normalizeRecurrenceInput(
      'recurrence' in updateData ? updateData.recurrence : current.recurrence,
      'recurrenceRule' in updateData ? updateData.recurrenceRule : current.recurrenceRule,
      nextStart
    );
    if (!normalized.ok) return normalized;
    recurrence = normalized.recurrence;
    rule = normalized.recurrenceRule;
    updateData.recurrence = recurrence;
    updateData.recurrenceRule = rule;
  }

  const wasRecurring = isRecurringFrequency(current.recurrence);
  const nowRecurring = isRecurringFrequency(recurrence);
  const timesChanged = ['startDateTime', 'endDateTime'].some(
    (k) => k in updateData && toTime(updateData[k]) !== toTime(current[k])
  );
  const ruleChanged =
    wasRecurring !== nowRecurring ||
    (nowRecurring && (current.recurrence !== recurrence || !sameValue(current.recurrenceRule, rule)));
  const scheduleChanged = ruleChanged || (nowRecurring && (timesChanged || !!options.forceRegenerate));
  const changedTemplateFields = TEMPLATE_FIELDS.filter((k) => k in updateData && !sameValue(updateData[k], current[k]));

  const notStarted = current.statusCategory === 'OPEN' && !current.executionStartTime && !current.checkIn?.timestamp;
  if (nowRecurring && ruleChanged && notStarted) {
    const aligned = alignStartToPattern(nextStart, updateData.endDateTime || current.endDateTime, recurrence, rule);
    if (!aligned.ok) return aligned;
    updateData.startDateTime = aligned.startDateTime;
    updateData.endDateTime = aligned.endDateTime;
  }

  return { ok: true, isOccurrence: false, wasRecurring, nowRecurring, scheduleChanged, changedTemplateFields };
}

/**
 * Apply series effects after the anchor was updated.
 * @returns {Promise<{ removed: number, created: number, propagated: number }>}
 */
async function applySeriesUpdate(updatedEvent, plan) {
  const result = { removed: 0, created: 0, propagated: 0 };
  if (!plan || plan.isOccurrence || (!plan.wasRecurring && !plan.nowRecurring)) return result;

  const anchor = await Event.findOne({ _id: updatedEvent._id, organizationId: updatedEvent.organizationId });
  if (!anchor) return result;

  if (plan.scheduleChanged) {
    if (plan.wasRecurring) {
      const del = await Event.deleteMany(untouchedFutureQuery(anchor));
      result.removed = del.deletedCount || 0;
      const now = new Date();
      const seriesFilter = { organizationId: anchor.organizationId, recurrenceSeriesId: anchor._id, recurrenceIndex: { $gt: 0 } };
      // Edited/started/trashed future occurrences no longer match the new schedule.
      await Event.updateMany({ ...seriesFilter, startDateTime: { $gt: now } }, { $set: DETACHED_FIELDS });
      // Past occurrences stay linked for history but leave the index space of the new schedule.
      await Event.updateMany({ ...seriesFilter, startDateTime: { $lte: now } }, { $set: { recurrenceIndex: -1 } });
    }
    if (plan.nowRecurring) {
      result.created = await startSeries(anchor);
    } else {
      await Event.updateOne(
        { _id: anchor._id, organizationId: anchor.organizationId },
        { $set: { recurrenceComplete: true } }
      );
    }
    return result;
  }

  if (plan.nowRecurring && plan.changedTemplateFields.length) {
    const template = pickTemplate(anchor);
    const $set = {};
    for (const key of plan.changedTemplateFields) $set[key] = template[key] ?? null;
    const upd = await Event.updateMany(untouchedFutureQuery(anchor), { $set: { ...$set, modifiedTime: new Date() } });
    result.propagated = upd.modifiedCount || 0;
  }
  return result;
}

/** Cross-tenant: top up series that have not reached their end condition. */
async function tickRecurringEventSeries() {
  const tenants = await Organization.find({
    isTenant: true,
    isActive: true,
    'database.name': { $exists: true, $nin: [null, ''] }
  })
    .select('_id database.name')
    .lean();

  let tenantsProcessed = 0;
  let series = 0;
  let created = 0;
  let errors = 0;

  for (const tenant of tenants) {
    const dbName = tenant.database?.name;
    if (!dbName) continue;
    try {
      const conn = await dbConnectionManager.getOrganizationConnection(dbName);
      if (conn.readyState !== 1) await conn.asPromise();
      await runWithTenantContext(
        { organizationId: tenant._id, connection: conn, databaseName: dbName },
        async () => {
          const anchors = await Event.find({
            organizationId: tenant._id,
            recurrenceIndex: 0,
            recurrenceComplete: false,
            deletedAt: null,
            recurrence: { $in: RECURRING_FREQUENCIES }
          });
          for (const anchor of anchors) {
            series += 1;
            try {
              created += await extendSeries(anchor);
            } catch (err) {
              errors += 1;
              console.error(`[eventRecurrence] series ${anchor._id} extend failed:`, err.message);
            }
          }
        }
      );
      tenantsProcessed += 1;
    } catch (err) {
      errors += 1;
      console.error(`[eventRecurrence] tenant ${tenant._id} tick failed:`, err.message);
    }
  }

  return { tenantsProcessed, series, created, errors };
}

module.exports = {
  ONE_TIME,
  RECURRING_FREQUENCIES,
  isRecurringFrequency,
  normalizeRecurrenceInput,
  computeOccurrenceStarts,
  alignStartToPattern,
  stripSeriesSystemFields,
  startSeries,
  extendSeries,
  isOccurrence,
  isSeriesAnchor,
  hasOccurrenceEdits,
  originalOccurrenceStart,
  splitSeriesAt,
  detachAnchor,
  prepareSeriesDelete,
  prepareSeriesUpdate,
  applySeriesUpdate,
  tickRecurringEventSeries
};
