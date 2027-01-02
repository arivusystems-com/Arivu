import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { createGenericRecordAdapter } from '@/components/record-page/adapters/genericRecordAdapter';
import { shouldHideDetailField, shouldHideRecordPaneDetailField } from '@/components/record-page/fieldVisibilityGuards';

// Vitest runs without the Vue plugin; the adapter only references these components
vi.mock('@/components/record-page/sections/DescriptionSection.vue', () => ({ default: {} }));
vi.mock('@/components/record-page/sections/DetailsSection.vue', () => ({ default: {} }));
vi.mock('@/components/record-page/sections/RelatedSection.vue', () => ({ default: {} }));

const custom = (key: string, label: string, extra: Record<string, unknown> = {}) => ({
  key,
  label,
  dataType: 'Text',
  owner: 'org', // what Settings → Modules & Fields saves
  context: 'global',
  visibility: { list: true, detail: true },
  ...extra,
});

const fields = [
  { key: 'industry', label: 'Industry', dataType: 'Text', owner: 'platform', context: 'global' },
  { key: 'unknownStock', label: 'Unknown', dataType: 'Text', owner: 'platform', context: 'global' },
  custom('testing', 'Testing'),
  custom('preferredLanguage', 'Preferred Language'),
  custom('hiddenOne', 'Hidden One', { visibility: { list: true, detail: false } }),
  custom('salesOnly', 'Sales Only', { context: 'sales' }),
  custom('preferredStore', 'Preferred Store', { owner: 'tenant', context: 'vertical_preset' }),
];
const record = { _id: 'o1', name: 'ABC', types: ['Customer'], testing: 'hello', preferredLanguage: 'Tamil' };
const context = { module: 'organizations', moduleKey: 'organizations', fieldContext: 'platform' };

interface Row { key: string; value: unknown; canEdit: boolean }

describe('custom fields on the record page', () => {
  beforeEach(() => setActivePinia(createPinia()));

  const adapter = () =>
    createGenericRecordAdapter({
      moduleDefinition: { key: 'organizations', fields },
      canEditDetails: () => true,
      saveDetailField: () => undefined,
    });

  it('shows them with their saved value in the Details section', () => {
    // DetailsSection filters the built rows again
    const rows = (adapter().getDetailFields(record, context) as Row[]).filter(
      (row) => !shouldHideDetailField(row, 'organizations', { enforceRegistryKnown: false })
    );
    expect(rows.map((r) => r.key)).toEqual(['industry', 'testing', 'preferredLanguage', 'preferredStore']);
    expect(rows.find((r) => r.key === 'testing')).toMatchObject({ value: 'hello', canEdit: true });
  });

  it('shows them in the Details side panel, which also filters again', () => {
    const keys = (adapter().getAllModuleFields(record, context) as Row[])
      .filter((row) => !shouldHideRecordPaneDetailField(row, 'organizations'))
      .map((r) => r.key);
    expect(keys).toEqual(expect.arrayContaining(['testing', 'preferredLanguage']));
    expect(keys).not.toContain('hiddenOne');
    expect(keys).not.toContain('salesOnly');
    expect(keys).not.toContain('unknownStock');
  });
});
