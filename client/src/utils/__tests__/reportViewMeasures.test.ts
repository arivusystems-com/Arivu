import { describe, expect, it } from 'vitest';
import { formatMeasureValue } from '@/utils/reportViewMeasures';

describe('formatMeasureValue', () => {
  it('applies value formats with prefix and suffix', () => {
    expect(formatMeasureValue(52, { valueFormat: 'days' })).toBe('52d');
    expect(formatMeasureValue(2.071, { valueFormat: 'ratio' })).toBe('2.07x');
    expect(formatMeasureValue(75, { valueFormat: 'percent' })).toBe('75%');
    expect(formatMeasureValue(5, { prefix: '~', suffix: ' deals' })).toBe('~5 deals');
  });
});
