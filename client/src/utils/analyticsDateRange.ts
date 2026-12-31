import {
  getLastDaysRange,
  getLastMonthRange,
  getLastQuarterRange,
  getLastWeekRange,
  getLastYearRange,
  getThisMonthRange,
  getThisQuarterRange,
  getThisWeekRange,
  getThisYearRange,
  getTodayRange,
  getYesterdayRange,
} from '@/utils/dateFilterOptions';
import type { AnalyticsFilterNode } from '@/types/analytics.types';

export const ANALYTICS_DATE_RANGE_PRESETS = [
  'today',
  'yesterday',
  'thisWeek',
  'lastWeek',
  'last7days',
  'last30days',
  'last90days',
  'thisMonth',
  'lastMonth',
  'thisQuarter',
  'lastQuarter',
  'thisYear',
  'lastYear',
  'allTime',
  'custom',
] as const;

export type AnalyticsDateRangePreset = (typeof ANALYTICS_DATE_RANGE_PRESETS)[number];

export interface AnalyticsDateRangeValue {
  preset?: AnalyticsDateRangePreset;
  from?: string;
  to?: string;
  field?: string;
}

const PRESET_RANGES: Partial<Record<AnalyticsDateRangePreset, () => { from: Date; to: Date }>> = {
  today: getTodayRange,
  yesterday: getYesterdayRange,
  thisWeek: getThisWeekRange,
  lastWeek: getLastWeekRange,
  last7days: () => getLastDaysRange(7),
  last30days: () => getLastDaysRange(30),
  last90days: () => getLastDaysRange(90),
  thisMonth: getThisMonthRange,
  lastMonth: getLastMonthRange,
  thisQuarter: getThisQuarterRange,
  lastQuarter: getLastQuarterRange,
  thisYear: getThisYearRange,
  lastYear: getLastYearRange,
};

export function resolveDateRange(value: AnalyticsDateRangeValue | null | undefined): AnalyticsDateRangeValue {
  const field = value?.field || 'createdAt';

  if (!value?.preset || value.preset === 'custom') {
    return {
      preset: value?.preset || 'custom',
      from: value?.from,
      to: value?.to,
      field,
    };
  }

  const range = PRESET_RANGES[value.preset]?.();
  return range
    ? { preset: value.preset, from: range.from.toISOString(), to: range.to.toISOString(), field }
    : { preset: value.preset, field };
}

export function dateRangeToFilter(value: AnalyticsDateRangeValue | null | undefined): AnalyticsFilterNode | null {
  const range = resolveDateRange(value);
  const fieldKey = range.field || 'createdAt';
  const children = [
    ...(range.from ? [{ fieldKey, operator: 'gte', value: range.from }] : []),
    ...(range.to ? [{ fieldKey, operator: 'lte', value: range.to }] : []),
  ];
  return children.length ? { logic: 'AND', children } : null;
}
