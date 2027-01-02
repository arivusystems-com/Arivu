import { describe, expect, it } from 'vitest';
import {
  buildFilterFieldsFromModuleFields,
  buildListColumnsFromModuleFields,
} from '@/utils/buildListColumnsFromModuleFields';

const FIELDS = [
  { key: 'types', dataType: 'Multi-Picklist', order: 2, options: ['Customer'] },
  { key: 'customerStatus', dataType: 'Picklist', order: 5, options: ['Active', { value: 'VIP', label: 'Very important' }, { value: 'Old', enabled: false }] },
  { key: 'partnerStatus', dataType: 'Picklist', order: 6, options: ['Active', 'Paused'] },
  { key: 'vendorStatus', dataType: 'Picklist', order: 7, options: ['Approved'] },
];
const OPTIONS = [
  { value: 'Active', label: 'Active' },
  { value: 'VIP', label: 'Very important' },
  { value: 'Paused', label: 'Paused' },
  { value: 'Approved', label: 'Approved' },
];

describe('organization Status filter', () => {
  it('offers every configured type status once in the column and the filter panel', () => {
    const column = buildListColumnsFromModuleFields(FIELDS, 'organizations').find((c) => c.key === 'derivedStatus');
    expect(column).toMatchObject({ dataType: 'status', filterType: 'multi-select', options: OPTIONS });

    const filters = buildFilterFieldsFromModuleFields(FIELDS, 'organizations').filter((f) => f.key === 'derivedStatus');
    expect(filters).toHaveLength(1);
    expect(filters[0]).toMatchObject({ filterType: 'multi-select', options: OPTIONS });
  });

  it('falls back to the default statuses when none are configured', () => {
    const status = buildFilterFieldsFromModuleFields([{ key: 'name' }], 'organizations').find((f) => f.key === 'derivedStatus');
    expect(status?.options).toHaveLength(12);
  });

  it('leaves modules without a displayed status unchanged', () => {
    const column = buildListColumnsFromModuleFields([{ key: 'derivedStatus' }], 'tasks').find((c) => c.key === 'derivedStatus');
    expect(column?.options).toBeUndefined();
    expect(buildFilterFieldsFromModuleFields(FIELDS, 'tasks').some((f) => f.key === 'derivedStatus')).toBe(false);
  });
});

describe('people Status filter', () => {
  const PEOPLE_FIELDS = [
    { key: 'sales_type', dataType: 'Picklist', order: 3, options: ['Lead', 'Contact'] },
    { key: 'lead_status', dataType: 'Picklist', order: 4, options: ['New', 'Active'] },
    { key: 'contact_status', dataType: 'Picklist', order: 5, options: ['Active', 'Inactive'] },
  ];
  const values = (options: unknown) => (options as Array<{ value: string }>).map((option) => option.value);

  it.each([
    ['omitted from', PEOPLE_FIELDS],
    ['present in', [...PEOPLE_FIELDS, { key: 'derivedStatus', dataType: 'Text', options: [] }]],
  ])('offers lead and contact statuses once when derivedStatus is %s the module fields', (_case, fields) => {
    const column = buildListColumnsFromModuleFields(fields, 'people').find((c) => c.key === 'derivedStatus');
    const filters = buildFilterFieldsFromModuleFields(fields, 'people').filter((f) => f.key === 'derivedStatus');
    expect(filters).toHaveLength(1);
    for (const source of [column, filters[0]]) {
      expect(source?.filterType).toBe('multi-select');
      expect(values(source?.options)).toEqual(['New', 'Active', 'Inactive']);
    }
    expect(filters[0]?.label).toBe(column?.label);
  });

  it('falls back to the default statuses', () => {
    const status = buildFilterFieldsFromModuleFields([{ key: 'first_name' }], 'people').find((f) => f.key === 'derivedStatus');
    expect(values(status?.options)).toHaveLength(9);
  });
});
