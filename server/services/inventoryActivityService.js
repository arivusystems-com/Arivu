/**
 * INV0 — Inventory activity audit mirror.
 */

const { logRecordActivity } = require('../utils/recordActivityLogger');

async function writeInventoryActivity({
  organizationId,
  moduleKey = 'inventory',
  recordId,
  userId,
  action,
  message = '',
  details = {}
}) {
  await logRecordActivity({
    organizationId,
    moduleKey,
    recordId: recordId,
    actorId: userId || null,
    action: action || 'updated',
    message,
    details
  });
}

module.exports = {
  writeInventoryActivity
};
