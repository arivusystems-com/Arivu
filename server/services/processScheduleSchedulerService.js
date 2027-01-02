'use strict';

/**
 * Cross-tenant scheduler: start active processes with trigger.type === 'schedule'
 * when a scheduled time (process timezone) falls due, catching up recently missed runs.
 */

const Organization = require('../models/Organization');
const Process = require('../models/Process');
const dbConnectionManager = require('../utils/databaseConnectionManager');
const { runWithTenantContext } = require('../utils/tenantContext');
const { startProcess } = require('./processInvocation');
const { getPreset, findDueOccurrence } = require('../constants/processSchedule');

const BATCH_PER_TENANT = Math.max(1, parseInt(process.env.PROCESS_SCHEDULE_BATCH || '100', 10));
const CATCH_UP_MINUTES = parseInt(process.env.PROCESS_SCHEDULE_CATCHUP_MINUTES || '60', 10) || 0;
const DEBUG = process.env.PROCESS_SCHEDULE_DEBUG === 'true';

/**
 * @param {Object} schedule
 * @param {Date} [now]
 * @param {Date} [activeSince] occurrences before the last save/activation never run
 * @returns {{ due: boolean, slotId: string|null }}
 */
function evaluateScheduleDue(schedule, now = new Date(), activeSince = null) {
  const occurrence = findDueOccurrence(schedule, now, CATCH_UP_MINUTES);
  const tooEarly =
    occurrence && activeSince && occurrence.toMillis() < new Date(activeSince).setSeconds(0, 0);
  if (!occurrence || tooEarly) return { due: false, slotId: null };

  // Slot id is the scheduled time, so catch-up ticks stay idempotent
  return {
    due: true,
    slotId: `${getPreset(schedule)}:${occurrence.toFormat("yyyy-LL-dd'T'HH:mm")}`
  };
}

/**
 * @returns {Promise<{ tenantsProcessed: number, due: number, started: number, skipped: number, failed: number }>}
 */
async function tickProcessSchedules() {
  const now = new Date();

  const tenants = await Organization.find({
    isTenant: true,
    isActive: true,
    'database.name': { $exists: true, $nin: [null, ''] }
  })
    .select('_id database.name')
    .lean();

  let tenantsProcessed = 0;
  let due = 0;
  let started = 0;
  let skipped = 0;
  let failed = 0;

  for (const tenant of tenants) {
    const dbName = tenant.database?.name;
    if (!dbName) continue;

    let conn;
    try {
      conn = await dbConnectionManager.getOrganizationConnection(dbName);
      if (conn.readyState !== 1) await conn.asPromise();
    } catch (err) {
      failed += 1;
      console.error(`[processSchedule] tenant ${tenant._id} DB connect failed:`, err.message);
      continue;
    }

    try {
      await runWithTenantContext(
        { organizationId: tenant._id, connection: conn, databaseName: dbName },
        async () => {
          // Cursor, not a capped find: every scheduled process must be evaluated
          const processes = Process.find({
            status: 'active',
            'trigger.type': 'schedule',
            triggerConfigured: { $ne: false }
          })
            .select('_id name appKey entityType trigger organizationId updatedAt')
            .lean()
            .cursor({ batchSize: BATCH_PER_TENANT });

          let tenantHadDue = false;

          for await (const proc of processes) {
            const evalResult = evaluateScheduleDue(proc.trigger?.schedule, now, proc.updatedAt);
            if (!evalResult.due || !evalResult.slotId) continue;

            tenantHadDue = true;
            due += 1;

            try {
              const result = await startProcess({
                processId: proc._id.toString(),
                scheduleInvocation: true,
                scheduleSlotId: evalResult.slotId,
                manualParams: {
                  organizationId: tenant._id.toString(),
                  entityType: proc.entityType || null,
                  entityId: null,
                  triggeredBy: null
                }
              });

              if (result?.ok && result.skipped) {
                skipped += 1;
              } else if (result?.ok) {
                started += 1;
                if (getPreset(proc.trigger.schedule) === 'once') {
                  await Process.updateOne(
                    { _id: proc._id },
                    { $set: { 'trigger.schedule.completedAt': new Date() } },
                    { timestamps: false }
                  );
                }
                if (DEBUG) {
                  console.log(
                    `[processSchedule] started ${proc._id} slot=${evalResult.slotId} executionId=${result.executionId}`
                  );
                }
              } else {
                failed += 1;
                console.warn(
                  `[processSchedule] start failed ${proc._id}:`,
                  result?.error || 'unknown'
                );
              }
            } catch (err) {
              failed += 1;
              console.error(`[processSchedule] process ${proc._id}:`, err.message);
            }
          }

          if (tenantHadDue) tenantsProcessed += 1;
        }
      );
    } catch (err) {
      failed += 1;
      console.error(`[processSchedule] tenant ${tenant._id} tick failed:`, err.message);
    }
  }

  return { tenantsProcessed, due, started, skipped, failed };
}

module.exports = {
  tickProcessSchedules,
  evaluateScheduleDue
};
