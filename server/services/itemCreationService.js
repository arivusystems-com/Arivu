const Item = require('../models/Item');
const {
  CATALOG_LIFECYCLE_DEFAULT,
  CATALOG_LIFECYCLE_STATES,
  inferLifecycleStateFromLegacyStatus,
  isCatalogLifecycleState,
  syncLegacyItemStatusFromLifecycle,
} = require('../constants/catalogLifecycle');
const { applyCatalogFieldsToPayload } = require('./catalogItemIntegration');
const { applyVariantWriteAfterItemSave } = require('./catalogVariantWriteService');
const { stripClientSource, assignResolvedSource } = require('./sourceResolver');
const { extractCustomFields } = require('../utils/customFieldsExtractor');

/**
 * Validate and normalize an item create request. Shared by the Items API and CSV import.
 * Duplicate policy is the caller's concern.
 * @returns {Promise<{ payload: object, standardPayload: object } | { error: { status: number, message: string, details?: unknown } }>}
 */
async function prepareItemCreate({ organizationId, userId, input, source }) {
  const body = { ...input };
  stripClientSource(body);
  const { standardPayload, customFieldsSet } = extractCustomFields(body, Item);

  const payload = {
    ...standardPayload,
    organizationId,
    createdBy: userId,
    modifiedBy: userId,
    assignedTo: standardPayload.assignedTo || userId,
    ...(Object.keys(customFieldsSet).length > 0 && { customFields: customFieldsSet }),
  };
  assignResolvedSource(payload, source);

  // Item Code is system-generated via Module Numbering — never accept client value
  delete payload.item_code;
  delete payload.item_id;

  if (!payload.item_name || !String(payload.item_name).trim()) {
    return { error: { status: 400, message: 'Item name is required' } };
  }
  if (!payload.assignedTo) {
    return { error: { status: 400, message: 'Assigned To is required' } };
  }
  payload.item_name = String(payload.item_name).trim();

  if (!payload.lifecycle_state) {
    payload.lifecycle_state = payload.status === 'Inactive'
      ? inferLifecycleStateFromLegacyStatus('Inactive', null)
      : CATALOG_LIFECYCLE_DEFAULT;
  }
  if (!isCatalogLifecycleState(payload.lifecycle_state)) {
    return {
      error: {
        status: 400,
        message: `Invalid lifecycle_state. Allowed: ${CATALOG_LIFECYCLE_STATES.join(', ')}`,
      },
    };
  }
  payload.status = syncLegacyItemStatusFromLifecycle(payload.lifecycle_state) || 'Active';
  if (!payload.item_type) {
    payload.item_type = 'Product';
  }

  const catalogResult = await applyCatalogFieldsToPayload(payload, organizationId);
  if (catalogResult.error) {
    return { error: catalogResult.error };
  }
  const prepared = { ...payload, ...catalogResult.payload };
  delete prepared.item_code;
  delete prepared.item_id;

  return { payload: prepared, standardPayload };
}

/**
 * Persist a prepared item and its default variant (pricing lives on ItemVariant).
 * @returns {Promise<import('mongoose').Document>}
 */
async function persistNewItem({ payload, standardPayload, userId }) {
  const item = await Item.create(payload);
  await applyVariantWriteAfterItemSave({ item, userId, rawPayload: standardPayload });
  return item;
}

module.exports = {
  prepareItemCreate,
  persistNewItem,
};
