'use strict';

/**
 * Request-scoped time zone (user → org → UTC) and zone-aware calendar helpers.
 * Server code must not use Date#getHours/setHours/getDate/getDay for calendar
 * boundaries or display; the process runs in UTC, tenants do not.
 */

const { AsyncLocalStorage } = require('async_hooks');
const { DateTime, IANAZone } = require('luxon');

const storage = new AsyncLocalStorage();
const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

function normalizeTimeZone(value) {
  const tz = String(value || '').trim();
  if (!tz) return null;
  if (tz === 'Asia/Calcutta') return 'Asia/Kolkata';
  return IANAZone.isValidZone(tz) ? tz : null;
}

function resolveTimeZone(user, organization) {
  return (
    normalizeTimeZone(user?.timeZone) ||
    normalizeTimeZone(user?.profile?.timeZone) ||
    normalizeTimeZone(organization?.settings?.timeZone) ||
    'UTC'
  );
}

function runWithTimeZone(timeZone, fn) {
  return storage.run({ timeZone: normalizeTimeZone(timeZone) || 'UTC' }, fn);
}

function getTimeZone(explicit) {
  return normalizeTimeZone(explicit) || storage.getStore()?.timeZone || 'UTC';
}

/**
 * `YYYY-MM-DD` is a calendar date in the zone; anything else is an instant.
 * @returns {DateTime|null}
 */
function toZoned(value = new Date(), timeZone) {
  const zone = getTimeZone(timeZone);
  if (value == null || value === '') return null;
  if (DateTime.isDateTime(value)) return value.setZone(zone);
  if (typeof value === 'string' && DATE_ONLY_RE.test(value.trim())) {
    const dt = DateTime.fromISO(value.trim(), { zone });
    return dt.isValid ? dt : null;
  }
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return DateTime.fromJSDate(date, { zone });
}

function zonedNow(timeZone) {
  return DateTime.now().setZone(getTimeZone(timeZone));
}

/** Sunday-based week, matching existing list presets. */
function startOfWeekSunday(dt) {
  return dt.minus({ days: dt.weekday % 7 }).startOf('day');
}

function startOfDay(value = new Date(), timeZone) {
  return toZoned(value, timeZone)?.startOf('day').toJSDate() || null;
}

function endOfDay(value = new Date(), timeZone) {
  return toZoned(value, timeZone)?.endOf('day').toJSDate() || null;
}

/**
 * @param {'today'|'thisWeek'|'thisMonth'|'thisQuarter'|'thisYear'} preset
 * @returns {{ start: Date, end: Date }|null}
 */
function getPresetRange(preset, timeZone) {
  const now = zonedNow(timeZone);
  let start;
  let end;
  if (preset === 'today') {
    start = now.startOf('day');
    end = now.endOf('day');
  } else if (preset === 'thisWeek') {
    start = startOfWeekSunday(now);
    end = start.plus({ days: 6 }).endOf('day');
  } else if (preset === 'thisMonth') {
    start = now.startOf('month');
    end = now.endOf('month');
  } else if (preset === 'thisQuarter') {
    start = now.startOf('quarter');
    end = now.endOf('quarter');
  } else if (preset === 'thisYear') {
    start = now.startOf('year');
    end = now.endOf('year');
  } else {
    return null;
  }
  return { start: start.toJSDate(), end: end.toJSDate() };
}

/** Calendar-aware add (days/months/years) in the zone; DST-safe. */
function addCalendar(value, amount, unit, timeZone) {
  const dt = toZoned(value, timeZone);
  if (!dt) return null;
  return dt.plus({ [unit]: Number.isFinite(amount) ? amount : 0 }).toJSDate();
}

/** Zone-aware replacement for Date#toLocaleDateString / toLocaleString. */
function formatInTimeZone(value, options = {}, timeZone, locale) {
  const dt = toZoned(value, timeZone);
  if (!dt) return '';
  return new Intl.DateTimeFormat(locale, { ...options, timeZone: dt.zoneName }).format(dt.toJSDate());
}

function formatDate(value, options, timeZone, locale) {
  return formatInTimeZone(value, options || { year: 'numeric', month: 'numeric', day: 'numeric' }, timeZone, locale);
}

function formatTime(value, options, timeZone, locale) {
  return formatInTimeZone(value, options || { hour: 'numeric', minute: '2-digit' }, timeZone, locale);
}

/** `YYYY-MM-DD` for the calendar day of `value` in the zone. */
function toCalendarDate(value, timeZone) {
  return toZoned(value, timeZone)?.toISODate() || '';
}

module.exports = {
  normalizeTimeZone,
  resolveTimeZone,
  runWithTimeZone,
  getTimeZone,
  toZoned,
  zonedNow,
  startOfDay,
  endOfDay,
  getPresetRange,
  addCalendar,
  formatInTimeZone,
  formatDate,
  formatTime,
  toCalendarDate,
};
