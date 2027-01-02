'use strict';

/**
 * Pure recurrence rules for schedule-triggered processes.
 * Shape: { preset, hour, minute, timezone, daysOfWeek[0=Sun..6], daysOfMonth[1..31],
 *          dates[{ month, day }], date: 'YYYY-MM-DD' }
 * Legacy scalar dayOfWeek / dayOfMonth are still honoured.
 */

const { DateTime } = require('luxon');

const PROCESS_SCHEDULE_PRESETS = ['hourly', 'daily', 'weekly', 'monthly', 'yearly', 'once'];
const MAX_CATCH_UP_MINUTES = 24 * 60;

const isIntIn = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;

function getPreset(schedule) {
  return String(schedule?.preset || schedule?.frequency || 'daily').toLowerCase();
}

function getDaysOfWeek(schedule) {
  return Array.isArray(schedule?.daysOfWeek)
    ? schedule.daysOfWeek.map(Number)
    : [Number(schedule?.dayOfWeek ?? 1)];
}

function getDaysOfMonth(schedule) {
  return Array.isArray(schedule?.daysOfMonth)
    ? schedule.daysOfMonth.map(Number)
    : [Number(schedule?.dayOfMonth ?? 1)];
}

/** `zone` falls back to UTC when the stored timezone is unknown. */
function toZoned(schedule, now) {
  const utc = DateTime.fromJSDate(now, { zone: 'utc' });
  const zoned = utc.setZone(String(schedule?.timezone || 'UTC').trim() || 'UTC');
  return zoned.isValid ? zoned : utc;
}

/** Days past the end of a short month run on its last day (31 → 30, 29 Feb → 28 Feb). */
function matchesDate(schedule, day) {
  const clamp = (value) => Math.min(value, day.daysInMonth);
  switch (getPreset(schedule)) {
    case 'weekly':
      return getDaysOfWeek(schedule).includes(day.weekday % 7);
    case 'monthly':
      return getDaysOfMonth(schedule).some((d) => clamp(d) === day.day);
    case 'yearly':
      return (schedule.dates || []).some(
        (d) => Number(d.month) === day.month && clamp(Number(d.day)) === day.day
      );
    case 'once':
      return schedule.date === day.toISODate();
    default:
      return true;
  }
}

/**
 * Latest scheduled occurrence in (now - catchUpMinutes, now], or null.
 * The catch-up window covers restarts and slow ticks.
 * @returns {import('luxon').DateTime|null}
 */
function findDueOccurrence(schedule, now, catchUpMinutes = 0) {
  if (!schedule || typeof schedule !== 'object') return null;

  const zonedNow = toZoned(schedule, now).startOf('minute');
  const windowMinutes = Math.min(MAX_CATCH_UP_MINUTES - 1, Math.max(0, catchUpMinutes));
  const earliest = zonedNow.minus({ minutes: windowMinutes });
  const minute = Number(schedule.minute ?? 0);
  const inWindow = (at) => at <= zonedNow && at >= earliest;

  if (getPreset(schedule) === 'hourly') {
    let at = zonedNow.set({ minute });
    if (at > zonedNow) at = at.minus({ hours: 1 });
    return inWindow(at) ? at : null;
  }

  for (const daysBack of [0, 1]) {
    const day = zonedNow.minus({ days: daysBack });
    if (!matchesDate(schedule, day)) continue;
    const at = day.set({ hour: Number(schedule.hour ?? 9), minute });
    if (inWindow(at)) return at;
  }
  return null;
}

/**
 * @param {Object} schedule
 * @param {{ requireFuture?: boolean, now?: Date }} [options]
 * @returns {string|null} error message
 */
function validateProcessSchedule(schedule, { requireFuture = false, now = new Date() } = {}) {
  if (!schedule?.preset) return 'Schedule trigger requires schedule configuration';
  const preset = schedule.preset;
  if (!PROCESS_SCHEDULE_PRESETS.includes(preset)) {
    return `Schedule preset must be one of: ${PROCESS_SCHEDULE_PRESETS.join(', ')}`;
  }
  if (!isIntIn(Number(schedule.hour ?? 9), 0, 23)) return 'Schedule hour must be between 0 and 23';
  if (!isIntIn(Number(schedule.minute ?? 0), 0, 59)) return 'Schedule minute must be between 0 and 59';

  if (preset === 'weekly') {
    const days = getDaysOfWeek(schedule);
    if (!days.length || !days.every((d) => isIntIn(d, 0, 6))) {
      return 'Weekly schedule requires at least one day of the week';
    }
  }
  if (preset === 'monthly') {
    const days = getDaysOfMonth(schedule);
    if (!days.length || !days.every((d) => isIntIn(d, 1, 31))) {
      return 'Monthly schedule requires at least one day between 1 and 31';
    }
  }
  if (preset === 'yearly') {
    const dates = Array.isArray(schedule.dates) ? schedule.dates : [];
    // 2000 is a leap year, so 29 February is accepted
    const valid = (d) => DateTime.utc(2000, Number(d?.month), Number(d?.day)).isValid;
    if (!dates.length || !dates.every(valid)) return 'Yearly schedule requires at least one valid date';
  }
  if (preset === 'once') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(schedule.date || ''))) {
      return 'One-time schedule requires a date';
    }
    const zonedNow = toZoned(schedule, now);
    const runAt = DateTime.fromISO(schedule.date, { zone: zonedNow.zone }).set({
      hour: Number(schedule.hour ?? 9),
      minute: Number(schedule.minute ?? 0)
    });
    if (!runAt.isValid) return 'One-time schedule requires a valid date';
    if (requireFuture && runAt <= zonedNow) return 'One-time schedule must be in the future';
  }
  return null;
}

module.exports = {
  PROCESS_SCHEDULE_PRESETS,
  getPreset,
  findDueOccurrence,
  validateProcessSchedule
};
