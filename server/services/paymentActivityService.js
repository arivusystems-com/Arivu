const { logRecordActivity } = require('../utils/recordActivityLogger');

async function writePaymentActivity({
  organizationId,
  paymentId,
  userId,
  action,
  message = '',
  details = {}
}) {
  await logRecordActivity({
    organizationId,
    moduleKey: 'payments',
    recordId: paymentId,
    actorId: userId || null,
    action: action || 'updated',
    message,
    details
  });
}

module.exports = {
  writePaymentActivity
};
