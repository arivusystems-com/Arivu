import { formatCurrency, formatNumber } from '@/utils/localeFormat';
import type { AnalyticsWidgetDisplayConfig } from '@/types/analytics.types';

/** Pseudo-measure: number of records per dimension value. */
export const COUNT_MEASURE = '__count';

export function formatMeasureValue(value: number, display?: AnalyticsWidgetDisplayConfig | null): string {
  let body: string;
  switch (display?.valueFormat) {
    case 'currency':
      body = formatCurrency(value, { minimumFractionDigits: 0, maximumFractionDigits: 0 }) ?? formatNumber(value);
      break;
    case 'percent':
      body = `${formatNumber(value, { maximumFractionDigits: 1 })}%`;
      break;
    case 'days':
      body = `${formatNumber(value, { maximumFractionDigits: 1 })}d`;
      break;
    case 'ratio':
      body = `${formatNumber(value, { maximumFractionDigits: 2 })}x`;
      break;
    default:
      body = formatNumber(value);
  }
  return `${display?.prefix || ''}${body}${display?.suffix || ''}`;
}
