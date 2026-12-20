/**
 * "Only this event / This and following events" prompt for recurring event edit + delete.
 */
import { confirmAction, confirmActionChoice } from '@/composables/useConfirmAction';

export type RecurrenceScope = 'this' | 'following';

type Translate = (key: string) => string;

type RecurringRecordLike = {
  recurrence?: unknown;
  recurrenceRule?: unknown;
  recurrenceSeriesId?: unknown;
  recurrenceIndex?: unknown;
};

const RECURRING = new Set(['Daily', 'Weekly', 'Monthly', 'Yearly']);

/** Anchor of an active series, or a generated occurrence that can still split the series. */
export function isScopeEligibleRecord(record: RecurringRecordLike | null | undefined): boolean {
  if (!record?.recurrenceSeriesId) return false;
  const index = Number(record.recurrenceIndex);
  if (index > 0) return true;
  return index === 0 && RECURRING.has(String(record.recurrence || ''));
}

function ruleSignature(rule: unknown): string {
  if (!rule || typeof rule !== 'object') return '';
  const entries = Object.entries(rule as Record<string, unknown>)
    .filter(([key, value]) => key !== '_id' && value != null && value !== '')
    .sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify(entries);
}

export function hasScheduleChange(form: RecurringRecordLike, record: RecurringRecordLike): boolean {
  if (String(form.recurrence || '') !== String(record.recurrence || '')) return true;
  return ruleSignature(form.recurrenceRule) !== ruleSignature(record.recurrenceRule);
}

/**
 * @returns chosen scope, `null` when not a series record, or `'cancel'`.
 */
export async function promptRecurrenceScope(args: {
  action: 'edit' | 'delete';
  record: RecurringRecordLike | null | undefined;
  form?: RecurringRecordLike;
  t: Translate;
}): Promise<RecurrenceScope | null | 'cancel'> {
  const { action, record, form, t } = args;
  if (!record || !isScopeEligibleRecord(record)) return null;
  const isOccurrence = Number(record.recurrenceIndex) > 0;

  if (action === 'edit' && form && hasScheduleChange(form, record)) {
    if (!isOccurrence) return 'following';
    const ok = await confirmAction({
      title: t('events.recurrenceScopeScheduleTitle'),
      message: t('events.recurrenceScopeScheduleMessage'),
      confirmLabel: t('events.recurrenceScopeFollowing'),
      tone: 'warning'
    });
    return ok ? 'following' : 'cancel';
  }

  const choice = await confirmActionChoice({
    title: t(action === 'edit' ? 'events.recurrenceScopeEditTitle' : 'events.recurrenceScopeDeleteTitle'),
    message: t('events.recurrenceScopeMessage'),
    confirmLabel: t('events.recurrenceScopeFollowing'),
    secondaryLabel: t('events.recurrenceScopeThis'),
    cancelLabel: t('actions.cancel'),
    tone: action === 'delete' ? 'danger' : 'warning'
  });
  if (choice === 'cancel') return 'cancel';
  return choice === 'confirm' ? 'following' : 'this';
}
