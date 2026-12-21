const mongoose = require('mongoose');
const { appendFieldChangeLogs } = require('../utils/recordActivityLogger');

/**
 * Logs field changes to RecordActivity for record update routes whose handlers
 * do not write activity themselves. Logging failures never affect the response.
 * @param {string} moduleKey
 * @param {() => import('mongoose').Model} getModel
 */
function logRecordUpdateActivity(moduleKey, getModel) {
  return async (req, res, next) => {
    const recordId = req.params.id;
    const organizationId = req.user?.organizationId;
    const changedKeys = Object.keys(req.body || {});
    if (!organizationId || !mongoose.Types.ObjectId.isValid(recordId) || changedKeys.length === 0) {
      return next();
    }

    let previous = null;
    try {
      previous = await getModel().findOne({ _id: recordId, organizationId }).lean();
    } catch (err) {
      console.warn(`[recordUpdateActivity] ${moduleKey} snapshot failed:`, err?.message || err);
    }
    if (!previous) return next();

    const originalJson = res.json.bind(res);
    res.json = (body) => {
      if (res.statusCode >= 400 || body?.success === false) return originalJson(body);
      getModel().findOne({ _id: recordId, organizationId }).lean()
        .then((updated) => updated && appendFieldChangeLogs({
          organizationId,
          moduleKey,
          recordId,
          authorId: req.user._id,
          previous,
          updated,
          updateDataKeys: changedKeys
        }))
        .catch((err) => console.warn(`[recordUpdateActivity] ${moduleKey} log failed:`, err?.message || err))
        .finally(() => originalJson(body));
      return res;
    };
    return next();
  };
}

module.exports = { logRecordUpdateActivity };
