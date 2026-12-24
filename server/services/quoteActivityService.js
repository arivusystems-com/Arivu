const { logRecordActivity } = require('../utils/recordActivityLogger');

async function writeQuoteActivity({
  organizationId,
  quoteId,
  userId,
  action,
  message = '',
  details = {}
}) {
  const mergedDetails = { ...(details || {}) };
  if (!userId && !mergedDetails.actorLabel) {
    mergedDetails.actorLabel = 'customer';
  }
  await logRecordActivity({
    organizationId,
    moduleKey: 'quotes',
    recordId: quoteId,
    actorId: userId || null,
    action: action || 'updated',
    message,
    details: mergedDetails
  });
}

module.exports = {
  writeQuoteActivity
};
