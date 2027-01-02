#!/usr/bin/env node

/**
 * Replace the global unique index on relationshipKey with a per-tenant one.
 * Without this, two tenants cannot define the same key.
 *
 * Usage (dry run by default):
 *   node server/scripts/migrateRelationshipDefinitionIndex.js [--apply]
 */

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });
require('dotenv').config({ path: path.join(__dirname, '../../.env') });
const mongoose = require('mongoose');

const OLD_INDEX = 'relationshipKey_1';

async function migrateIndex(collection, apply) {
  const hasOld = (await collection.indexes()).some((index) => index.name === OLD_INDEX);
  if (apply) {
    // New index first, so keys stay unique throughout.
    await collection.createIndex({ organizationId: 1, relationshipKey: 1 }, { unique: true });
    if (hasOld) await collection.dropIndex(OLD_INDEX);
  }
  return hasOld;
}

async function main() {
  const apply = process.argv.includes('--apply');
  const { getMongoUris } = require('../lib/mongoConnect');
  const connection = await mongoose
    .createConnection(getMongoUris().masterUri, { autoIndex: false, autoCreate: false })
    .asPromise();
  try {
    console.log(`${apply ? 'APPLY' : 'DRY RUN'} on ${connection.host}/${connection.name}`);
    const hadOld = await migrateIndex(connection.db.collection('relationshipdefinitions'), apply);
    if (!hadOld) console.log(`${OLD_INDEX} is not present.`);
    else console.log(apply ? `Dropped ${OLD_INDEX}.` : `Would drop ${OLD_INDEX}. Re-run with --apply.`);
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

module.exports = { migrateIndex };
