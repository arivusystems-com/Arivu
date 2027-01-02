import { describe, expect, it } from 'vitest';
import { buildParentInitialData, wasParentReplaced } from '@/utils/relatedRecordParent';

const org = { moduleKey: 'organizations', id: 'o1', name: 'ABC Technologies' };
const person = { moduleKey: 'people', id: 'p1', name: 'Asha Rao' };
const deal = { moduleKey: 'deals', id: 'd1', name: 'Renewal' };

describe('buildParentInitialData', () => {
  it.each([
    ['people', org, 'organization'],
    ['deals', org, 'accountId'],
    ['quotes', org, 'organizationRefId'],
    ['cases', org, 'organizationRefId'],
    ['items', org, 'vendor'],
    ['deals', person, 'contactId'],
    ['quotes', person, 'contactId'],
    ['cases', person, 'contactId'],
    ['quotes', deal, 'dealId'],
  ])('%s from its parent fills %#', (child, parent, field) => {
    expect(buildParentInitialData(child, parent)).toEqual({
      [field]: { _id: parent.id, name: parent.name },
    });
  });

  it('uses relatedTo for tasks', () => {
    expect(buildParentInitialData('tasks', person)).toEqual({ relatedTo: { type: 'contact', id: 'p1' } });
    expect(buildParentInitialData('tasks', deal)).toEqual({ relatedTo: { type: 'deal', id: 'd1' } });
  });

  it('returns nothing without a matching lookup or a parent id', () => {
    expect(buildParentInitialData('people', deal)).toEqual({});
    expect(buildParentInitialData('documents', org)).toEqual({});
    expect(buildParentInitialData('people', { ...org, id: undefined })).toEqual({});
  });
});

describe('wasParentReplaced', () => {
  it('compares the saved lookup, populated or not', () => {
    expect(wasParentReplaced('people', org, { organization: 'o1' })).toBe(false);
    expect(wasParentReplaced('people', org, { organization: { _id: 'o1' } })).toBe(false);
    expect(wasParentReplaced('people', org, { organization: { _id: 'o2' } })).toBe(true);
  });

  it('still links when the lookup is empty or does not exist', () => {
    expect(wasParentReplaced('people', org, { organization: null })).toBe(false);
    expect(wasParentReplaced('people', deal, {})).toBe(false);
  });

  it('accepts a deal that kept the parent among several organizations', () => {
    const rows = [{ organizationId: { _id: 'o2' } }, { organizationId: { _id: 'o1' } }];
    expect(wasParentReplaced('deals', org, { dealOrganizations: rows })).toBe(false);
    expect(wasParentReplaced('deals', org, { dealOrganizations: rows.slice(0, 1) })).toBe(true);
  });

  it('checks type and id for tasks', () => {
    expect(wasParentReplaced('tasks', person, { relatedTo: { type: 'contact', id: 'p1' } })).toBe(false);
    expect(wasParentReplaced('tasks', person, { relatedTo: { type: 'deal', id: 'p1' } })).toBe(true);
    expect(wasParentReplaced('tasks', person, { relatedTo: { type: 'none', id: null } })).toBe(false);
  });
});
