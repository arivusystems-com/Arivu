#!/usr/bin/env node

/**
 * READ-ONLY audit: relationship definitions that are not defined in code
 * (so were likely created from a tenant's module settings), and which tenants use them.
 *
 * RelationshipDefinition has no owner field, so ownership is inferred from
 * tenant module settings and relationship instances.
 *
 * Usage:
 *   node server/scripts/auditRelationshipDefinitionOwnership.js [--json]
 *
 * Uses native collections with find/aggregate only: no writes, no index builds.
 * Exits 1 if any tenant database could not be read (report is then incomplete).
 */

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });
require('dotenv').config({ path: path.join(__dirname, '../../.env') });
const mongoose = require('mongoose');

// Written by seedControlPlaneFromExisting.js (not exported).
const CONTROL_PLANE_KEYS = ['control.demo_to_instance'];

function getCodeDefinedKeys() {
  const { RELATIONSHIP_DEFINITIONS } = require('./seedPlatformRelationships');
  const { PLATFORM_QUOTE_RELATIONSHIP_DEFINITIONS } = require('../constants/defaultQuoteRelationships');
  const { ALL_DOCUMENT_RELATIONSHIP_KEYS } = require('../constants/defaultDocumentRelationships');
  const taskRelationships = require('../constants/defaultTaskRelationships');
  const { PLATFORM_ITEM_RELATIONSHIP_DEFINITIONS } = require('../constants/defaultItemRelationships');

  const definitions = [
    ...RELATIONSHIP_DEFINITIONS,
    ...PLATFORM_QUOTE_RELATIONSHIP_DEFINITIONS,
    ...taskRelationships,
    ...PLATFORM_ITEM_RELATIONSHIP_DEFINITIONS
  ];
  return new Set(
    [...definitions.map((d) => d.relationshipKey), ...ALL_DOCUMENT_RELATIONSHIP_KEYS, ...CONTROL_PLANE_KEYS]
      .map(normalizeKey)
  );
}

function normalizeKey(key) {
  return String(key || '').trim().toLowerCase();
}

function suggestAction(tenantCount, complete) {
  if (tenantCount > 1) return 'COPY_PER_TENANT';
  if (!complete) return 'UNKNOWN_INCOMPLETE_SCAN';
  return tenantCount === 1 ? 'ASSIGN_TO_TENANT' : 'DISABLE';
}

/**
 * @param {object} masterDb native Db for the master database
 * @param {(name: string) => object} getDb returns a native Db on the same cluster
 * @param {Set<string>} codeKeys relationship keys defined in code
 */
