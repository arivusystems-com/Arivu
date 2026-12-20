/**
 * ============================================================================
 * Event Utilities (Client)
 * ============================================================================
 * 
 * Shared utility functions for Event-related operations on the client side.
 * 
 * NOTE: This file now uses canonical metadata from @/metadata/eventTypes.ts
 * 
 * See: docs/architecture/event-settings.md
 * ============================================================================
 */

import {
  getAuditEventTypes,
  isAuditEventTypeKey,
  isAuditEventTypeLabel,
  EVENT_TYPES,
  EVENT_TYPE_DEFINITIONS,
} from '@/metadata/eventTypes';
import type { EventGeoLocation } from '@/types/eventLocation.types';
import { hasGeoCoordinates } from '@/types/eventLocation.types';

/**
 * Audit Event Type Labels (for backward compatibility)
 * 
 * @deprecated Use getAuditEventTypes() from @/metadata/eventTypes instead
 */
export const AUDIT_EVENT_TYPES = getAuditEventTypes().map(t => t.label) as readonly string[];

/**
 * Non-Audit Event Type Labels (for backward compatibility)
 * 
 * @deprecated Use getEventTypesForApp(appKey, excludeAudit: true) from @/metadata/eventTypes instead
 */
export const NON_AUDIT_EVENT_TYPES = Object.values(EVENT_TYPES)
  .filter(t => !t.audit)
  .map(t => t.label) as readonly string[];

/**
 * All Event Type Labels (for backward compatibility)
 * 
 * @deprecated Use Object.values(EVENT_TYPES) from @/metadata/eventTypes instead
 */
export const ALL_EVENT_TYPES = Object.values(EVENT_TYPES).map(t => t.label) as readonly string[];

/**
 * Check if an event type is an audit event type
 * 
 * Supports both keys (MEETING) and labels (Meeting) for backward compatibility.
 * 
 * @param eventType - The event type key or label to check
 * @returns True if the event type is an audit event type
 * 
 * @example
 * isAuditEventType('Internal Audit') // true (label)
 * isAuditEventType('INTERNAL_AUDIT') // true (key)
 * isAuditEventType('Meeting') // false
 * 
 * See: docs/architecture/event-settings.md
 */
export function isAuditEventType(eventType: string | null | undefined): boolean {
  if (!eventType || typeof eventType !== 'string') {
    return false;
  }
  // Try as key first (preferred)
  if (isAuditEventTypeKey(eventType)) {
    return true;
  }
  // Fallback to label check (backward compatibility)
  return isAuditEventTypeLabel(eventType);
}

/**
 * Filter out audit event types from an array of event types
 * 
 * Used in generic event creation interfaces to prevent users from
 * selecting audit event types, which must be created through Audit flows.
 * 
 * @param eventTypes - Array of event type keys or labels to filter
 * @returns Array of non-audit event types
 * 
 * @example
 * filterNonAuditEventTypes(['Meeting', 'Internal Audit']) 
 * // ['Meeting']
 * 
 * See: docs/architecture/event-settings.md
 */
export function filterNonAuditEventTypes(eventTypes: string[]): string[] {
  return eventTypes.filter(type => !isAuditEventType(type));
}

export type EventExecutionState = 'NOT_STARTED' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED';

/**
 * Derive UI execution state from event record (mirrors server deriveExecutionState).
 * Status stays Planned during in-progress generic events; executionStartTime marks progress.
 */
export function deriveEventExecutionState(
  event: {
    status?: string | null;
    executionStartTime?: string | Date | null;
    executionStartedAt?: string | Date | null;
  } | null | undefined
): EventExecutionState {
  if (!event) return 'NOT_STARTED';

  const status = String(event.status || '').trim();
  if (status === 'Cancelled' || status === 'CANCELLED') return 'CANCELLED';
  if (status === 'Completed' || status === 'COMPLETED') return 'COMPLETED';
  if (event.executionStartTime || event.executionStartedAt) return 'IN_PROGRESS';

  return 'NOT_STARTED';
}

function normalizeEventTypeToken(value: string): string {
  return String(value || '')
    .trim()
    .toUpperCase()
    .replace(/[\s—–-]+/g, '_');
}

