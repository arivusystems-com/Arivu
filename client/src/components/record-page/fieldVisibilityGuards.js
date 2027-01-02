import { isGlobalSystemFieldKey, isSystemField, isFieldHiddenForUser } from '@/platform/fields/fieldCapabilityEngine';
import { getFieldMetadataFromRegistry, normalizeModuleKeyForRegistry } from '@/platform/fields/FieldRegistry';
import { useAuthStore } from '@/stores/authRegistry';
import { shouldHideFieldWhenInventoryDisabled } from '@/utils/inventoryCapability';
import { shouldHidePeopleSalutationFormField } from '@/platform/fields/peopleSalutationField';
import { shouldShowOrganizationFieldForTypes } from '@/platform/fields/organizationFieldModel';

const DETAIL_SYSTEM_FIELD_KEYS = new Set([
  '_id',
  'id',
  '__v',
  'createdat',
  'createdby',
  'updatedat',
  'modifiedby',
  'deletedat',
  'deletedby',
  'deletionreason',
  'organizationid',
  'activitylogs',
  'stagehistory',
  'subtasks'
]);

const INFRA_PREFIXES = ['settings', 'security', 'database', 'subscription', 'billing', 'limits', 'preferences', 'policies'];
const INFRA_TOKENS = [
  'enabledmodules', 'enabledapps', 'moduleoverrides', 'crminitialized', 'dataregion',
  'passwordpolicy', 'sessionrules', 'integrations', 'integration', 'connectionstring',
  'logouri', 'primarycolor', 'slug', 'timezone', 'locale', 'dateformat', 'currency', 'language', 'istenant'
];

export function normalizeFieldGuardKey(key) {
  return String(key || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function isInfrastructureSystemFieldKey(key) {
  const normalized = normalizeFieldGuardKey(key);
  if (!normalized) return false;
  if (DETAIL_SYSTEM_FIELD_KEYS.has(normalized)) return true;
  if (INFRA_PREFIXES.some((prefix) => normalized.startsWith(prefix))) return true;
  if (INFRA_TOKENS.some((token) => normalized.includes(token))) return true;
  return false;
}

export function isExplicitCustomField(field) {
  if (!field || typeof field !== 'object') return false;
  if (field.isCustom === true || field.custom === true) return true;
  const owner = String(field.owner || '').toLowerCase().trim();
  // Settings → Modules & Fields saves custom fields with owner 'org'
  if (owner === 'custom' || owner === 'org') return true;
  // Industry preset fields; 'status' is the module's own status field, which presets only re-label
  if (field.context === 'vertical_preset' && String(field.key || '').toLowerCase() !== 'status') return true;
  const source = String(field.source || '').toLowerCase().trim();
  if (source.includes('custom')) return true;
  return false;
}

function resolveInventoryEnabled(options = {}) {
  if (typeof options.inventoryEnabled === 'boolean') return options.inventoryEnabled;
  try {
    return useAuthStore().inventoryEnabled === true;
  } catch {
    return false;
  }
}

export function shouldHideDetailField(field, moduleKey, options = {}) {
  const { enforceRegistryKnown = false } = options;
  const key = String(field?.key || '').trim();
  if (!key) return true;
  const normalizedModuleKey = String(moduleKey || '').toLowerCase().trim();

  if (shouldHideFieldWhenInventoryDisabled(normalizedModuleKey, key, resolveInventoryEnabled(options))) {
    return true;
  }

  if (shouldHidePeopleSalutationFormField(normalizedModuleKey, key)) {
    return true;
  }

  if (normalizedModuleKey === 'organizations' && options.organizationSelectedTypes != null) {
    const typeDefs = options.organizationTypeDefs ?? null;
    if (
      !shouldShowOrganizationFieldForTypes(key, options.organizationSelectedTypes, typeDefs)
    ) {
      return true;
    }
  }

  if (normalizedModuleKey && typeof isFieldHiddenForUser === 'function' && isFieldHiddenForUser(normalizedModuleKey, { key })) {
    return true;
  }

  // The name-based system checks below would hide custom fields such as "Preferred Language"
  if (isExplicitCustomField(field)) return false;

  if (isInfrastructureSystemFieldKey(key) || isInfrastructureSystemFieldKey(field?.label)) return true;
  if (field?.isSystem === true || field?.system === true) return true;
  if (typeof isGlobalSystemFieldKey === 'function' && isGlobalSystemFieldKey(key)) return true;
  if (normalizedModuleKey && typeof isSystemField === 'function' && isSystemField(normalizedModuleKey, { key })) return true;

  if (enforceRegistryKnown) {
    const registryModuleKey = normalizeModuleKeyForRegistry(normalizedModuleKey);
    if (registryModuleKey) {
      const metadata = typeof getFieldMetadataFromRegistry === 'function'
        ? getFieldMetadataFromRegistry(registryModuleKey, key)
        : undefined;
      if (!metadata) return true;
    }
  }

  return false;
}

/** Keys never surfaced in the record right-pane Details tab (trash, infra, heavy blobs). */
const RECORD_PANE_NEVER_SHOW_KEYS = new Set([
  'deletedat',
  'deletedby',
  'deletionreason',
  'organizationid',
  'activitylogs',
  'subtasks',
  'stagehistory'
]);

/**
 * Right-pane Details tab: show system + audit fields read-only; still hide trash/infra blobs.
 */
export function shouldHideRecordPaneDetailField(field, moduleKey, options = {}) {
  const key = String(field?.key || '').trim();
  if (!key) return true;
  const normalizedModuleKey = String(moduleKey || '').toLowerCase().trim();
  if (shouldHideFieldWhenInventoryDisabled(normalizedModuleKey, key, resolveInventoryEnabled(options))) {
    return true;
  }

  if (shouldHidePeopleSalutationFormField(normalizedModuleKey, key)) {
    return true;
  }
  if (normalizedModuleKey === 'organizations' && options.organizationSelectedTypes != null) {
    const typeDefs = options.organizationTypeDefs ?? null;
    if (
      !shouldShowOrganizationFieldForTypes(key, options.organizationSelectedTypes, typeDefs)
    ) {
      return true;
    }
  }
  const nk = normalizeFieldGuardKey(key);
  if (RECORD_PANE_NEVER_SHOW_KEYS.has(nk)) return true;
  if (isExplicitCustomField(field)) return field.visibility?.detail === false;
  if (isInfrastructureSystemFieldKey(key)) {
    const allow = new Set(['createdat', 'updatedat', 'createdby', 'modifiedby', 'updatedby', '_id', '__v', 'id']);
    if (allow.has(nk)) return false;
    return true;
  }
  if (field?.isSystem === true || field?.system === true) return false;
  if (typeof isGlobalSystemFieldKey === 'function' && isGlobalSystemFieldKey(key)) {
    return RECORD_PANE_NEVER_SHOW_KEYS.has(nk);
  }
  if (normalizedModuleKey && typeof isSystemField === 'function' && isSystemField(normalizedModuleKey, { key })) {
    return false;
  }
  const registryModuleKey = normalizeModuleKeyForRegistry(normalizedModuleKey);
  if (registryModuleKey) {
    const metadata = typeof getFieldMetadataFromRegistry === 'function'
      ? getFieldMetadataFromRegistry(registryModuleKey, key)
      : undefined;
    if (!metadata) return true;
  }
  const vis = field?.visibility;
  return vis?.detail === false;
}