async function runAudit(masterDb, getDb, codeKeys) {
  const definitions = await masterDb.collection('relationshipdefinitions').find({}).toArray();
  const candidates = new Map();
  for (const def of definitions) {
    const key = normalizeKey(def.relationshipKey);
    if (!key || def.organizationId || codeKeys.has(key)) continue;
    candidates.set(key, { def, usage: new Map(), disabledFor: new Set(), inPlatformModules: new Set() });
  }

  const errors = [];
  const addUsage = (key, tenantId, source) => {
    const entry = candidates.get(key);
    if (!entry || !tenantId) return;
    const id = String(tenantId);
    if (!entry.usage.has(id)) entry.usage.set(id, { moduleSettings: false, links: 0 });
    const usage = entry.usage.get(id);
    if (source.links) usage.links += source.links;
    else usage.moduleSettings = true;
  };

  async function scan(db) {
    const modules = await db
      .collection('moduledefinitions')
      .find({ 'relationships.0': { $exists: true } }, { projection: { organizationId: 1, key: 1, moduleKey: 1, relationships: 1 } })
      .toArray();
    for (const mod of modules) {
      for (const row of mod.relationships || []) {
        const key = normalizeKey(row?.relationshipKey);
        if (!candidates.has(key)) continue;
        if (mod.organizationId) addUsage(key, mod.organizationId, {});
        else candidates.get(key).inPlatformModules.add(mod.moduleKey || mod.key);
      }
    }

    const links = await db
      .collection('relationshipinstances')
      .aggregate([
        { $match: { relationshipKey: { $in: [...candidates.keys()] } } },
        { $group: { _id: { key: '$relationshipKey', org: '$organizationId' }, links: { $sum: 1 } } }
      ])
      .toArray();
    for (const row of links) addUsage(normalizeKey(row._id.key), row._id.org, { links: row.links });

    const overrides = await db.collection('tenantrelationshipconfigurations').find({ enabled: false }).toArray();
    for (const row of overrides) {
      candidates.get(normalizeKey(row.relationshipKey))?.disabledFor.add(String(row.organizationId));
    }
  }

  const organizations = await masterDb
    .collection('organizations')
    .find({}, { projection: { name: 1, 'database.name': 1 } })
    .toArray();
  const orgById = new Map(organizations.map((org) => [String(org._id), org]));
  const tenantDbNames = [...new Set(organizations.map((org) => org.database?.name).filter(Boolean))];

  if (candidates.size > 0) {
    await scan(masterDb);
    for (const dbName of tenantDbNames) {
      try {
        await scan(getDb(dbName));
      } catch (error) {
        errors.push({ database: dbName, message: error.message });
      }
    }
  }

  const complete = errors.length === 0;
  return {
    totalDefinitions: definitions.length,
    tenantDatabasesScanned: candidates.size > 0 ? tenantDbNames.length - errors.length : 0,
    errors,
    candidates: [...candidates.entries()].map(([key, entry]) => ({
      relationshipKey: key,
      source: `${entry.def.source?.appKey}.${entry.def.source?.moduleKey}`,
      target: `${entry.def.target?.appKey}.${entry.def.target?.moduleKey}`,
      enabled: entry.def.enabled !== false,
      createdBy: entry.def.createdBy || null,
      createdAt: entry.def.createdAt || null,
      suggestedAction: suggestAction(entry.usage.size, complete),
      tenants: [...entry.usage.entries()].map(([organizationId, usage]) => ({
        organizationId,
        name: orgById.get(organizationId)?.name || null,
        ...usage
      })),
      disabledFor: [...entry.disabledFor],
      inPlatformModules: [...entry.inPlatformModules]
    }))
  };
}

function printReport(report) {
  console.log(`Definitions: ${report.totalDefinitions}`);
  console.log(`Not defined in code: ${report.candidates.length}`);
  console.log(`Tenant databases scanned: ${report.tenantDatabasesScanned}`);
  for (const item of report.candidates) {
    console.log(`\n${item.relationshipKey}  ${item.source} -> ${item.target}${item.enabled ? '' : '  (disabled)'}`);
    console.log(`  createdBy=${item.createdBy || 'none'}  action=${item.suggestedAction}`);
    for (const tenant of item.tenants) {
      console.log(
        `  tenant ${tenant.name || '?'} (${tenant.organizationId}): settings=${tenant.moduleSettings} links=${tenant.links}`
      );
    }
    if (item.inPlatformModules.length) {
      console.log(`  ! referenced by platform module settings: ${item.inPlatformModules.join(', ')}`);
    }
    if (item.disabledFor.length) console.log(`  disabled for: ${item.disabledFor.join(', ')}`);
  }
  for (const error of report.errors) console.error(`\n[${error.database}] ${error.message}`);
}

async function main() {
  const { getMongoUris } = require('../lib/mongoConnect');
  const codeKeys = getCodeDefinedKeys();
  const connection = await mongoose
    .createConnection(getMongoUris().masterUri, { autoIndex: false, autoCreate: false })
    .asPromise();
  try {
    // Host and database only: the URI may hold credentials.
    console.error(`Reading ${connection.host}/${connection.name}`);
    const report = await runAudit(connection.db, (name) => connection.useDb(name).db, codeKeys);
    if (process.argv.includes('--json')) console.log(JSON.stringify(report, null, 2));
    else printReport(report);
    if (report.errors.length) process.exitCode = 1;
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

module.exports = { runAudit, getCodeDefinedKeys };
