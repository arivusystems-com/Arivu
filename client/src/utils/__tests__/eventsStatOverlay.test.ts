import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildEventsStatDateOverlay,
  expandAllDateFilterObjects,
  getDateFilterLabel,
  hasFilterParam
} from '@/utils/dateFilterOptions';

describe('events KPI card filters', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-20T20:18:00.000Z')); // 21 Dec 01:48 IST
  });
  afterEach(() => vi.useRealTimers());

  it.each(['today', 'thisWeek'] as const)('%s sends one server preset, no raw start/end', (key) => {
    expect(expandAllDateFilterObjects(buildEventsStatDateOverlay(key))).toEqual({
      startDateTimePreset: key
    });
  });

  it('upcoming sends the fromNow preset', () => {
    expect(expandAllDateFilterObjects(buildEventsStatDateOverlay('upcoming'))).toEqual({
      startDateTimePreset: 'fromNow'
    });
  });

  it('labels the chip readably', () => {
    expect(getDateFilterLabel(buildEventsStatDateOverlay('today').startDateTime)).toBe('Today');
  });

  it('detects the overlay after expansion so KPIs stay on the working set', () => {
    expect(hasFilterParam({ startDateTimePreset: 'today' }, 'startDateTime')).toBe(true);
    expect(hasFilterParam({ assignedTo: 'me' }, 'startDateTime')).toBe(false);
  });
});
