const { logRecordActivity } = require('../utils/recordActivityLogger');

async function writeSalesOrderActivity({
  organizationId,
  salesOrderId,
  userId,
  action,
  message = '',
  details = {}
}) {
  await logRecordActivity({
    organizationId,
    moduleKey: 'sales_orders',
    recordId: salesOrderId,
    actorId: userId || null,
    action: action || 'updated',
    message,
    details
  });
}

module.exports = {
  writeSalesOrderActivity
};
