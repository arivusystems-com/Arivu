/**
 * Unit tests for event status lifecycle domain.
 */
const {
  mergeStatusValues,
  resolveStatusCategory,
  validateConfigurableValues,
  isStatusConfigurableType,
  findDefaultForCategory,
  getActiveValues,
  buildSyncedStatusValues,
  SYSTEM_STATUS_VALUES,
} = require('../eventStatus');

function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'assertion failed');
}

function run() {
  assert(isStatusConfigurableType('Meeting'), 'Meeting configurable');
  assert(isStatusConfigurableType('MEETING'), 'MEETING configurable');
  assert(isStatusConfigurableType('Field Sales Beat'), 'FSB configurable');
  assert(!isStatusConfigurableType('Internal Audit'), 'Audit not configurable');

  assert(resolveStatusCategory('Planned') === 'OPEN');
  assert(resolveStatusCategory('Scheduled') === 'OPEN');
  assert(resolveStatusCategory('Completed') === 'DONE');
  assert(resolveStatusCategory('Cancelled') === 'CANCELLED');
  assert(resolveStatusCategory('No Show') === 'CANCELLED');

  // Meeting seeds
  const meeting = mergeStatusValues([], 'MEETING');
  const meetingActive = getActiveValues(meeting);
  assert(
    meetingActive.map((v) => v.label).join(',') === 'Scheduled,Completed,Cancelled,No Show',
    `Meeting active labels: ${meetingActive.map((v) => v.label).join(',')}`
  );
  const defOpen = findDefaultForCategory(meeting, 'OPEN');
  assert(defOpen?.label === 'Scheduled', 'default open is Scheduled for Meeting');
  const defCancel = findDefaultForCategory(meeting, 'CANCELLED');
  assert(defCancel?.label === 'Cancelled', 'default cancelled is Cancelled not No Show');

  // Field Sales / generic still Planned
  const generic = mergeStatusValues([], 'FIELD_SALES_BEAT');
  assert(findDefaultForCategory(generic, 'OPEN')?.label === 'Planned', 'FSB default Planned');

  const withCustom = mergeStatusValues(
    [
      {
        key: 'follow_up',
        label: 'Follow-up needed',
        category: 'OPEN',
        color: '#f59e0b',
        order: 50,
        isDefault: false,
        isSystem: false,
      },
    ],
    'MEETING'
  );
  assert(withCustom.some((v) => v.label === 'Follow-up needed'), 'custom merged');
  assert(resolveStatusCategory('No Show', withCustom) === 'CANCELLED');

  const okVals = validateConfigurableValues([], 'MEETING');
  assert(okVals.ok === true, 'empty input still gets meeting system seeds');

  const invalidDup = validateConfigurableValues(
    [
      ...SYSTEM_STATUS_VALUES,
      { key: 'x1', label: 'Planned', category: 'OPEN' },
    ],
    'FIELD_SALES_BEAT'
  );
  assert(invalidDup.ok === false, 'duplicate labels rejected');

  // Field Config union sync (buildSyncedStatusValues)
  const unionLabels = ['Scheduled', 'Completed', 'Cancelled', 'No Show', 'Planned'];
  const meetingSync = buildSyncedStatusValues(
    meeting,
    [
      ...unionLabels.map((label) => ({ label })),
      { label: 'Follow-up needed', color: '#F59E0B' },
    ],
    { knownLabels: unionLabels }
  );
  const followUp = meetingSync.find((v) => v.label === 'Follow-up needed');
  assert(followUp && followUp.category === 'OPEN' && followUp.key === 'follow_up_needed', 'new union label appended as OPEN');
  assert(!meetingSync.some((v) => v.label === 'Planned'), 'label known only under another type is not imported');

  const recolored = buildSyncedStatusValues(
    meeting,
    unionLabels.map((label) => ({ label, color: label === 'Scheduled' ? '#111111' : null })),
    { knownLabels: unionLabels }
  );
  assert(recolored.find((v) => v.label === 'Scheduled')?.color === '#111111', 'color edit synced');

  const withoutNoShow = buildSyncedStatusValues(
    meeting,
    unionLabels.filter((l) => l !== 'No Show').map((label) => ({ label })),
    { knownLabels: unionLabels }
  );
  assert(withoutNoShow.find((v) => v.label === 'No Show')?.archived === true, 'removed label archived');

  const withoutCompleted = buildSyncedStatusValues(
    meeting,
    unionLabels.filter((l) => l !== 'Completed').map((label) => ({ label })),
    { knownLabels: unionLabels }
  );
  assert(withoutCompleted.find((v) => v.label === 'Completed')?.archived === false, 'sole active DONE value kept');

  const inUse = buildSyncedStatusValues(
    meeting,
    unionLabels.filter((l) => l !== 'No Show').map((label) => ({ label })),
    { knownLabels: new Set(unionLabels), inUseLabels: new Set(['No Show']) }
  );
  assert(inUse.find((v) => v.label === 'No Show')?.archived === false, 'in-use label kept active');

  assert(validateConfigurableValues(meetingSync, 'MEETING').ok === true, 'synced values pass validation');

  console.log('eventStatus.domain.test.js: all passed');
}

run();
