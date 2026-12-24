const { logRecordActivity } = require('../utils/recordActivityLogger');

async function writeInvoiceActivity({
  organizationId,
  invoiceId,
  userId,
  action,
  message = '',
  details = {}
}) {
  await logRecordActivity({
    organizationId,
    moduleKey: 'invoices',
    recordId: invoiceId,
    actorId: userId || null,
    action: action || 'updated',
    message,
    details
  });
}

module.exports = {
  writeInvoiceActivity
};
