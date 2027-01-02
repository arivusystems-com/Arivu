const mongoose = require('mongoose');
const { findByType } = require('./taskRelatedRegistry');

const MODELS = {
  People: require('../models/People'),
  Deal: require('../models/Deal'),
  Organization: require('../models/Organization'),
  Case: require('../models/Case'),
  Event: require('../models/Event'),
  Form: require('../models/Form'),
  Quote: require('../models/Quote'),
  Item: require('../models/Item'),
  CustomModuleRecord: require('../models/CustomModuleRecord')
};

const idOf = (value) => (value && typeof value === 'object' && value._id ? value._id : value);

/** Sets relatedTo.name on each task so lists can show the related record. */
async function populateTaskRelatedNames(tasks, organizationId) {
  if (!tasks?.length) return;
  const names = new Map();

  const types = new Set(tasks.map((task) => task?.relatedTo?.type).filter(Boolean));
  for (const type of types) {
    // eslint-disable-next-line no-await-in-loop
    const entry = await findByType(organizationId, type);
    const Model = entry && MODELS[entry.model];
    if (!Model) continue;
    const ids = [...new Set(
      tasks
        .filter((task) => task?.relatedTo?.type === entry.type && task.relatedTo.id)
        .map((task) => String(idOf(task.relatedTo.id)))
    )].filter((id) => mongoose.isValidObjectId(id));
    if (!ids.length) continue;

    const query = { _id: { $in: ids } };
    // Non-built-in types are scoped to the tenant so a foreign ID never reveals a name.
    if (!entry.builtIn) {
      if (!organizationId) continue;
      query.organizationId = organizationId;
    }
    // All custom modules share one collection.
    if (entry.custom) query.moduleKey = entry.moduleKey;
    // eslint-disable-next-line no-await-in-loop
    const docs = await Model.find(query).select([...entry.displayFields, ...(entry.custom ? ['recordNumber'] : [])].join(' ')).lean();
    for (const doc of docs) {
      const name = entry.displayFields.map((field) => doc[field]).filter(Boolean).join(' ').trim()
        || doc.name || doc.title || doc.recordNumber;
      if (name) names.set(String(doc._id), name);
    }
  }

  for (const task of tasks) {
    const rt = task?.relatedTo;
    if (!rt?.id || rt.type === 'none') continue;
    const name = names.get(String(idOf(rt.id)));
    if (name) task.relatedTo = { type: rt.type, id: rt.id, name };
  }
}

module.exports = { populateTaskRelatedNames };
