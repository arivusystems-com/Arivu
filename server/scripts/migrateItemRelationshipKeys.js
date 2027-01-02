#!/usr/bin/env node

/**
 * Replace auto-generated `items_*` relationship keys with the built-in `item_*` keys.
 *
 * Repoints module settings, linked records and tenant overrides in every database,
 * then disables (never deletes) the generated definitions.
 *
 * Usage (dry run by default, writes nothing):
 *   node server/scripts/migrateItemRelationshipKeys.js
 *   node server/scripts/migrateItemRelationshipKeys.js --apply
 */

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });
require('dotenv').config({ path: path.join(__dirname, '../../.env') });
const mongoose = require('mongoose');
const {
  PLATFORM_ITEM_RELATIONSHIP_DEFINITIONS,
  ensureItemsRelationshipDefinitions
} = require('../constants/defaultItemRelationships');

const KEY_MAP = {
  items_organizations: 'item_vendor',
  items_deals: 'item_deals',
  items_people: 'item_people',
  items_forms: 'item_forms'
};

const normalizeKey = (key) => String(key || '').trim().toLowerCase();

/** Only generated rows: same modules as the built-in definition, and no creator recorded. */
async function findGeneratedKeys(masterDb) {
  const rows = await masterDb
    .collection('relationshipdefinitions')
    .find({ relationshipKey: { $in: Object.keys(KEY_MAP) } })
    .toArray();
  return rows
    .filter((row) => {
      const builtIn = PLATFORM_ITEM_RELATIONSHIP_DEFINITIONS.find(
        (def) => def.relationshipKey === KEY_MAP[row.relationshipKey]
      );
      return !row.createdBy
        && row.source?.moduleKey === builtIn.source.moduleKey
        && row.target?.moduleKey === builtIn.target.moduleKey;
    })
    .map((row) => row.relationshipKey);
}

/** Returns null when nothing changes. A row already on the built-in key wins over the generated one. */
function repointRows(relationships, keys) {
  const rows = Array.isArray(relationships) ? relationships : [];
  if (!rows.some((row) => keys.includes(normalizeKey(row?.relationshipKey)))) return null;
  const taken = new Set(rows.map((row) => normalizeKey(row?.relationshipKey)));
  const next = [];
  for (const row of rows) {
    const key = normalizeKey(row?.relationshipKey);
    if (!keys.includes(key)) {
      next.push(row);
    } else if (!taken.has(KEY_MAP[key])) {
      taken.add(KEY_MAP[key]);
      next.push({ ...row, relationshipKey: KEY_MAP[key] });
    }
  }
  return next;
}

async function migrateDatabase(db, keys, apply) {
  const stats = { modules: 0, links: 0, overrides: 0, conflicts: 0 };

  const modules = db.collection('moduledefinitions');
  const moduleDocs = await modules.find({ 'relationships.relationshipKey': { $in: keys } }).toArray();
  for (const doc of moduleDocs) {
    const relationships = repointRows(doc.relationships, keys);
    if (!relationships) continue;
    stats.modules += 1;
    if (apply) await modules.updateOne({ _id: doc._id }, { $set: { relationships } });
  }

  // Row by row: a unique index rejects a rename when the built-in row already exists.
  for (const [collectionName, stat] of [['relationshipinstances', 'links'], ['tenantrelationshipconfigurations', 'overrides']]) {
    const collection = db.collection(collectionName);
    const docs = await collection.find({ relationshipKey: { $in: keys } }).toArray();
    for (const doc of docs) {
      if (apply) {
        try {
          await collection.updateOne({ _id: doc._id }, { $set: { relationshipKey: KEY_MAP[doc.relationshipKey] } });
        } catch (error) {
          if (error.code !== 11000) throw error;
          stats.conflicts += 1;
          continue;
        }
      }
      stats[stat] += 1;
    }
  }

  return stats;
}

async function runMigration(masterDb, getDb, { apply, ensureDefinitions }) {
  const keys = await findGeneratedKeys(masterDb);
  const report = { keys, databases: [], errors: [], disabled: 0 };
  if (keys.length === 0) return report;

  if (apply) await ensureDefinitions();

  const organizations = await masterDb
    .collection('organizations')
    .find({}, { projection: { 'database.name': 1 } })
    .toArray();
  const names = [...new Set(organizations.map((org) => org.database?.name).filter(Boolean))];

  for (const name of [null, ...names]) {
    const label = name || 'master';
    try {
      const stats = await migrateDatabase(name ? getDb(name) : masterDb, keys, apply);
      report.databases.push({ database: label, ...stats });
    } catch (error) {
      report.errors.push({ database: label, message: error.message });
    }
  }

  // Disabling with anything left behind would hide existing links.
  const clean = report.errors.length === 0 && report.databases.every((db) => db.conflicts === 0);
  if (apply && clean) {
    const result = await masterDb
      .collection('relationshipdefinitions')
      .updateMany({ relationshipKey: { $in: keys } }, { $set: { enabled: false, updatedAt: new Date() } });
    report.disabled = result.modifiedCount;
  }
  return report;
}

async function main() {
  const apply = process.argv.includes('--apply');
  const { getMongoUris } = require('../lib/mongoConnect');
  const RelationshipDefinition = require('../models/RelationshipDefinition');
  const connection = await mongoose
    .createConnection(getMongoUris().masterUri, { autoIndex: false, autoCreate: false })
    .asPromise();
  try {
    console.log(`${apply ? 'APPLY' : 'DRY RUN'} on ${connection.host}/${connection.name}`);
    const report = await runMigration(connection.db, (name) => connection.useDb(name).db, {
      apply,
      ensureDefinitions: () => ensureItemsRelationshipDefinitions(
        connection.model('RelationshipDefinition', RelationshipDefinition.schema)
      )
    });
    console.log(`Generated keys: ${report.keys.join(', ') || 'none'}`);
    console.table(report.databases);
    report.errors.forEach((error) => console.error(`[${error.database}] ${error.message}`));
    if (apply) console.log(`Definitions disabled: ${report.disabled}. Restart the server to reload its cache.`);
    else console.log('Nothing written. Re-run with --apply to persist.');
    if (report.errors.length || report.databases.some((db) => db.conflicts)) process.exitCode = 1;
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

module.exports = { runMigration, repointRows };
