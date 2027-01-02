#!/usr/bin/env node
'use strict';

/**
 * Merge event data that /api/events wrote to master into dedicated tenant databases.
 *
 *   node scripts/mergeMasterEventsIntoTenantDatabases.js               # dry run
 *   node scripts/mergeMasterEventsIntoTenantDatabases.js --apply
 *   node scripts/mergeMasterEventsIntoTenantDatabases.js --apply --renumber
 *   ... [--orgId <id>]
 *
 * - Master is never modified.
 * - Missing in tenant: inserted with the same _id.
 * - In both: the newer copy wins (ties keep tenant). An overwritten tenant document
 *   is first saved to `event_merge_backups`.
 * - eventId / eventNumber / audit-assignment clashes between different documents are
 *   blockers. --renumber gives a clashing master event a new tenant eventNumber.
 * - Safe to re-run before and right after deploying the route change. Do not run it
 *   later: a record purged from the tenant DB would be copied back from master.
 */

const { isDeepStrictEqual } = require('util');

const BACKUP_COLLECTION = 'event_merge_backups';

// Order matters: events first, so numbering is settled before dependants.
const COLLECTIONS = [
    { name: 'events', unique: [['eventId'], ['eventNumber']] },
    { name: 'eventorders' },
    { name: 'eventtrackings' },
    { name: 'recordactivities', filter: { moduleKey: 'events' } },
    { name: 'auditassignments', unique: [['eventId']] },
    { name: 'auditexecutioncontexts' },
    { name: 'audittimelines' }
];

const FRESHNESS_FIELDS = ['modifiedTime', 'updatedAt', 'deletedAt', 'createdTime', 'createdAt'];

function freshness(doc) {
    return Math.max(0, ...FRESHNESS_FIELDS.map((f) => (doc[f] ? new Date(doc[f]).getTime() : 0)));
}

async function findClash(tenant, doc, unique = [], organizationId) {
    for (const [field] of unique) {
        if (doc[field] == null) continue;
        const query = { [field]: doc[field], _id: { $ne: doc._id } };
        if (field === 'eventNumber') query.organizationId = organizationId;
        if (await tenant.findOne(query, { projection: { _id: 1 } })) return field;
    }
    return null;
}

async function insert(tenant, doc, report) {
    try {
        await tenant.insertOne(doc);
        report.inserted += 1;
    } catch (error) {
        if (error.code !== 11000) throw error;
        report.blocked.push({ _id: String(doc._id), reason: error.message });
    }
}

/**
 * @param {object} options
 * @param {import('mongodb').Db} options.masterDb
 * @param {import('mongodb').Db} options.tenantDb
 * @param {import('mongodb').ObjectId} options.organizationId
 * @param {{ resync: () => Promise<*>, allocate: () => Promise<string|null> }} options.numbering
 *   Tenant-scoped event numbering; only called when applying.
 */
async function mergeOrganizationEvents({ masterDb, tenantDb, organizationId, numbering, apply = false, renumber = false }) {
    const reports = {};

    for (const { name, filter = {}, unique } of COLLECTIONS) {
        const tenant = tenantDb.collection(name);
        const report = { master: 0, inserted: 0, updated: 0, unchanged: 0, keptTenant: 0, renumbered: [], blocked: [] };
        const toRenumber = [];
        reports[name] = report;

        for await (const doc of masterDb.collection(name).find({ organizationId, ...filter })) {
            report.master += 1;
            const existing = await tenant.findOne({ _id: doc._id });

            if (existing) {
                // A differing eventNumber on the same _id comes from an earlier renumber.
                const next = existing.eventNumber ? { ...doc, eventNumber: existing.eventNumber } : doc;
                if (isDeepStrictEqual(next, existing)) {
                    report.unchanged += 1;
                } else if (freshness(doc) <= freshness(existing)) {
                    report.keptTenant += 1;
                } else {
                    if (apply) {
                        await tenantDb.collection(BACKUP_COLLECTION).insertOne({
                            sourceCollection: name,
                            backedUpAt: new Date(),
                            document: existing
                        });
                        await tenant.replaceOne({ _id: doc._id }, next);
                    }
                    report.updated += 1;
                }
                continue;
            }

            const clash = await findClash(tenant, doc, unique, organizationId);
            if (clash === 'eventNumber' && renumber) {
                toRenumber.push(doc);
            } else if (clash) {
                report.blocked.push({ _id: String(doc._id), reason: `duplicate ${clash}: ${doc[clash]}` });
            } else if (apply) {
                await insert(tenant, doc, report);
            } else {
                report.inserted += 1;
            }
        }

        if (name !== 'events') continue;

        // Move the tenant sequence past every copied number, or new events would collide.
        if (apply && (report.inserted || report.updated || toRenumber.length)) {
            await numbering.resync();
        }
        for (const doc of toRenumber) {
            const eventNumber = apply ? await numbering.allocate() : null;
            if (apply && !eventNumber) {
                report.blocked.push({ _id: String(doc._id), reason: 'event numbering is disabled' });
                continue;
            }
            report.renumbered.push({ _id: String(doc._id), from: doc.eventNumber, to: eventNumber });
            if (apply) await insert(tenant, { ...doc, eventNumber }, report);
            else report.inserted += 1;
        }
    }

    return reports;
}