/** True when location is a virtual meeting URL (geo pin not required). */
export function isMeetingUrlLocation(location: string | null | undefined): boolean {
  return /^https?:\/\//i.test(String(location || '').trim());
}

/** Resolve whether geo check-in is required for the current event type + form value. */
export function resolveEventGeoRequired(
  eventType: string | null | undefined,
  geoRequiredField?: boolean | null
): boolean {
  if (!eventType) return Boolean(geoRequiredField);

  const token = normalizeEventTypeToken(eventType);
  const definition = EVENT_TYPE_DEFINITIONS.find(
    (entry) =>
      normalizeEventTypeToken(entry.key) === token
      || normalizeEventTypeToken(entry.label) === token
      || entry.label === eventType
  );

  if (definition && definition.geoRequired && !definition.geoConfigurable) {
    return true;
  }

  if (geoRequiredField != null) return Boolean(geoRequiredField);
  return definition?.geoRequired ?? false;
}

/** Client-side guard before save when geo is required. */
export function isEventLocationGeoValid(
  location: string | null | undefined,
  geoLocation: EventGeoLocation | null | undefined,
  geoRequired: boolean
): boolean {
  if (!geoRequired) return true;
  if (isMeetingUrlLocation(location)) return true;
  return hasGeoCoordinates(geoLocation);
}

export type EventLinkedFormCandidate = {
  _id?: string;
  name?: string;
  formType?: string;
  status?: string;
  tags?: string[];
};

const EVENT_TYPE_FORM_NAME_TOKENS: Record<string, string> = {
  INTERNAL_AUDIT: 'internal audit',
  EXTERNAL_AUDIT_SINGLE: 'external audit',
  EXTERNAL_AUDIT_BEAT: 'external audit',
};

function isAuditFormType(formType: string | null | undefined): boolean {
  const normalized = String(formType || '').trim().toLowerCase();
  return normalized === 'audit' || normalized.includes('audit');
}

function formMatchesNameToken(form: EventLinkedFormCandidate, token: string): boolean {
  const normalizedToken = token.toLowerCase();
  const name = String(form.name || '').toLowerCase();
  if (name.includes(normalizedToken)) return true;
  const tags = Array.isArray(form.tags) ? form.tags : [];
  return tags.some((tag) => String(tag || '').toLowerCase().includes(normalizedToken));
}

/**
 * Filter forms eligible for event linkedFormId based on audit event type.
 * Audit events require Audit formType (Ready/Active). When possible, narrow by event-type name/tag token.
 */
export function filterFormsForEventLinkedForm<T extends EventLinkedFormCandidate>(
  forms: T[],
  eventType: string | null | undefined
): T[] {
  if (!eventType || !isAuditEventType(eventType)) {
    return forms;
  }

  const token = normalizeEventTypeToken(eventType);
  const nameToken = EVENT_TYPE_FORM_NAME_TOKENS[token] ?? null;

  const readyAndActive = forms.filter((form) => {
    const status = String(form.status || '');
    return status === 'Ready' || status === 'Active';
  });

  let auditForms = readyAndActive.filter((form) => {
    if (!form.formType) return true;
    return isAuditFormType(form.formType);
  });

  if (auditForms.length === 0 && readyAndActive.length > 0) {
    auditForms = readyAndActive;
  }

  if (nameToken) {
    const narrowed = auditForms.filter((form) => formMatchesNameToken(form, nameToken));
    if (narrowed.length > 0) {
      auditForms = narrowed;
    }
  }

  return auditForms.sort((a, b) => {
    if (a.status === 'Active' && b.status === 'Ready') return -1;
    if (a.status === 'Ready' && b.status === 'Active') return 1;
    return 0;
  });
}

/** Badge variant for system event status (Planned, Completed, Cancelled). */
export function getEventStatusBadgeVariant(
  status: string | null | undefined
): 'info' | 'success' | 'danger' | 'warning' {
  const normalized = String(status || '').toLowerCase();
  if (normalized === 'completed') return 'success';
  if (normalized === 'cancelled' || normalized === 'canceled') return 'danger';
  if (normalized === 'in-progress' || normalized === 'in progress') return 'warning';
  return 'info';
}

