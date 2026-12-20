/**
 * Canonical People module field defaults for SALES participation status picklists.
 * Stored in participations.SALES at runtime; exposed as normal module fields for Settings.
 */

const {
  buildDefaultColoredPicklistOptions,
  applyDefaultColorsToPicklistOptions,
} = require('./peopleParticipationPicklistColors');

function fieldKeyCanonical(k) {
  return String(k || '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, '')
    .replace(/-/g, '');
}

/** Map legacy context: 'app' + appKey to route token (e.g. sales, helpdesk). */
function normalizeParticipationFieldContext(field) {
  if (!field || typeof field !== 'object') return field;
  const ctx = String(field.context || '').trim().toLowerCase();
  if (ctx !== 'app') return field;
  const appKey = field.appKey != null ? String(field.appKey).trim().toLowerCase() : '';
  if (!appKey) return field;
  return { ...field, context: appKey };
}

function dedupeFieldsByKey(fields) {
  if (!Array.isArray(fields)) return fields;
  const byCanonical = new Map();
  for (const f of fields) {
    const k = fieldKeyCanonical(f?.key);
    if (!k) continue;
    const existing = byCanonical.get(k);
    if (!existing || ((f.key || '').indexOf(' ') === -1 && (existing.key || '').indexOf(' ') !== -1)) {
      byCanonical.set(k, f);
    }
  }
  return Array.from(byCanonical.values());
}

const DEFAULT_LEAD_STATUS_VALUES = Object.freeze([
  'New',
  'Contacted',
  'Qualified',
  'Disqualified',
  'Nurturing',
  'Re-Engage',
]);

const DEFAULT_CONTACT_STATUS_VALUES = Object.freeze([
  'Active',
  'Inactive',
  'DoNotContact',
]);

const DEFAULT_LEAD_STATUS_OPTIONS = Object.freeze(
  buildDefaultColoredPicklistOptions('lead_status', DEFAULT_LEAD_STATUS_VALUES)
);

const DEFAULT_CONTACT_STATUS_OPTIONS = Object.freeze(
  buildDefaultColoredPicklistOptions('contact_status', DEFAULT_CONTACT_STATUS_VALUES)
);

function leadStatusVisibilityDependency() {
  return {
    type: 'visibility',
    logic: 'AND',
    conditions: [{ fieldKey: 'sales_type', operator: 'equals', value: 'Lead' }],
  };
}

function contactStatusVisibilityDependency() {
  return {
    type: 'visibility',
    logic: 'AND',
    conditions: [{ fieldKey: 'sales_type', operator: 'equals', value: 'Contact' }],
  };
}

function getLeadStatusModuleField(overrides = {}) {
  return {
    key: 'lead_status',
    label: 'Lead Status',
    dataType: 'Picklist',
    keyField: false,
    required: false,
    options: [...DEFAULT_LEAD_STATUS_OPTIONS.map((opt) => ({ ...opt }))],
    defaultValue: null,
    visibility: { list: true, detail: true },
    owner: 'platform',
    context: 'sales',
    appKey: 'SALES',
    filterable: false,
    filterType: null,
    filterPriority: null,
    dependencies: [leadStatusVisibilityDependency()],
    validations: [],
    lookupSettings: null,
    index: false,
    placeholder: '',
    order: 0,
    ...overrides,
  };
}

function getContactStatusModuleField(overrides = {}) {
  return {
    key: 'contact_status',
    label: 'Contact Status',
    dataType: 'Picklist',
    keyField: false,
    required: false,
    options: [...DEFAULT_CONTACT_STATUS_OPTIONS.map((opt) => ({ ...opt }))],
    defaultValue: null,
    visibility: { list: true, detail: true },
    owner: 'platform',
    context: 'sales',
    appKey: 'SALES',
    filterable: false,
    filterType: null,
    filterPriority: null,
    dependencies: [contactStatusVisibilityDependency()],
    validations: [],
    lookupSettings: null,
    index: false,
    placeholder: '',
    order: 0,
    ...overrides,
  };
}

function getPeopleParticipationStatusModuleFields() {
  return [getLeadStatusModuleField(), getContactStatusModuleField()];
}

/** Canonical People virtual SALES role field (Settings dataType must stay Picklist). */
function getSalesTypeModuleField(overrides = {}) {
  return {
    key: 'sales_type',
    label: 'Sales Type',
    dataType: 'Picklist',
    keyField: false,
    required: false,
    options: ['Lead', 'Contact'],
    defaultValue: null,
    visibility: { list: true, detail: true },
    owner: 'platform',
    context: 'sales',
    isVirtual: true,
    appKey: 'SALES',
    filterable: true,
    filterType: 'multi-select',
    filterPriority: 2,
    dependencies: [],
    validations: [],
    lookupSettings: null,
    index: false,
    placeholder: '',
    order: 0,
    ...overrides,
  };
}

/** Canonical People virtual HELPDESK role field. */
function getHelpdeskRoleModuleField(overrides = {}) {
  return {
    key: 'helpdesk_role',
    label: 'Helpdesk Type',
    dataType: 'Picklist',
    keyField: false,
    required: false,
    options: ['Customer', 'Agent'],
    defaultValue: null,
    visibility: { list: true, detail: true },
    owner: 'platform',
    context: 'helpdesk',
    isVirtual: true,
    appKey: 'HELPDESK',
    filterable: true,
    filterType: 'multi-select',
    filterPriority: 2,
    dependencies: [],
    validations: [],
    lookupSettings: null,
    index: false,
    placeholder: '',
    order: 0,
    ...overrides,
  };
}

function getPeopleVirtualParticipationRoleFields() {
  return [getSalesTypeModuleField(), getHelpdeskRoleModuleField()];
}

function hasConfiguredPicklistOptions(options) {
  return Array.isArray(options) && options.length > 0;
}

/**
 * Ensure sales_type / helpdesk_role exist as Picklist virtual fields.
 * Heals legacy defs that omitted dataType (blank Type in Field Config).
 */
function ensurePeopleVirtualParticipationRoleFields(fields) {
  if (!Array.isArray(fields)) return fields;

  const out = fields.map((f) => ({ ...f }));
  const specs = [
    { canonical: 'sales_type', factory: getSalesTypeModuleField },
    { canonical: 'helpdesk_role', factory: getHelpdeskRoleModuleField },
  ];

  for (const { canonical, factory } of specs) {
    const idx = out.findIndex((f) => fieldKeyCanonical(f?.key) === fieldKeyCanonical(canonical));
    const defaults = factory();

    if (idx === -1) {
      out.push(defaults);
      continue;
    }

    const existing = out[idx];
    out[idx] = {
      ...defaults,
      ...existing,
      key: defaults.key,
      label: existing.label || defaults.label,
      dataType: 'Picklist',
      isVirtual: true,
      appKey: existing.appKey || defaults.appKey,
      context: normalizeParticipationFieldContext(existing).context || defaults.context,
      owner: existing.owner || defaults.owner,
      options: hasConfiguredPicklistOptions(existing.options)
        ? existing.options
        : [...defaults.options],
      visibility: existing.visibility || defaults.visibility,
      filterable: existing.filterable ?? defaults.filterable,
      filterType: existing.filterType || defaults.filterType,
      filterPriority:
        existing.filterPriority != null ? existing.filterPriority : defaults.filterPriority,
    };
  }

  return dedupeFieldsByKey(out);
}

/**
 * Ensure lead_status and contact_status exist as Picklist module fields with defaults.
 * Preserves tenant-configured picklist options when present.
 */
function ensurePeopleParticipationStatusFields(fields) {
  if (!Array.isArray(fields)) return fields;

  const out = fields.map((f) => ({ ...f }));
  const specs = [
    { canonical: 'lead_status', factory: getLeadStatusModuleField },
    { canonical: 'contact_status', factory: getContactStatusModuleField },
  ];

  for (const { canonical, factory } of specs) {
    const idx = out.findIndex((f) => fieldKeyCanonical(f?.key) === fieldKeyCanonical(canonical));
    const defaults = factory();

    if (idx === -1) {
      out.push(defaults);
      continue;
    }

    const existing = out[idx];
    out[idx] = {
      ...defaults,
      ...existing,
      key: defaults.key,
      label: existing.label || defaults.label,
      dataType: 'Picklist',
      appKey: existing.appKey || defaults.appKey,
      context: normalizeParticipationFieldContext(existing).context || defaults.context,
      owner: existing.owner || defaults.owner,
      options: hasConfiguredPicklistOptions(existing.options)
        ? applyDefaultColorsToPicklistOptions(canonical, existing.options)
        : defaults.options.map((opt) => ({ ...opt })),
      dependencies:
        Array.isArray(existing.dependencies) && existing.dependencies.length > 0
          ? existing.dependencies
          : defaults.dependencies,
      visibility: existing.visibility || defaults.visibility,
    };
  }

  return dedupeFieldsByKey(out);
}

module.exports = {
  DEFAULT_LEAD_STATUS_VALUES,
  DEFAULT_CONTACT_STATUS_VALUES,
  DEFAULT_LEAD_STATUS_OPTIONS,
  DEFAULT_CONTACT_STATUS_OPTIONS,
  getLeadStatusModuleField,
  getContactStatusModuleField,
  getPeopleParticipationStatusModuleFields,
  getSalesTypeModuleField,
  getHelpdeskRoleModuleField,
  getPeopleVirtualParticipationRoleFields,
  ensurePeopleVirtualParticipationRoleFields,
  ensurePeopleParticipationStatusFields,
  normalizeParticipationFieldContext,
};