async function main() {
    require('dotenv').config({ path: require('path').join(__dirname, '../.env'), quiet: true });
    const mongoose = require('mongoose');
    const Organization = require('../models/Organization');
    const dbConnectionManager = require('../utils/databaseConnectionManager');
    const { getMongoUris } = require('../lib/mongoConnect');
    const { runWithOrganizationTenantContext } = require('../utils/runWithOrganizationTenant');
    const numberingService = require('../services/moduleNumberingService');

    const args = process.argv.slice(2);
    const apply = args.includes('--apply');
    const renumber = args.includes('--renumber');
    const orgIdIndex = args.indexOf('--orgId');

    await mongoose.connect(getMongoUris().masterUri); // same master as server.js
    await dbConnectionManager.initializeMasterConnection();
    const masterDb = mongoose.connection.db;

    const filter = { 'database.initialized': true, 'database.name': { $nin: [null, ''] } };
    if (orgIdIndex !== -1) filter._id = new mongoose.Types.ObjectId(args[orgIdIndex + 1]);
    const orgs = await Organization.find(filter).select('_id database.name').lean();

    console.log(`Master: ${masterDb.databaseName} | ${apply ? 'APPLY' : 'DRY RUN'} | tenants: ${orgs.length}`);
    let blocked = 0;

    for (const org of orgs) {
        if (org.database.name === masterDb.databaseName) continue;
        const connection = await dbConnectionManager.getOrganizationConnection(org.database.name);
        const inTenant = (fn) => runWithOrganizationTenantContext(org._id, fn);
        const reports = await mergeOrganizationEvents({
            masterDb,
            tenantDb: connection.db,
            organizationId: org._id,
            apply,
            renumber,
            numbering: {
                resync: () => inTenant(() => numberingService.resyncFromExistingRecords(org._id, 'events')),
                allocate: () => inTenant(async () => (
                    (await numberingService.allocate({ organizationId: org._id, moduleKey: 'events' }))?.recordId || null
                ))
            }
        });

        console.log(`\n${org.database.name} (${org._id})`);
        for (const [name, r] of Object.entries(reports)) {
            if (!r.master) continue;
            console.log(`  ${name}: master=${r.master} insert=${r.inserted} update=${r.updated} same=${r.unchanged} keptTenant=${r.keptTenant} blocked=${r.blocked.length}`);
            r.renumbered.forEach((item) => console.log(`    renumber ${item._id}: ${item.from} -> ${item.to || '(on apply)'}`));
            r.blocked.forEach((item) => console.log(`    BLOCKED ${item._id}: ${item.reason}`));
            blocked += r.blocked.length;
        }
    }

    await mongoose.disconnect();
    await Promise.all([...dbConnectionManager.organizationConnections.values()].map((c) => c.close()));
    if (blocked) {
        console.error(`\n${blocked} record(s) blocked; resolve before deploying the route change.`);
        process.exitCode = 1;
    }
}

if (require.main === module) {
    main().catch((error) => {
        console.error(error);
        process.exit(1);
    });
}

module.exports = { mergeOrganizationEvents, BACKUP_COLLECTION };
