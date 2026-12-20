import { describe, expect, it } from 'vitest';
import {
  SETTINGS_CATALOG,
  getAccessibleSettingsCatalog,
  isSettingsHub,
  searchSettingsCatalog,
} from '@/utils/settingsCatalog';

const t = (key: string) => {
  const map: Record<string, string> = {
    'settings.tabSecurity': 'Security',
    'settings.tabSecurityDesc': 'Manage SSO and login policies',
    'settings.tabUsersAccess': 'Users & Access',
    'settings.tabUsersAccessDesc': 'Control who can use the platform',
    'settings.usersTabRoles': 'Roles & Permissions',
    'settings.tabApplications': 'Applications',
    'settings.tabApplicationsDesc': 'Configure installed applications',
    'settings.appsNameSales': 'Sales',
    'settings.appsDescSales': 'Sales CRM settings',
    'settings.appsSalesModules': 'Sales Modules',
    'settings.appsSalesModulesDesc': 'Configure sales modules',
    'settings.appsPipelines': 'Pipelines',
    'settings.appsPipelinesDesc': 'Configure pipelines',
    'settings.appsPlaybooks': 'Playbooks',
    'settings.appsPlaybooksDesc': 'Configure playbooks',
    'settings.appsSalesAssignment': 'Sales Assignment',
    'settings.appsSalesAssignmentDesc': 'Sales assignment rules',
    'settings.appsNameHelpdesk': 'Helpdesk',
    'settings.appsDescHelpdesk': 'Helpdesk settings',
    'settings.appsHelpdeskCases': 'Cases',
    'settings.appsHelpdeskCasesDesc': 'Configure cases',
    'settings.appsHelpdeskAnalytics': 'Analytics',
    'settings.appsHelpdeskAnalyticsDesc': 'Helpdesk analytics',
    'settings.tabInventory': 'Inventory',
    'settings.tabInventoryDesc': 'Stock and warehouses',
    'settings.inventoryTaxes': 'Taxes',
    'settings.inventoryTaxesDesc': 'Configure tax rates',
    'settings.inventoryCharges': 'Charges',
    'settings.inventoryChargesDesc': 'Configure charges',
  };
  return map[key] || key;
};

describe('searchSettingsCatalog', () => {
  const ctx = {
    isOwner: true,
    role: 'owner',
    permissions: {},
    inventoryEnabled: true,
  };
  const catalog = getAccessibleSettingsCatalog(ctx);

  it('ranks exact alias ahead of substring', () => {
    const hits = searchSettingsCatalog('sso', catalog, t);
    expect(hits[0]?.id).toBe('security');
  });

  it('deep-links taxes via vat alias', () => {
    const hits = searchSettingsCatalog('vat', catalog, t);
    expect(hits[0]?.id).toBe('inventory.taxes');
    expect(hits[0]?.parentLabel).toBe('Inventory');
  });

  it('deep-links roles leaf', () => {
    const hits = searchSettingsCatalog('roles', catalog, t);
    expect(hits[0]?.id).toBe('users-access.roles');
  });

  it('nests sales config leaves under applications', () => {
    const hits = searchSettingsCatalog('sales', catalog, t);
    const leafIds = hits.filter((h) => h.parentId === 'applications').map((h) => h.id);
    expect(leafIds).toEqual(expect.arrayContaining([
      'applications.sales',
      'applications.sales.schema',
      'applications.sales.pipelines',
      'applications.sales.playbooks',
      'applications.sales.assignment-rules',
    ]));
    expect(hits.find((h) => h.id === 'applications.sales.pipelines')?.parentLabel).toBe('Applications');
    expect(hits.find((h) => h.id === 'applications.sales.pipelines')?.route).toContain('config=pipelines');
  });

  it('deep-links helpdesk cases leaf', () => {
    const hits = searchSettingsCatalog('helpdesk cases', catalog, t);
    expect(hits[0]?.id).toBe('applications.helpdesk.schema');
    expect(hits[0]?.parentLabel).toBe('Applications');
    expect(hits[0]?.route).toContain('module=cases');
  });

  it('keeps hubs for overview grid', () => {
    expect(SETTINGS_CATALOG.some((e) => e.id === 'inventory.taxes' && !isSettingsHub(e))).toBe(true);
    expect(getAccessibleSettingsCatalog(ctx).filter(isSettingsHub).every(isSettingsHub)).toBe(true);
  });
});
