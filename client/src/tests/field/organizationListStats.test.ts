import { describe, expect, it } from 'vitest';
import { getModuleListConfig } from '@/platform/modules/moduleListRegistry';

describe('organizations list statistics', () => {
  const config = getModuleListConfig('organizations');

  it('counts Active from the displayed status, not isActive or subscription', () => {
    const rows = [
      { types: ['Customer'], customerStatus: 'Active' },
      { types: ['Partner'], partnerStatus: 'Active' },
      { types: ['Customer'], isActive: true, subscription: { tier: 'trial' } },
    ];
    const stats = config?.statistics?.computeFunction?.(rows as never, 'u1');
    expect(stats?.activeOrganizations).toBe(2);
    expect(stats).not.toHaveProperty('trialOrganizations');
  });

  it('has no Trial card or view, and Active filters by status', () => {
    expect(config?.systemViews?.map((view) => view.id)).not.toContain('trial');
    expect(config?.systemViews?.find((view) => view.id === 'active')?.filters).toEqual({
      derivedStatus: 'Active',
    });
  });
});