export type CalendarConnectorStatus = {
  provider: string;
  available?: boolean;
  connected?: boolean;
  comingSoon?: boolean;
};

export type MeetingConferenceSaveGate =
  | { status: 'ready' }
  | {
      status: 'confirm';
      reason:
        | 'not_configured'
        | 'not_connected'
        | 'host_other'
        | 'zoom_paste'
        | 'other_paste';
      calendarProvider: 'google' | 'microsoft' | 'zoom' | 'other';
    };

function isMeetingEventType(eventType: string | null | undefined): boolean {
  const t = String(eventType || '').trim();
  if (!t) return true; // create default is Meeting
  return t === 'Meeting' || t === 'MEETING' || t.toLowerCase() === 'meeting';
}

function idString(raw: unknown): string {
  if (raw == null || raw === '') return '';
  if (typeof raw === 'object' && raw !== null) {
    const o = raw as { _id?: unknown; id?: unknown; userId?: unknown };
    return String(o._id || o.id || o.userId || '').trim();
  }
  return String(raw).trim();
}

/**
 * Pre-save gate: Virtual/Hybrid + Meet/Teams/Zoom without a join link
 * needs host calendar available/connected (or explicit paste for Zoom).
 * Callers should confirm with the user when status is `confirm`.
 */
export function evaluateMeetingConferenceSaveGate(args: {
  eventType?: string | null;
  meetingMode?: string | null;
  conferenceProvider?: string | null;
  meetingLink?: string | null;
  assignedTo?: unknown;
  currentUserId?: string | null;
  connectors?: CalendarConnectorStatus[] | null;
}): MeetingConferenceSaveGate {
  if (!isMeetingEventType(args.eventType)) return { status: 'ready' };

  const mode = String(args.meetingMode || '').trim();
  if (mode !== 'Virtual' && mode !== 'Hybrid') return { status: 'ready' };

  const link = String(args.meetingLink || '').trim();
  if (link) return { status: 'ready' };

  const provider = String(args.conferenceProvider || '').trim().toLowerCase();
  if (!provider) return { status: 'ready' };

  if (provider === 'other') {
    return { status: 'confirm', reason: 'other_paste', calendarProvider: 'other' };
  }

  const calendarProvider: 'google' | 'microsoft' | 'zoom' | null =
    provider === 'google_meet'
      ? 'google'
      : provider === 'ms_teams'
        ? 'microsoft'
        : provider === 'zoom'
          ? 'zoom'
          : null;
  if (!calendarProvider) return { status: 'ready' };

  const connectors = Array.isArray(args.connectors) ? args.connectors : [];
  const row = connectors.find((c) => String(c.provider || '').toLowerCase() === calendarProvider);

  if (row && row.available === false) {
    return { status: 'confirm', reason: 'not_configured', calendarProvider };
  }

  const hostId = idString(args.assignedTo);
  const me = idString(args.currentUserId);
  const hostIsMe = !hostId || !me || hostId === me;

  if (hostIsMe) {
    if (row?.connected) return { status: 'ready' };
    return { status: 'confirm', reason: 'not_connected', calendarProvider };
  }

  // Room is minted on the host’s calendar; when host ≠ creator we cannot inspect their OAuth.
  return { status: 'confirm', reason: 'host_other', calendarProvider };
}

/**
 * Default Start / End DateTime for new Event creation:
 * - Start: today's date, rounded up to the nearest upcoming half-hour interval
 * - End: 30 minutes after Start
 */
export function getDefaultEventDateTimes(now: Date = new Date()): {
  startDateTime: string;
  endDateTime: string;
} {
  const start = new Date(now.getTime());
  start.setSeconds(0, 0);
  const minutes = start.getMinutes();
  const remainder = minutes % 30;
  if (remainder !== 0 || now.getSeconds() > 0 || now.getMilliseconds() > 0) {
    start.setMinutes(minutes + (30 - remainder));
  }
  const end = new Date(start.getTime() + 30 * 60 * 1000);
  return {
    startDateTime: start.toISOString(),
    endDateTime: end.toISOString(),
  };
}


