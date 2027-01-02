#!/usr/bin/env node

/**
 * Give an owner to admin-created relationship definitions that have none.
 *
 *   one tenant uses it  -> that tenant owns it
 *   several use it      -> each gets its own copy
 *   nobody uses it      -> disabled (never deleted)
 *
 * Run migrateRelationshipDefinitionIndex.js --apply first.
 *
 * Usage (dry run by default, writes nothing):
 *   node server/scripts/assignRelationshipDefinitionOwners.js [--apply] [--skip=key1,key2]
 */

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });
require('dotenv').config({ path: path.join(__dirname, '../../.env') });
const mongoose = require('mongoose');
const { runAudit, getCodeDefinedKeys } = require('./auditRelationshipDefinitionOwnership');

/** Turns an audit report into writes. Rows needing a human decision are listed, not changed. */
function planChanges(report, skip = new Set()) {
  return report.candidates
    .filter((item) => item.enabled)
    .map((item) => {
      const tenantIds = item.tenants.map((tenant) => tenant.organizationId);
      let action = item.suggestedAction;
      if (skip.has(item.relationshipKey)) action = 'SKIPPED';
      else if (item.inPlatformModules.length) action = 'REVIEW_PLATFORM_REFERENCE';
      else if (tenantIds.some((id) => !mongoose.isValidObjectId(id))) action = 'REVIEW_BAD_TENANT_ID';
      return { relationshipKey: item.relationshipKey, action, tenantIds };
    });
}

async function applyChange(collection, change) {
  const filter = { relationshipKey: change.relationshipKey, organizationId: null };
  if (change.action === 'DISABLE') {
    await collection.updateOne(filter, { $set: { enabled: false, updatedAt: new Date() } });
    return;
  }
  if (change.action !== 'ASSIGN_TO_TENANT' && change.action !== 'COPY_PER_TENANT') return;

  const original = await collection.findOne(filter);
  if (!original) return;
  const [first, ...rest] = change.tenantIds.map((id) => new mongoose.Types.ObjectId(id));
  const { _id, ...fields } = original;
  // Copies first: if this stops part way, the original is still ownerless and a re-run finishes the job.
  for (const organizationId of rest) {
    // eslint-disable-next-line no-await-in-loop
    await collection.updateOne(
      { organizationId, relationshipKey: change.relationshipKey },
      { $setOnInsert: { ...fields, organizationId, updatedAt: new Date() } },
      { upsert: true }
    );
  }
  await collection.updateOne({ _id }, { $set: { organizationId: first, updatedAt: new Date() } });
}

async function assignOwners(masterDb, getDb, codeKeys, { apply = false, skip = new Set() } = {}) {
  const collection = masterDb.collection('relationshipdefinitions');
  const report = await runAudit(masterDb, getDb, codeKeys);
  const changes = planChanges(report, skip);

  if (apply) {
    if (report.errors.length) throw new Error('A tenant database could not be read. Nothing was changed.');
    if ((await collection.indexes()).some((index) => index.name === 'relationshipKey_1')) {
      throw new Error('Run migrateRelationshipDefinitionIndex.js --apply first. Nothing was changed.');
    }
    for (const change of changes) {
      // eslint-disable-next-line no-await-in-loop
      await applyChange(collection, change);
    }
  }
  return { changes, errors: report.errors };
}

async function main() {
  const apply = process.argv.includes('--apply');
  const skipArg = process.argv.find((arg) => arg.startsWith('--skip='));
  const skip = new Set((skipArg?.slice('--skip='.length) || '').toLowerCase().split(',').filter(Boolean));
  const { getMongoUris } = require('../lib/mongoConnect');
  const codeKeys = getCodeDefinedKeys();
  const connection = await mongoose
    .createConnection(getMongoUris().masterUri, { autoIndex: false, autoCreate: false })
    .asPromise();
  try {
    console.log(`${apply ? 'APPLY' : 'DRY RUN'} on ${connection.host}/${connection.name}`);
    const { changes, errors } = await assignOwners(
      connection.db, (name) => connection.useDb(name).db, codeKeys, { apply, skip }
    );
    if (!changes.length) console.log('No ownerless admin-created definitions.');
    for (const change of changes) {
      console.log(`${change.relationshipKey}: ${change.action} ${change.tenantIds.join(', ')}`);
    }
    errors.forEach((error) => console.error(`[${error.database}] ${error.message}`));
    if (apply) console.log('Done. Restart the server to reload its cache.');
    else console.log('Nothing written. Re-run with --apply to persist.');
    if (errors.length) process.exitCode = 1;
  } finally {
    await connection.close();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}

module.exports = { assignOwners, planChanges };
