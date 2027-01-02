import { beforeEach, describe, expect, it } from 'vitest';
import { formatCurrencyFieldValue, formatCurrencyValue } from '@/utils/currencyOptions';
import { formatRawValueForDisplay, getFieldValue } from '@/utils/fieldDisplay';
import { DEFAULT_DISPLAY_PREFERENCES, setLocaleFormatContext, type DisplayPreferences } from '@/utils/localeFormat';

const field = { key: 'annualRevenue', dataType: 'Currency', numberSettings: { decimalPlaces: 2 } };

function setPrefs(displayPreferences: DisplayPreferences = {}, orgCurrencies = [] as { code: string; enabled: boolean; conversionRate: number }[]) {
  setLocaleFormatContext({
    currency: 'INR',
    baseCurrency: 'INR',
    orgCurrencies,
    displayPreferences: { ...DEFAULT_DISPLAY_PREFERENCES, ...displayPreferences },
  });
}

describe('currency field display', () => {
  beforeEach(() => setPrefs());

  it('keeps formatting when a caller caps decimals below the preferred minimum', () => {
    expect(formatCurrencyValue(34567890, { maximumFractionDigits: 0 })).toBe('₹34,567,890');
    setPrefs({ currencyDecimalPlaces: 3 });
    expect(formatCurrencyValue(12.5, { maximumFractionDigits: 2 })).toBe('₹12.50');
  });

  it('keeps formatting when a caller raises the minimum above the preferred decimals', () => {
    setPrefs({ currencyDecimalPlaces: 0 });
    expect(formatCurrencyValue(1234.5, { minimumFractionDigits: 2 })).toBe('₹1,234.50');
  });

  it.each([
    [{}, '₹34,567,890.00'],
    [{ digitGroupingPattern: 'indian' }, '₹3,45,67,890.00'],
    [{ currencyDecimalPlaces: 3 }, '₹34,567,890.000'],
    [{ digitGroupingSeparator: ' ' }, '₹34 567 890.00'],
    [{ digitGroupingSeparator: '.', decimalSeparator: ',' }, '₹34.567.890,00'],
  ] as [DisplayPreferences, string][])('applies %j the same way in detail and list paths', (prefs, expected) => {
    setPrefs(prefs);
    const record = { annualRevenue: 34567890 };
    expect(formatCurrencyFieldValue('34567890', { fieldDef: field, record })).toBe(expected);
    expect(getFieldValue(field, record)).toBe(expected);
    expect(formatRawValueForDisplay(34567890, { key: 'annualRevenue', dataType: 'currency' }, record)).toBe(expected);
  });

  it('formats zero, leaves empty values empty and does not hide non-numeric text', () => {
    expect(formatCurrencyFieldValue(0, { fieldDef: field })).toBe('₹0.00');
    expect(formatCurrencyFieldValue(null, { fieldDef: field })).toBe('');
    expect(formatCurrencyFieldValue('n/a', { fieldDef: field })).toBe('n/a');
  });

  it('uses the record currency, except for catalog prices', () => {
    const record = { currency: 'EUR' };
    expect(formatCurrencyFieldValue(10, { fieldDef: { key: 'amount' }, record })).toBe('€10.00');
    expect(formatCurrencyFieldValue(10, { fieldDef: { key: 'selling_price' }, record })).toBe('₹10.00');
  });

  it('converts to the preferred currency instead of only swapping the symbol', () => {
    setPrefs({ preferredCurrency: 'USD' }, [{ code: 'USD', enabled: true, conversionRate: 0.01 }]);
    expect(getFieldValue(field, { annualRevenue: 1000 })).toBe('$10.00');
  });
});
