#!/usr/bin/env node

/**
 * Create the missing record link for tasks that already have "Related To" set.
 *
 * Usage (dry run by default, writes nothing):
 *   node server/scripts/backfillTaskRelatedLinks.js [--apply]
 */

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });
require('dotenv').config({ path: path.join(__dirname, '../../.env') });
const mongoose = require('mongoose');

mongoose.set('autoIndex', false);
mongoose.set('autoCreate', false);

async function backfill({ apply }) {
  const Organization = require('../models/Organization');
  const Task = require('../models/Task');
  const { ensureLink } = require('../services/taskRelatedLinkSync');
  const { runWithOrganizationTenantContext } = require('../utils/runWithOrganizationTenant');

  const totals = { created: 0, exists: 0, not_configured: 0, record_not_found: 0, none: 0 };
  const organizations = await Organization.find().select('_id').lean();
  for (const { _id: organizationId } of organizations) {
    // eslint-disable-next-line no-await-in-loop
    await runWithOrganizationTenantContext(organizationId, async () => {
      const cursor = Task.find({ organizationId, deletedAt: null, 'relatedTo.type': { $nin: [null, 'none'] } })
        .select('relatedTo createdBy assignedBy assignedTo')
        .lean()
        .cursor();
      for await (const task of cursor) {
        const result = await ensureLink({
          organizationId,
          taskId: task._id,
          relatedTo: task.relatedTo,
          userId: task.createdBy || task.assignedBy || task.assignedTo,
          dryRun: !apply
        });
        totals[result] += 1;
      }
    });
  }
  return totals;
}

async function main() {
  const apply = process.argv.includes('--apply');
  const { getMongoUris } = require('../lib/mongoConnect');
  await mongoose.connect(getMongoUris().masterUri);
  try {
    console.log(`${apply ? 'APPLY' : 'DRY RUN'} on ${mongoose.connection.host}/${mongoose.connection.name}`);
    const totals = await backfill({ apply });
    console.log(`Links ${apply ? 'created' : 'to create'}: ${totals.created}`);
    console.log(`Already linked: ${totals.exists}`);
    console.log(`No configured relationship: ${totals.not_configured}`);
    console.log(`Related record not found: ${totals.record_not_found}`);
    console.log(`Skipped (incomplete value or no user): ${totals.none}`);
    if (!apply) console.log('Nothing written. Re-run with --apply to persist.');
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().then(() => process.exit(0)).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}

module.exports = { backfill };
