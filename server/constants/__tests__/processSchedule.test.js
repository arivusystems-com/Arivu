const { describe, it, expect } = require('../../tests/helpers/jestStyle');
const { findDueOccurrence, validateProcessSchedule } = require('../../constants/processSchedule');

const base = { hour: 9, minute: 0, timezone: 'UTC' };
const due = (schedule, iso, catchUp = 0) =>
  findDueOccurrence({ ...base, ...schedule }, new Date(iso), catchUp)?.toFormat("yyyy-LL-dd'T'HH:mm") ?? null;

describe('processSchedule rules', () => {
  it('weekly supports several days and the legacy single day', () => {
    // 2027-01-03 is a Sunday
    expect(due({ preset: 'weekly', daysOfWeek: [0, 3] }, '2027-01-03T09:00:30Z')).toBe('2027-01-03T09:00');
    expect(due({ preset: 'weekly', daysOfWeek: [0, 3] }, '2027-01-04T09:00:00Z')).toBe(null);
    expect(due({ preset: 'weekly', dayOfWeek: 1 }, '2027-01-04T09:00:00Z')).toBe('2027-01-04T09:00');
  });

  it('monthly runs late days on the last day of short months', () => {
    const schedule = { preset: 'monthly', daysOfMonth: [30, 31] };
    expect(due(schedule, '2027-02-28T09:00:00Z')).toBe('2027-02-28T09:00');
    expect(due(schedule, '2027-01-28T09:00:00Z')).toBe(null);
    expect(due({ preset: 'monthly', dayOfMonth: 5 }, '2027-01-05T09:00:00Z')).toBe('2027-01-05T09:00');
  });

  it('yearly maps 29 February to 28 February outside leap years', () => {
    const schedule = { preset: 'yearly', dates: [{ month: 2, day: 29 }] };
    expect(due(schedule, '2027-02-28T09:00:00Z')).toBe('2027-02-28T09:00');
    expect(due(schedule, '2028-02-28T09:00:00Z')).toBe(null);
    expect(due(schedule, '2028-02-29T09:00:00Z')).toBe('2028-02-29T09:00');
  });

  it('catches up missed runs inside the window only', () => {
    expect(due({ preset: 'daily' }, '2027-01-05T09:40:00Z', 60)).toBe('2027-01-05T09:00');
    expect(due({ preset: 'daily' }, '2027-01-05T10:01:00Z', 60)).toBe(null);
    expect(due({ preset: 'daily', hour: 23, minute: 50 }, '2027-01-05T00:10:00Z', 60)).toBe('2027-01-04T23:50');
    expect(due({ preset: 'hourly', minute: 45 }, '2027-01-05T10:10:00Z', 60)).toBe('2027-01-05T09:45');
  });

  it('evaluates in the schedule timezone', () => {
    expect(due({ preset: 'once', date: '2027-01-05', timezone: 'Asia/Kolkata' }, '2027-01-05T03:30:00Z')).toBe(
      '2027-01-05T09:00'
    );
  });

  it('validates one-time and list presets', () => {
    const now = new Date('2027-01-05T10:00:00Z');
    const once = { ...base, preset: 'once', date: '2027-01-05' };
    expect(validateProcessSchedule(once, { now })).toBe(null);
    expect(validateProcessSchedule(once, { now, requireFuture: true })).toBe(
      'One-time schedule must be in the future'
    );
    expect(validateProcessSchedule({ ...base, preset: 'yearly', dates: [{ month: 2, day: 30 }] })).toBe(
      'Yearly schedule requires at least one valid date'
    );
    expect(validateProcessSchedule({ ...base, preset: 'weekly', daysOfWeek: [] })).toBe(
      'Weekly schedule requires at least one day of the week'
    );
  });
});
