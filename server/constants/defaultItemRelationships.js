const RelationshipDefinition = require('../models/RelationshipDefinition');

const PLATFORM_ITEM_RELATIONSHIP_DEFINITIONS = [
  {
    relationshipKey: 'item_vendor',
    source: { appKey: 'platform', moduleKey: 'items' },
    target: { appKey: 'sales', moduleKey: 'organizations' },
    cardinality: 'MANY_TO_ONE',
    ownership: 'TARGET',
    required: false,
    cascade: { onDelete: 'DETACH' },
    ui: {
      source: { showAs: 'TAB', label: 'Vendor' },
      target: { showAs: 'TAB', label: 'Items (as Vendor)' },
      picker: { enabled: true, searchable: true }
    },
    automation: { allowed: true },
    enabled: true
  },
  {
    relationshipKey: 'item_deals',
    source: { appKey: 'platform', moduleKey: 'items' },
    target: { appKey: 'sales', moduleKey: 'deals' },
    cardinality: 'MANY_TO_MANY',
    ownership: 'SOURCE',
    required: false,
    cascade: { onDelete: 'DETACH' },
    ui: {
      source: { showAs: 'TAB', label: 'Linked Deals' },
      target: { showAs: 'TAB', label: 'Linked Items' },
      picker: { enabled: true, searchable: true }
    },
    automation: { allowed: true },
    enabled: true
  },
  {
    relationshipKey: 'item_people',
    source: { appKey: 'platform', moduleKey: 'items' },
    target: { appKey: 'sales', moduleKey: 'people' },
    cardinality: 'MANY_TO_MANY',
    ownership: 'SOURCE',
    required: false,
    cascade: { onDelete: 'DETACH' },
    ui: {
      source: { showAs: 'TAB', label: 'Linked Contacts' },
      target: { showAs: 'TAB', label: 'Linked Items' },
      picker: { enabled: true, searchable: true }
    },
    automation: { allowed: true },
    enabled: true
  },
  {
    relationshipKey: 'item_forms',
    source: { appKey: 'platform', moduleKey: 'items' },
    target: { appKey: 'platform', moduleKey: 'forms' },
    cardinality: 'MANY_TO_MANY',
    ownership: 'SOURCE',
    required: false,
    cascade: { onDelete: 'DETACH' },
    ui: {
      source: { showAs: 'TAB', label: 'Linked Forms' },
      target: { showAs: 'TAB', label: 'Linked Items' },
      picker: { enabled: true, searchable: true }
    },
    automation: { allowed: true },
    enabled: true
  }
];

/** Idempotent upsert of the platform Items relationship definitions. */
async function ensureItemsRelationshipDefinitions(Model = RelationshipDefinition) {
  for (const def of PLATFORM_ITEM_RELATIONSHIP_DEFINITIONS) {
    // eslint-disable-next-line no-await-in-loop
    await Model.updateOne(
      { relationshipKey: def.relationshipKey },
      { $set: { ...def, status: 'ACTIVE' }, $setOnInsert: { createdBy: 'system' } },
      { upsert: true }
    );
  }
}

module.exports = {
  PLATFORM_ITEM_RELATIONSHIP_DEFINITIONS,
  ensureItemsRelationshipDefinitions
};
