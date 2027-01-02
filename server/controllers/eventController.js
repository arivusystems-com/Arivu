const mongoose = require('mongoose');
const Event = require('../models/Event');
const EventTracking = require('../models/EventTracking');
const EventOrder = require('../models/EventOrder');
const Organization = require('../models/Organization');
const User = require('../models/User');
const geoValidationService = require('../services/geoValidationService');
const ModuleDefinition = require('../models/ModuleDefinition');
const { getFieldDependencyState } = require('../utils/dependencyEvaluation');
const { emitAuditAssigned } = require('../services/auditNotificationService');
const { applyProjectionFilter } = require('../utils/appProjectionQuery');
const { getProjection } = require('../utils/moduleProjectionResolver');
const { resolveCreateType, getTypeFieldName } = require('../utils/appProjectionCreateResolver');
const { isAuditEventType, AUDIT_EVENT_TYPES } = require('../utils/eventUtils');
const { APP_KEYS } = require('../constants/appKeys');
const { buildEventsListQuery } = require('../utils/listQueryBuilders/eventsListQuery');
const { fetchListMeta, sendListMetaResponse } = require('../utils/listMetaService');
const { deriveEventActionPermission } = require('../domain/events/eventPermissions');
const { assignResolvedSource } = require('../services/sourceResolver');
const eventStatusService = require('../services/eventStatusService');
const eventRecurrenceService = require('../services/eventRecurrenceService');
const { applyEventParticipants } = require('../services/eventParticipantService');
const { sendParticipantInvites } = require('../services/eventInviteService');
const { resetResponsesOnReschedule } = require('../services/eventRsvpService');
const { getPresetRange, formatInTimeZone } = require('../utils/timeZone');
const {
  isDoneStatus,
  isCancelledStatus,
  resolveStatusCategory,
} = require('../domain/events/eventStatus');

const GEO_REQUIRED_EVENT_TYPES = new Set([
    'Internal Audit',
    'External Audit — Single Org',
    'External Audit Beat'
]);

function isMeetingUrlLocation(location) {
    return /^https?:\/\//i.test(String(location || '').trim());
}

function eventRequiresGeoPin(eventData) {
    if (eventData?.geoRequired === true) return true;
    return GEO_REQUIRED_EVENT_TYPES.has(eventData?.eventType);
}

function normalizeEventGeoLocation(eventData) {
    if (!eventData?.geoLocation || typeof eventData.geoLocation !== 'object') return;

    const lat = eventData.geoLocation.latitude;
    const lng = eventData.geoLocation.longitude;
    if (lat == null || lng == null) {
        delete eventData.geoLocation;
        return;
    }

    if (eventData.location) {
        eventData.geoLocation.address = eventData.location;
    }
}

function validateEventGeoLocationPayload(eventData) {
    if (!eventRequiresGeoPin(eventData)) return null;
    if (isMeetingUrlLocation(eventData.location)) return null;

    const lat = eventData.geoLocation?.latitude;
    const lng = eventData.geoLocation?.longitude;
    if (lat != null && lng != null) return null;

    return {
        success: false,
        message: 'Visit location is required for geo-enabled events. Search for an address or use the organization address.',
        code: 'GEO_LOCATION_REQUIRED'
    };
}

async function validateAuditUserRoleScopes({
    eventType,
    requesterOrgId,
    relatedToId,
    auditorUserId,
    reviewerUserId,
    correctiveOwnerUserId,
    allowSelfReview
}) {
    if (!isAuditEventType(eventType)) return;

    const requesterOrg = String(requesterOrgId);
    const targetOrg = relatedToId ? String(relatedToId) : null;

    const normalizeId = (v) => {
        if (!v) return null;
        if (typeof v === 'object' && v._id) return String(v._id);
        return String(v);
    };

    const isSingleOrgAudit = (eventType === 'Internal Audit' || eventType === 'External Audit — Single Org');
    if (isSingleOrgAudit && !targetOrg) {
        const err = new Error('relatedToId is required for single-organization audit events.');
        err.statusCode = 400;
        err.code = 'AUDIT_ORG_REQUIRED';
        throw err;
    }

    // Internal Audit must always be scoped to the requester's organization
    if (eventType === 'Internal Audit' && targetOrg && targetOrg !== requesterOrg) {
        const err = new Error('Internal Audit must be scoped to the current organization.');
        err.statusCode = 400;
        err.code = 'INTERNAL_AUDIT_ORG_MISMATCH';
        throw err;
    }

    const idsToFetch = [auditorUserId, reviewerUserId, correctiveOwnerUserId].map(normalizeId).filter(Boolean);
    const users = await User.find({ _id: { $in: idsToFetch } })
        .select('_id organizationId status firstName lastName email')
        .lean();
    const byId = new Map(users.map(u => [String(u._id), u]));

    const getOrgId = (id) => byId.get(normalizeId(id))?.organizationId ? String(byId.get(normalizeId(id)).organizationId) : null;
    const isActive = (id) => byId.get(normalizeId(id))?.status === 'active';

    const assertUser = (id, label) => {
        if (!id) return;
        const u = byId.get(normalizeId(id));
        if (!u) {
            const err = new Error(`${label} user not found.`);
            err.statusCode = 400;
            err.code = 'USER_NOT_FOUND';
            throw err;
        }
        if (!isActive(id)) {
            const err = new Error(`${label} must be an active user.`);
            err.statusCode = 400;
            err.code = 'USER_INACTIVE';
            throw err;
        }
    };

    assertUser(auditorUserId, 'Auditor');
    assertUser(reviewerUserId, 'Reviewer');
    assertUser(correctiveOwnerUserId, 'Corrective Owner');

    const auditorOrg = auditorUserId ? getOrgId(auditorUserId) : null;
    const reviewerOrg = reviewerUserId ? getOrgId(reviewerUserId) : null;
    const correctiveOrg = correctiveOwnerUserId ? getOrgId(correctiveOwnerUserId) : null;

    const isInternal = (orgId) => orgId && orgId === requesterOrg;
    const isTargetOrg = (orgId) => targetOrg && orgId && orgId === targetOrg;

    // Reviewer: always internal when provided (and required for External Audit — Single Org)
    if (reviewerUserId && !isInternal(reviewerOrg)) {
        const err = new Error('Reviewer must be an internal user.');
        err.statusCode = 400;
        err.code = 'REVIEWER_NOT_INTERNAL';
        throw err;
    }

    // Internal Audit: all roles must belong to relatedToId (which equals requester org)
    if (eventType === 'Internal Audit') {
        if (auditorUserId && !isTargetOrg(auditorOrg)) {
            const err = new Error('Auditor must belong to the audit Organization.');
            err.statusCode = 400;
            err.code = 'AUDITOR_SCOPE_INVALID';
            throw err;
        }
        if (reviewerUserId && !isTargetOrg(reviewerOrg)) {
            const err = new Error('Reviewer must belong to the audit Organization.');
            err.statusCode = 400;
            err.code = 'REVIEWER_SCOPE_INVALID';
            throw err;
        }
        if (correctiveOwnerUserId && !isTargetOrg(correctiveOrg)) {
            const err = new Error('Corrective Owner must belong to the audit Organization.');
            err.statusCode = 400;
            err.code = 'CORRECTIVE_OWNER_SCOPE_INVALID';
            throw err;
        }
    }

    // Corrective Owner:
    // - For single-org audits: must belong to selected Organization (relatedToId)
    // - For route audits (External Audit Beat): default to internal users only (safe)
    if (correctiveOwnerUserId) {
        if (isSingleOrgAudit) {
            if (!isTargetOrg(correctiveOrg)) {
                const err = new Error('Corrective Owner must belong to the selected Organization.');
                err.statusCode = 400;
                err.code = 'CORRECTIVE_OWNER_SCOPE_INVALID';
                throw err;
            }
        } else {
            if (!isInternal(correctiveOrg)) {
                const err = new Error('Corrective Owner must be an internal user for this audit type.');
                err.statusCode = 400;
                err.code = 'CORRECTIVE_OWNER_NOT_INTERNAL';
                throw err;
            }
        }
    }

    // Auditor selection scope:
    // - Internal Audit: internal users only
    // - External Audit — Single Org: internal OR selected Organization users
    // - External Audit Beat: internal users only (by default)
    if (auditorUserId) {
        if (eventType === 'External Audit — Single Org') {
            if (!isInternal(auditorOrg) && !isTargetOrg(auditorOrg)) {
                const err = new Error('Auditor must be an internal user or a user belonging to the selected Organization.');
                err.statusCode = 400;
                err.code = 'AUDITOR_SCOPE_INVALID';
                throw err;
            }
        } else {
            if (!isInternal(auditorOrg)) {
                const err = new Error('Auditor must be an internal user for this audit type.');
                err.statusCode = 400;
                err.code = 'AUDITOR_NOT_INTERNAL';
                throw err;
            }
        }
    }

    // Self-review constraints (backend guard; model enforces too)
    const allow = allowSelfReview === true;
    if (auditorUserId && reviewerUserId && String(auditorUserId) === String(reviewerUserId) && !allow) {
        const err = new Error('Reviewer cannot be the same as Auditor unless allowSelfReview is enabled.');
        err.statusCode = 400;
        err.code = 'SELF_REVIEW_FORBIDDEN';
        throw err;
    }
}

// Helper function to normalize status to uppercase enum values
const normalizeEventStatus = (status) => {
    if (!status || typeof status !== 'string') return status;
    
    // Map common variations to correct uppercase enum values
    const statusMap = {
        'planned': 'PLANNED',
        'started': 'STARTED',
        'checked_in': 'CHECKED_IN',
        'checked-in': 'CHECKED_IN',
        'in_progress': 'IN_PROGRESS',
        'in-progress': 'IN_PROGRESS',
        'paused': 'PAUSED',
        'checked_out': 'CHECKED_OUT',
        'checked-out': 'CHECKED_OUT',
        'submitted': 'SUBMITTED',
        'pending_corrective': 'PENDING_CORRECTIVE',
        'pending-corrective': 'PENDING_CORRECTIVE',
        'needs_review': 'NEEDS_REVIEW',
        'needs-review': 'NEEDS_REVIEW',
        'approved': 'APPROVED',
        'rejected': 'REJECTED',
        'closed': 'CLOSED'
    };
    
    const normalized = status.trim().toUpperCase().replace(/-/g, '_');
    return statusMap[status.toLowerCase().replace(/_/g, '-')] || normalized;
};

/** Flatten appointment fields for list columns (client table keys). */
function enrichEventForList(event) {
    if (!event) return event;
    const ap = event.appointment;
    if (!ap?.isAppointment) {
        return {
            ...event,
            appointmentBookedBy: null,
            appointmentBookingSource: null,
            appointmentType: null,
            appointmentMeetingLink: null
        };
    }
    const bookedBy = ap.bookedByName
        || ap.bookedByEmail
        || (ap.bookedByPersonId && typeof ap.bookedByPersonId === 'object'
            ? ap.bookedByPersonId.name
            : null);
    return {
        ...event,
        appointmentBookedBy: bookedBy || null,
        appointmentBookingSource: ap.bookingSource || null,
        appointmentType: ap.appointmentType || null,
        appointmentMeetingLink: ap.meetingLink || null
    };
}

function eventsQueryAnd(baseQuery, extra) {
    if (!extra || typeof extra !== 'object') return baseQuery;
    return { $and: [baseQuery, extra] };
}

/** Scope-level list KPI cards — same keys as client `computeEventsStatistics`. */
async function computeEventsListStatistics(query, userId) {
    const now = new Date();
    const { start: startOfToday, end: endOfToday } = getPresetRange('today');
    const { start: startOfWeek, end: endOfWeek } = getPresetRange('thisWeek');

    const uid =
        userId && mongoose.Types.ObjectId.isValid(userId)
            ? new mongoose.Types.ObjectId(userId)
            : userId;

    const [upcoming, past, myEvents, today, thisWeek] = await Promise.all([
        Event.countDocuments(eventsQueryAnd(query, { startDateTime: { $gte: now } })),
        Event.countDocuments(eventsQueryAnd(query, { startDateTime: { $lt: now } })),
        uid
            ? Event.countDocuments(eventsQueryAnd(query, { assignedTo: uid }))
            : Promise.resolve(0),
        Event.countDocuments(
            eventsQueryAnd(query, { startDateTime: { $gte: startOfToday, $lte: endOfToday } })
        ),
        Event.countDocuments(
            eventsQueryAnd(query, { startDateTime: { $gte: startOfWeek, $lte: endOfWeek } })
        )
    ]);

    return { upcoming, past, myEvents, today, thisWeek };
}

// Get all events (with date range filtering for calendar)
exports.getEvents = async (req, res) => {
    try {
        const { 
            startDateTime, 
            endDateTime,
            eventType, 
            status, 
            search,
            relatedType,
            relatedId,
            scope,
            includeRelated = 'false',
            page = 1, 
            limit = 100
        } = req.query;
        
        let query = { organizationId: req.user.organizationId, deletedAt: null };

        if (req.query.appointmentOnly === 'true' || req.query.appointmentOnly === true) {
            query['appointment.isAppointment'] = true;
        }
        
        const { buildDateFieldQuery } = require('../utils/listQueryBuilders/tasksListQuery');
        const hasStartDateFieldFilter = Boolean(
            req.query.startDateTimeOp || req.query.startDateTimePreset
        );
        const hasEndDateFieldFilter = Boolean(
            req.query.endDateTimeOp || req.query.endDateTimePreset
        );

        // Legacy calendar / system-view range: plain ISO startDateTime/endDateTime both bind startDateTime
        if ((startDateTime || endDateTime) && !hasStartDateFieldFilter && !hasEndDateFieldFilter) {
            query.startDateTime = {};
            if (startDateTime) query.startDateTime.$gte = new Date(startDateTime);
            if (endDateTime) query.startDateTime.$lte = new Date(endDateTime);
        }

        // Column date Quick Filters / Specific Date (startDateTime* / endDateTime* Op|Preset)
        if (hasStartDateFieldFilter) {
            const startCond = buildDateFieldQuery('startDateTime', req.query);
            if (startCond === 'EMPTY') {
                query.$and = [
                    ...(query.$and || []),
                    { $or: [{ startDateTime: null }, { startDateTime: { $exists: false } }] },
                ];
            } else if (startCond) {
                query.startDateTime = startCond;
            }
        }
        if (hasEndDateFieldFilter) {
            const endCond = buildDateFieldQuery('endDateTime', req.query);
            if (endCond === 'EMPTY') {
                query.$and = [
                    ...(query.$and || []),
                    { $or: [{ endDateTime: null }, { endDateTime: { $exists: false } }] },
                ];
            } else if (endCond) {
                query.endDateTime = endCond;
            }
        }
        
        // Event type filter
        if (eventType) {
            query.eventType = eventType;
        }
        
        // Status filter (system-controlled: Planned, Completed, Cancelled)
        if (status) {
            // Normalize status to match new enum values
            const normalizedStatus = status.trim();
            const validStatuses = ['Planned', 'Completed', 'Cancelled'];
            if (validStatuses.includes(normalizedStatus)) {
                query.status = normalizedStatus;
            } else {
                // Try to map legacy statuses for backward compatibility
                const legacyMap = {
                    'PLANNED': 'Planned',
                    'STARTED': 'Planned',
                    'CHECKED_IN': 'Planned',
                    'IN_PROGRESS': 'Planned',
                    'PAUSED': 'Planned',
                    'CHECKED_OUT': 'Planned',
                    'SUBMITTED': 'Planned',
                    'PENDING_CORRECTIVE': 'Planned',
                    'NEEDS_REVIEW': 'Planned',
                    'REJECTED': 'Planned',
                    'APPROVED': 'Completed',
                    'CLOSED': 'Completed',
                    'COMPLETED': 'Completed',
                    'CANCELLED': 'Cancelled',
                    'CANCELED': 'Cancelled'
                };
                if (legacyMap[normalizedStatus.toUpperCase()]) {
                    query.status = legacyMap[normalizedStatus.toUpperCase()];
                }
            }
        }
        
        // Related organization filter
        if (relatedId) {
            query.relatedToId = relatedId;
        }

        // Flat assignedTo from list filters / My Events system view (client may send userId or "me")
        const assignedTo = req.query.assignedTo;
        if (assignedTo !== undefined && assignedTo !== '') {
            if (assignedTo === 'unassigned' || assignedTo === 'null') {
                query = {
                    $and: [
                        query,
                        { $or: [{ assignedTo: null }, { assignedTo: { $exists: false } }] },
                    ],
                };
            } else {
                query.assignedTo = assignedTo === 'me' ? req.user._id : assignedTo;
            }
        }

        // Visibility scope filter
        // scope=mine returns only events directly related to the authenticated user.
        if (scope === 'mine') {
            const currentUserId = req.user._id;
            query.$or = [
                { assignedTo: currentUserId },
                { auditorId: currentUserId },
                { reviewerId: currentUserId },
                { correctiveOwnerId: currentUserId },
                { createdBy: currentUserId }
            ];
        }
        
        const { buildSearchOrConditions, resolveListSearchTerm, fetchRankedSearchPage, isSearchActive, SEARCH_FIELD_PRESETS } = require('../utils/searchRelevance');
        const directSearchTerm = search ? String(search).trim() : '';
        // Search filter
        if (directSearchTerm) {
            const searchConditions = buildSearchOrConditions(directSearchTerm, ['eventName', 'location', 'notes.text']);
            
            // If we already have an $or from related records, combine them with $and
            if (query.$or) {
                query.$and = [
                    { $or: query.$or },
                    { $or: searchConditions }
                ];
                delete query.$or;
            } else {
                query.$or = searchConditions;
            }
        }
        
        // Phase 2A.2: Apply projection filter (read-time filtering only)
        // SAFETY: Projection filtering is read-only.
        // SAFETY: No record ownership or permissions are enforced here.
        const appKey = req.appKey || 'SALES'; // From resolveAppContext middleware
        const moduleKey = 'events';
        const projectionMeta = getProjection(appKey, moduleKey);
        
        // Debug logging
        console.log('[eventController] Before projection filter:', {
          appKey,
          moduleKey,
          hasProjection: !!projectionMeta,
          queryBefore: JSON.stringify(query)
        });
        
        query = applyProjectionFilter({
            appKey,
            moduleKey,
            baseQuery: query,
            projectionMeta
        });
        
        // Debug logging
        console.log('[eventController] After projection filter:', {
          queryAfter: JSON.stringify(query)
        });

        const { applyListFilterQueryParam } = require('../utils/listFilterQuery');
        query = applyListFilterQueryParam(query, req.query, 'events', { userId: req.user?._id });
        
        const pageNum = Math.max(1, parseInt(page, 10) || 1);
        const limitNum = Math.min(Math.max(1, parseInt(limit, 10) || 100), 200);
        
        const { parseListSort } = require('../utils/parseListSort');
        const { sortObject: sortOptions } = parseListSort(req.query, {
          defaultField: 'startDateTime',
          defaultOrder: 'asc',
          tieBreaker: '_id'
        });
        
        const eventSkip = (pageNum - 1) * limitNum;
        const eventPopulate = [
          { path: 'assignedTo', select: 'firstName lastName email' },
          { path: 'auditorId', select: 'firstName lastName email' },
          { path: 'reviewerId', select: 'firstName lastName email' },
          { path: 'correctiveOwnerId', select: 'firstName lastName email' },
          { path: 'linkedFormId', select: 'name formId formType status' },
          { path: 'relatedToId', select: 'name' },
          { path: 'createdBy', select: 'firstName lastName' },
          { path: 'modifiedBy', select: 'firstName lastName' }
        ];
        const searchTerm = resolveListSearchTerm(req.query, 'events');
        const eventsPromise = isSearchActive(searchTerm)
          ? fetchRankedSearchPage(Event, {
              matchQuery: query,
              searchTerm,
              fieldSpecs: SEARCH_FIELD_PRESETS.events,
              skip: eventSkip,
              limit: limitNum,
              fallbackSort: sortOptions,
              populate: eventPopulate,
              lean: true
            })
          : Event.find(query)
              .populate('assignedTo', 'firstName lastName email')
              .populate('auditorId', 'firstName lastName email')
              .populate('reviewerId', 'firstName lastName email')
              .populate('correctiveOwnerId', 'firstName lastName email')
              .populate('linkedFormId', 'name formId formType status')
              .populate('relatedToId', 'name')
              .populate('createdBy', 'firstName lastName')
              .populate('modifiedBy', 'firstName lastName')
              .sort(sortOptions)
              .limit(limitNum)
              .skip(eventSkip)
              .lean();

        // Fetch events, count, and list KPIs in parallel for lower request latency.
        const [events, count, listCardBreakdown] = await Promise.all([
          eventsPromise,
          Event.countDocuments(query),
          computeEventsListStatistics(query, req.user._id)
        ]);

        const enrichedEvents = events.map(enrichEventForList);
        const totalPages = Math.ceil(count / limitNum);

        res.status(200).json({
            success: true,
            data: enrichedEvents,
            totalPages,
            currentPage: pageNum,
            total: count,
            pagination: {
                currentPage: pageNum,
                totalPages,
                totalRecords: count,
                totalEvents: count
            },
            listStatistics: {
                ...listCardBreakdown,
                totalEvents: count,
                myEvents: count
            }
        });
    } catch (error) {
        console.error('Error fetching events:', error);
        console.error('Error stack:', error.stack);
        res.status(500).json({ 
            success: false,
            message: 'Error fetching events.', 
            error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
        });
    }
};

// Get a compact summary of recent events for homepage dashboards
exports.getEventSummary = async (req, res) => {
    try {
        const { scope = 'mine', startDateTime, limit = 15 } = req.query;
        const query = { organizationId: req.user.organizationId, deletedAt: null };
        const start = startDateTime ? new Date(startDateTime) : null;

        if (start && !Number.isNaN(start.getTime())) {
            query.startDateTime = { $gte: start };
        } else {
            const thirtyDaysAgo = new Date();
            thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
            query.startDateTime = { $gte: thirtyDaysAgo };
        }

        if (scope === 'mine') {
            const currentUserId = req.user._id;
            query.$or = [
                { assignedTo: currentUserId },
                { auditorId: currentUserId },
                { reviewerId: currentUserId },
                { correctiveOwnerId: currentUserId },
                { createdBy: currentUserId }
            ];
        }

        const limitNum = Math.min(Math.max(parseInt(limit, 10) || 15, 1), 50);

        const events = await Event.find(query)
            .select({ eventName: 1, startDateTime: 1 })
            .sort({ startDateTime: -1 })
            .limit(limitNum)
            .lean();

        res.status(200).json({
            success: true,
            data: events
        });
    } catch (error) {
        console.error('Get event summary error:', error);
        res.status(500).json({
            success: false,
            message: 'Error fetching event summary.',
            error: process.env.NODE_ENV === 'development' ? error.message : 'Internal server error'
        });
    }
};

// Get a single event by ID (supports both _id and eventId)
exports.getEventById = async (req, res) => {
    try {
        const query = { organizationId: req.user.organizationId, deletedAt: null };
        
        // Support both MongoDB _id and eventId UUID
        if (req.params.id.match(/^[0-9a-f]{24}$/i)) {
            query._id = req.params.id;
        } else {
            query.eventId = req.params.id;
        }
        
        let event = await Event.findOne(query)
            .populate('assignedTo', 'firstName lastName email')
            .populate('attendees', 'firstName lastName email')
            .populate('auditorId', 'firstName lastName email')
            .populate('reviewerId', 'firstName lastName email')
            .populate('correctiveOwnerId', 'firstName lastName email')
            .populate('linkedFormId', 'name formId formType status')
            .populate('relatedToId', 'name')
            .populate('createdBy', 'firstName lastName')
            .populate('modifiedBy', 'firstName lastName')
            .populate('auditHistory.actorUserId', 'firstName lastName email')
            .lean();
        
        if (!event) {
            return res.status(404).json({ 
                success: false,
                message: 'Event not found.' 
            });
        }

        // Meeting vocabulary does not include Planned — coerce for API consumers
        if (
            event &&
            (event.eventType === 'Meeting' || event.eventType === 'Meeting / Appointment') &&
            event.status === 'Planned'
        ) {
            event = { ...event, status: 'Scheduled', statusCategory: event.statusCategory || 'OPEN' };
            // Persist silently so badge/list stay consistent
            Event.updateOne(
                { _id: event._id, organizationId: req.user.organizationId },
                { $set: { status: 'Scheduled', statusCategory: 'OPEN' } }
            ).catch((err) => {
                console.warn('[getEventById] meeting Planned→Scheduled migration failed:', err?.message || err);
            });
        }
        
        const { flattenCustomFieldsForResponse } = require('../utils/customFieldsExtractor');
        res.status(200).json({
            success: true,
            data: flattenCustomFieldsForResponse(event)
        });
    } catch (error) {
        console.error('Error fetching event:', error);
        res.status(500).json({ 
            success: false,
            message: 'Error fetching event.', 
            error: error.message 
        });
    }
};

// Create a new event
exports.createEvent = async (req, res) => {
    try {
        console.log('Creating event with data:', JSON.stringify(req.body, null, 2));
        
        // Phase 2A.3: Projection-aware create type resolution
        // SAFETY: Projection-aware create logic — non-blocking fallback
        // Note: Event model uses 'eventType' field with specific enum values that may not map cleanly to projection types
        // For now, we validate if eventType is provided, but don't override it
        // as the model has specific enum values that may not match projection metadata exactly
        const appKey = req.appKey || 'SALES'; // From resolveAppContext middleware
        const moduleKey = 'events';
        const typeFieldName = getTypeFieldName(moduleKey);
        
        if (typeFieldName && req.body.hasOwnProperty(typeFieldName)) {
            const explicitType = req.body[typeFieldName];
            const resolved = resolveCreateType({
                appKey,
                moduleKey,
                explicitType: explicitType,
                fallbackType: null // Model will use its default if needed
            });

            // ARCHITECTURE NOTE: Validate and use resolved type to prevent label ↔ enum boundary violations.
            // The projection resolver maps projection types (MEETING) to model values (Meeting).
            // If resolution fails, block the request.
            if (resolved.allowed === false) {
                return res.status(400).json({
                    success: false,
                    message: resolved.message || 'This event type is not allowed in this app.',
                    code: resolved.reason
                });
            }

            // Use resolved type (mapped model value) if available
            // This ensures canonical validation: client sends key (MEETING), backend maps to label (Meeting)
            if (resolved.type && resolved.type !== explicitType) {
                req.body[typeFieldName] = resolved.type;
                console.log(`[createEvent] Mapped eventType "${explicitType}" → "${resolved.type}" via projection resolver`);
            }
        }
        
        // Status on create:
        // - Always OPEN category default (type-scoped vocabulary)
        // - Non-audit may optionally pass an OPEN status label from type vocab
        // - Audit: force default OPEN only
        {
            const createType = req.body.eventType || 'Meeting';
            const openDefault = await eventStatusService.getDefaultOpenStatus(
                req.user.organizationId,
                createType
            );
            const requested = req.body.status;
            if (
                requested &&
                eventStatusService.allowsManualStatusChange(createType) &&
                !isAuditEventType(createType)
            ) {
                const resolved = await eventStatusService.resolveStatusValue(
                    req.user.organizationId,
                    createType,
                    requested
                );
                if (resolved.ok && resolved.category === 'OPEN') {
                    req.body.status = resolved.value.label;
                    req.body.statusCategory = 'OPEN';
                } else {
                    req.body.status = openDefault.label;
                    req.body.statusCategory = 'OPEN';
                }
            } else {
                req.body.status = openDefault.label;
                req.body.statusCategory = 'OPEN';
            }
        }
        
        // ===== AUDIT EVENT CREATION GUARDRAILS =====
        // ARCHITECTURE NOTE: Audit events require complex configuration (roles, forms, geo)
        // and must be created through Audit application flows, not generic event creation.
        // See: docs/architecture/event-settings.md Section 7 (Quick Create Rules)
        const incomingEventType = req.body?.eventType;
        if (incomingEventType && isAuditEventType(incomingEventType)) {
            // Reject audit event creation unless request originates from Audit app
            if (appKey !== APP_KEYS.AUDIT) {
                const userId = req.user?._id?.toString() || 'unknown';
                const orgId = req.user?.organizationId?.toString() || 'unknown';
                console.warn(`[EventController] Blocked audit event creation attempt: eventType=${incomingEventType} appKey=${appKey} userId=${userId} orgId=${orgId}`);
                
                return res.status(403).json({
                    success: false,
                    message: `Audit events (${incomingEventType}) can only be created through the Audit application.`,
                    code: 'AUDIT_EVENT_CREATION_RESTRICTED',
                    eventType: incomingEventType,
                    currentApp: appKey,
                    requiredApp: APP_KEYS.AUDIT,
                    error: `Audit event types require complex configuration (roles, forms, geo) and must be created through Audit flows. Please use the Audit application to create audit events.`
                });
            }
        }
        
        const isAuditType = isAuditEventType(incomingEventType);

        // For audit events, use explicit `auditorId` as the source of truth.
        // (assignedTo is hidden in audit UX; we still mirror auditorId into assignedTo for ownership.)
        const auditorSelection = isAuditType ? (req.body.auditorId || null) : null;

        const eventData = {
            ...req.body,
            organizationId: req.user.organizationId,
            // IMPORTANT: do not auto-assign audit roles.
            // For non-audit events, we keep the convenience default for assignedTo.
            assignedTo: isAuditType ? auditorSelection : (req.body.assignedTo || req.user._id),
            // Keep explicit auditorId stored for audit events (no defaults).
            auditorId: isAuditType ? auditorSelection : (req.body.auditorId || null),
            createdBy: req.user._id,
            modifiedBy: req.user._id,
            // status + statusCategory already resolved above (type-scoped OPEN default)
        };

        // Internal Audit: relatedToId is locked to the current user's organization
        // On creation, always set to user's organization (no validation needed)
        if (eventData.eventType === 'Internal Audit') {
            // Always set to user's organization for Internal Audit
            // If a different org was provided, we'll override it silently on creation
            eventData.relatedToId = req.user.organizationId;
        }
        
        delete eventData.calendarSync;
        
        // Client control: send calendar invites to participants (not a schema field)
        const sendInvites =
            eventData.sendInvites === false ||
            eventData.sendInvites === 'false' ||
            eventData.notifyParticipants === false ||
            eventData.notifyParticipants === 'false'
                ? false
                : true;
        delete eventData.sendInvites;
        delete eventData.notifyParticipants;

        // Normalize eventType if provided — keys (MEETING) → labels (Meeting)
        if (eventData.eventType && typeof eventData.eventType === 'string') {
            const { EVENT_TYPE_LABEL_BY_KEY, normalizeEventTypeKey } = require('../domain/events/eventStatus');
            const raw = eventData.eventType.trim();
            const key = normalizeEventTypeKey(raw);
            if (key && EVENT_TYPE_LABEL_BY_KEY[key]) {
                eventData.eventType = EVENT_TYPE_LABEL_BY_KEY[key];
            } else if (raw === 'Meeting / Appointment') {
                eventData.eventType = 'Meeting';
            }
        }

        // Event type is mandatory — never create without an explicit type (default Meeting).
        if (!eventData.eventType || String(eventData.eventType).trim() === '') {
            eventData.eventType = 'Meeting';
        }

        // ===== MEETING CREATE NORMALIZATION =====
        // Map world-class meeting form fields into schema + appointment extension.
        if (!isAuditType && (eventData.eventType === 'Meeting' || !eventData.eventType)) {
            // Attendees: accept [userId] | [{_id}] | [{userId}] → ObjectId strings
            if (Array.isArray(eventData.attendees)) {
                eventData.attendees = eventData.attendees
                    .map((a) => {
                        if (a == null || a === '') return null;
                        if (typeof a === 'object') return a._id || a.userId || a.id || null;
                        return a;
                    })
                    .filter(Boolean);
            }

            // Default duration: 30 minutes when end missing or not after start
            if (eventData.startDateTime) {
                const start = new Date(eventData.startDateTime);
                if (!Number.isNaN(start.getTime())) {
                    const end = eventData.endDateTime ? new Date(eventData.endDateTime) : null;
                    if (!end || Number.isNaN(end.getTime()) || end <= start) {
                        eventData.endDateTime = new Date(start.getTime() + 30 * 60 * 1000);
                    }
                }
            }

            // Default mode Virtual when unset (remote-first CRM default)
            if (!eventData.meetingMode) {
                eventData.meetingMode = 'Virtual';
            }

            const mode = eventData.meetingMode;
            const ap = (eventData.appointment && typeof eventData.appointment === 'object')
                ? { ...eventData.appointment }
                : {};

            const {
                isValidMeetingConferenceProvider,
                meetingLinkMatchesProvider
            } = require('../constants/meetingConferenceProviders');

            if (mode === 'In-person') {
                ap.meetingType = 'offline';
                eventData.conferenceProvider = null;
                eventData.meetingLink = null;
                ap.meetingLink = null;
            } else if (mode === 'Virtual' || mode === 'Hybrid') {
                ap.meetingType = 'online';
                if (!isValidMeetingConferenceProvider(eventData.conferenceProvider)) {
                    eventData.conferenceProvider = null;
                }
                if (
                    eventData.meetingLink &&
                    !meetingLinkMatchesProvider(eventData.conferenceProvider, eventData.meetingLink)
                ) {
                    return res.status(400).json({
                        success: false,
                        message: 'Join link does not match the selected conference provider.',
                        code: 'MEETING_LINK_PROVIDER_MISMATCH',
                        field: 'meetingLink'
                    });
                }
                // Pure virtual: no physical site / geo check-in
                if (mode === 'Virtual') {
                    eventData.geoRequired = false;
                    eventData.location = '';
                    if (eventData.geoLocation && typeof eventData.geoLocation === 'object') {
                        eventData.geoLocation = {
                            latitude: null,
                            longitude: null,
                            address: null,
                            radius: eventData.geoLocation.radius ?? 100,
                            accuracy: null
                        };
                    }
                }
            }

            if (eventData.meetingLink) {
                ap.meetingLink = String(eventData.meetingLink).trim();
            }
            if (Object.keys(ap).length > 0) {
                eventData.appointment = ap;
            }
        }

        // ===== AUDIT TITLE STRATEGY (SYSTEM-GENERATED BY DEFAULT) =====
        // ARCHITECTURE NOTE:
        // Audit events are governed workflows. Titles must be consistent across:
        // - Inbox (attention + clarity)
        // - Execution (what am I executing?)
        // - Search (findability)
        // - Reporting (aggregation + semantics)
        //
        // Therefore:
        // - Backend generates a default title if none is provided.
        // - Custom titles are allowed only if explicitly provided (non-empty).
        // - Empty titles are never allowed for audit events.
        // - Do NOT introduce free-text title as a primary input; it's optional.
        const buildAuditTitlePrefix = (eventTypeLabel) => {
            if (!eventTypeLabel) return 'Audit';
            // Present "External Audit — Single Org" as "External Audit" in the title.
            if (eventTypeLabel === 'External Audit — Single Org') return 'External Audit';
            return eventTypeLabel;
        };

        if (isAuditType) {
            const incomingName = typeof eventData.eventName === 'string' ? eventData.eventName.trim() : '';

            if (incomingName) {
                eventData.eventName = incomingName;
            } else {
                const prefix = buildAuditTitlePrefix(eventData.eventType);

                // Beat audits: summarize route count (no free-text).
                if (eventData.eventType === 'External Audit Beat') {
                    const count = Array.isArray(eventData.orgList) ? eventData.orgList.length : 0;
                    const label = `${count} Location${count === 1 ? '' : 's'}`;
                    eventData.eventName = `${prefix} — ${label}`;
                } else {
                    // Single-org audits: include organization name.
                    let orgName = 'Organization';
                    if (eventData.relatedToId) {
                        const org = await Organization.findById(eventData.relatedToId).select('name').lean();
                        if (org?.name) orgName = org.name;
                    }
                    eventData.eventName = `${prefix} — ${orgName}`;
                }
            }

            // Safety: never allow empty titles for audit events.
            if (!eventData.eventName || String(eventData.eventName).trim().length === 0) {
                return res.status(400).json({
                    success: false,
                    message: 'Audit events require a title.',
                    code: 'AUDIT_TITLE_REQUIRED'
                });
            }
        }
        
        // For audit events, enforce role constraints and user scope rules (do not rely on UI)
        if (isAuditType) {
            const inferredAllowSelfReview =
                eventData.allowSelfReview === true ||
                (eventData.allowSelfReview === undefined && eventData.eventType === 'Internal Audit');

            // Requiredness is dependency-driven; but we must always have an Auditor + Corrective Owner,
            // and for External Audit — Single Org we require a Reviewer and Organization.
            const missing = [];
            if (!eventData.auditorId) missing.push('auditorId');
            if (!eventData.correctiveOwnerId) missing.push('correctiveOwnerId');
            if (eventData.eventType === 'Internal Audit' && !eventData.relatedToId) missing.push('relatedToId');
            if (eventData.eventType === 'External Audit — Single Org' && !eventData.reviewerId) missing.push('reviewerId');
            if (eventData.eventType === 'External Audit — Single Org' && !eventData.relatedToId) missing.push('relatedToId');
            if (missing.length > 0) {
                return res.status(400).json({
                    success: false,
                    message: `Missing required audit field(s): ${missing.join(', ')}`,
                    code: 'AUDIT_FIELD_REQUIRED'
                });
            }

            await validateAuditUserRoleScopes({
                eventType: eventData.eventType,
                requesterOrgId: req.user.organizationId,
                relatedToId: eventData.relatedToId,
                auditorUserId: eventData.auditorId,
                reviewerUserId: eventData.reviewerId,
                correctiveOwnerUserId: eventData.correctiveOwnerId,
                allowSelfReview: inferredAllowSelfReview
            });
        }

        const moduleDefForClear = await ModuleDefinition.findOne({
            key: 'events',
            organizationId: req.user.organizationId
        });
        
        if (moduleDefForClear && moduleDefForClear.fields && eventData.eventType) {
            // Clear allowSelfReview if it shouldn't be visible for this eventType (dependency-driven)
            const allowSelfReviewField = moduleDefForClear.fields.find(f =>
                f.key && f.key.toLowerCase() === 'allowselfreview'
            );
            if (allowSelfReviewField) {
                const depState = getFieldDependencyState(allowSelfReviewField, eventData);
                if (!depState.visible) {
                    eventData.allowSelfReview = false;
                }
            }

            // Clear reviewerId if it shouldn't be visible for this eventType (dependency-driven)
            const reviewerField = moduleDefForClear.fields.find(f =>
                f.key && f.key.toLowerCase() === 'reviewerid'
            );
            if (reviewerField) {
                const depState = getFieldDependencyState(reviewerField, eventData);
                if (!depState.visible) {
                    eventData.reviewerId = null;
                }
            }

            // Clear correctiveOwnerId if it shouldn't be visible for this eventType (dependency-driven)
            const correctiveOwnerField = moduleDefForClear.fields.find(f =>
                f.key && f.key.toLowerCase() === 'correctiveownerid'
            );
            if (correctiveOwnerField) {
                const depState = getFieldDependencyState(correctiveOwnerField, eventData);
                if (!depState.visible) {
                    eventData.correctiveOwnerId = null;
                }
            }
        }
        
        // If linkedFormId is provided, check if form is Ready and activate it
        // Also handle empty strings by converting to null
        if (eventData.linkedFormId === '' || eventData.linkedFormId === null || eventData.linkedFormId === undefined) {
            eventData.linkedFormId = null;
        }
        
        if (eventData.linkedFormId) {
            console.log('[createEvent] Processing linkedFormId:', eventData.linkedFormId);
            const Form = require('../models/Form');
            const linkedForm = await Form.findOne({
                _id: eventData.linkedFormId,
                organizationId: req.user.organizationId
            });
            
            if (!linkedForm) {
                console.warn('[createEvent] Linked form not found:', eventData.linkedFormId);
                // Don't fail, just log warning - form might have been deleted
            } else if (linkedForm.status === 'Ready') {
                // Automatically activate the form when linked to an event
                linkedForm.status = 'Active';
                linkedForm.modifiedBy = req.user._id;
                await linkedForm.save();
                console.log(`Form ${linkedForm._id} automatically activated from Ready to Active`);
            }
            
            // Set formAssignment if not already provided
            // Default: assign to event owner, due date is event end date
            if (!eventData.formAssignment || !eventData.formAssignment.assignedAuditor) {
                eventData.formAssignment = {
                    assignedAuditor: eventData.assignedTo || req.user._id,
                    dueDate: eventData.endDateTime || null,
                    assignedAt: new Date()
                };
                console.log('[createEvent] Auto-set formAssignment:', eventData.formAssignment);
            }
        } else {
            console.log('[createEvent] No linkedFormId provided, setting to null');
            eventData.linkedFormId = null;
            // Clear formAssignment if no form is linked
            eventData.formAssignment = null;
        }
        
        console.log('[createEvent] Final eventData.linkedFormId:', eventData.linkedFormId);

        normalizeEventGeoLocation(eventData);
        const geoValidationError = validateEventGeoLocationPayload(eventData);
        if (geoValidationError) {
            return res.status(400).json(geoValidationError);
        }

        eventRecurrenceService.stripSeriesSystemFields(eventData);
        const recurrenceInput = eventRecurrenceService.normalizeRecurrenceInput(
            eventData.recurrence,
            eventData.recurrenceRule,
            eventData.startDateTime
        );
        if (!recurrenceInput.ok) {
            return res.status(400).json({
                success: false,
                message: recurrenceInput.message,
                code: 'INVALID_RECURRENCE',
                field: 'recurrence'
            });
        }
        eventData.recurrence = recurrenceInput.recurrence;
        eventData.recurrenceRule = recurrenceInput.recurrenceRule;
        if (eventRecurrenceService.isRecurringFrequency(eventData.recurrence)) {
            const aligned = eventRecurrenceService.alignStartToPattern(
                eventData.startDateTime,
                eventData.endDateTime,
                eventData.recurrence,
                eventData.recurrenceRule
            );
            if (!aligned.ok) {
                return res.status(400).json({
                    success: false,
                    message: aligned.message,
                    code: 'INVALID_RECURRENCE',
                    field: 'recurrence'
                });
            }
            eventData.startDateTime = aligned.startDateTime;
            eventData.endDateTime = aligned.endDateTime;
        }
        
        // Extract custom fields into customFields bucket for persistence
        const { extractCustomFields, flattenCustomFieldsForResponse } = require('../utils/customFieldsExtractor');
        const { standardPayload, customFieldsSet } = extractCustomFields(eventData, Event);
        // Never trust client timestamps: empty/null from create forms fail required validation
        // (Mongoose defaults do not apply when the path is explicitly null).
        delete standardPayload.createdTime;
        delete standardPayload.modifiedTime;
        delete standardPayload.createdBy;
        delete standardPayload.modifiedBy;
        delete standardPayload.organizationId;
        const now = new Date();
        const eventDataFinal = {
            ...standardPayload,
            // Preserve required system fields for Event model after custom-field extraction.
            // The extractor intentionally excludes reserved keys from user payload handling,
            // so we must explicitly carry trusted server-assigned values forward.
            organizationId: eventData.organizationId,
            createdBy: eventData.createdBy,
            modifiedBy: eventData.modifiedBy,
            createdTime: now,
            modifiedTime: now
        };
        if (Object.keys(customFieldsSet).length > 0) {
            eventDataFinal.customFields = customFieldsSet;
        }
        assignResolvedSource(eventDataFinal, 'ui');
        
        // Validate field dependencies (configurable, not hardcoded)
        // NOTE: legacy plural corrective owners removed; corrective accountability is enforced via `correctiveOwnerId`.
        
        const participantAudit = await applyEventParticipants(req, eventDataFinal);
        const event = new Event(eventDataFinal);
        event.auditHistory.push(...participantAudit);
        await event.save();
        
        console.log('Event saved successfully with ID:', event._id, 'eventId:', event.eventId);

        try {
            const { appendRecordActivityLog } = require('../utils/recordActivityLogger');
            await appendRecordActivityLog({
                organizationId: req.user.organizationId,
                moduleKey: 'events',
                recordId: event._id,
                authorId: req.user._id,
                action: 'created',
                message: 'created this event',
                details: {}
            });
        } catch (logErr) {
            console.warn('Record activity log (event create) failed:', logErr?.message || logErr);
        }

        let calendarSyncResult = null;
        try {
            const { safeSyncOnCreate } = require('../services/userCalendarSyncService');
            calendarSyncResult = await safeSyncOnCreate(event, { sendInvites });
        } catch (syncErr) {
            console.warn('[createEvent] user calendar sync failed:', syncErr?.message || syncErr);
        }

        const participantInvites = await sendParticipantInvites({
            event,
            sendInvites,
            calendarResult: calendarSyncResult
        });

        let recurrenceGenerated = 0;
        if (eventRecurrenceService.isRecurringFrequency(event.recurrence)) {
            try {
                recurrenceGenerated = await eventRecurrenceService.startSeries(event);
                const { appendRecordActivityLog } = require('../utils/recordActivityLogger');
                await appendRecordActivityLog({
                    organizationId: req.user.organizationId,
                    moduleKey: 'events',
                    recordId: event._id,
                    authorId: req.user._id,
                    action: 'recurrence_generated',
                    message: `scheduled ${recurrenceGenerated} recurring occurrence(s)`,
                    details: { recurrence: event.recurrence, count: recurrenceGenerated }
                });
            } catch (seriesErr) {
                console.error('[createEvent] recurrence generation failed:', seriesErr?.message || seriesErr);
            }
        }

        // Fire-and-forget domain event for audit assignment (non-blocking)
        emitAuditAssigned({
            eventId: event._id,
            organizationId: req.user.organizationId,
            triggeredBy: req.user._id
        });
        
        const populatedEvent = await Event.findById(event._id)
            .populate('assignedTo', 'firstName lastName email')
            .populate('relatedToId', 'name')
            .populate('createdBy', 'firstName lastName')
            .populate('modifiedBy', 'firstName lastName')
            .populate('linkedFormId', 'name formId formType status')
            .populate('attendees', 'firstName lastName email');
        
        res.status(201).json({
            success: true,
            message: 'Event created successfully.',
            data: flattenCustomFieldsForResponse(populatedEvent),
            recurrenceGenerated,
            conference: calendarSyncResult?.conference || null,
            invitedCount: calendarSyncResult?.invitedCount ?? 0,
            sentInvites: calendarSyncResult?.sentInvites === true,
            participantInvites
        });
    } catch (error) {
        console.error('Error creating event - Full error:', error);
        console.error('Error name:', error.name);
        console.error('Error message:', error.message);
        if (error.errors) {
            console.error('Validation errors:', JSON.stringify(error.errors, null, 2));
        }
        
        res.status(400).json({ 
            success: false,
            message: 'Error creating event.', 
            error: error.message,
            validationErrors: error.errors ? Object.keys(error.errors).map(key => ({
                field: key,
                message: error.errors[key].message
            })) : null
        });
    }
};

// Update an event
exports.updateEvent = async (req, res) => {
    try {
        // Prevent changing organizationId, createdBy, createdTime, eventId
        delete req.body.organizationId;
        delete req.body.createdBy;
        delete req.body.createdTime;
        delete req.body._id;
        delete req.body.__v;
        delete req.body.eventId;
        delete req.body.source;
        delete req.body.calendarSync;

        const sendInvitesFlag = (() => {
            const raw = req.body.sendInvites ?? req.body.notifyParticipants;
            if (raw === false || raw === 'false' || raw === 0 || raw === '0') return false;
            if (raw === true || raw === 'true' || raw === 1 || raw === '1') return true;
            // Default: send when not specified (API clients / older UI)
            return true;
        })();
        delete req.body.sendInvites;
        delete req.body.notifyParticipants;
        const sendInvites = sendInvitesFlag;
        // 'this' | 'following'; absent = legacy (anchor edits apply to the series, occurrence edits to itself)
        const recurrenceScope = ['this', 'following'].includes(req.body.recurrenceScope) ? req.body.recurrenceScope : null;
        delete req.body.recurrenceScope;
        
        // Build query (support both _id and eventId)
        const query = { organizationId: req.user.organizationId, deletedAt: null };
        if (req.params.id.match(/^[0-9a-f]{24}$/i)) {
            query._id = req.params.id;
        } else {
            query.eventId = req.params.id;
        }
        
        // Get current event to track changes for audit
        let currentEvent = await Event.findOne(query);
        if (!currentEvent) {
            return res.status(404).json({ 
                success: false,
                message: 'Event not found.' 
            });
        }
        
        // Disallow edits after approval or closure
        if (currentEvent.auditState === 'approved' || currentEvent.auditState === 'closed') {
            return res.status(403).json({
                success: false,
                message: 'Event cannot be edited after approval or closure.'
            });
        }
        
        // Terminal open edits: non-audit may still change status (reopen / re-label);
        // other field edits remain blocked for terminal categories.
        {
            const cat =
                currentEvent.statusCategory ||
                resolveStatusCategory(currentEvent.status);
            const isTerminal = cat === 'DONE' || cat === 'CANCELLED';
            const onlyStatus =
                req.body.status !== undefined &&
                Object.keys(req.body).every((k) =>
                    ['status', 'cancellationReason'].includes(k)
                );
            if (
                isTerminal &&
                !(
                    onlyStatus &&
                    eventStatusService.allowsManualStatusChange(currentEvent.eventType)
                )
            ) {
                return res.status(403).json({
                    success: false,
                    message: `Event cannot be edited when status is "${currentEvent.status}".`,
                });
            }
        }

        // Status updates:
        // - Non-audit (Meeting, Field Sales Beat): validated vocabulary + category
        // - Audit: strip (use complete/cancel / audit workflow)
        if (req.body.status !== undefined) {
            if (!eventStatusService.allowsManualStatusChange(currentEvent.eventType)) {
                console.warn(
                    `⚠️  Client attempted to set status "${req.body.status}" on audit/system event. Status change ignored.`
                );
                delete req.body.status;
                delete req.body.statusCategory;
            } else {
                const resolved = await eventStatusService.resolveStatusValue(
                    req.user.organizationId,
                    currentEvent.eventType,
                    req.body.status
                );
                if (!resolved.ok) {
                    return res.status(400).json({
                        success: false,
                        message: resolved.message,
                    });
                }
                req.body.status = resolved.value.label;
                req.body.statusCategory = resolved.category;
                // Apply terminal timestamps via shared helper after assign
            }
        }
        
        // Normalize eventType to model enum labels (Meeting), never keys (MEETING)
        if (req.body.eventType && typeof req.body.eventType === 'string') {
            const { EVENT_TYPE_LABEL_BY_KEY, normalizeEventTypeKey } = require('../domain/events/eventStatus');
            const raw = req.body.eventType.trim();
            const key = normalizeEventTypeKey(raw);
            if (key && EVENT_TYPE_LABEL_BY_KEY[key]) {
                req.body.eventType = EVENT_TYPE_LABEL_BY_KEY[key];
            } else if (raw === 'Meeting / Appointment') {
                req.body.eventType = 'Meeting';
            }
        }

        // Internal Audit: relatedToId is locked to the current user's organization
        // Reject any attempt to override, and force to current org when switching to Internal Audit.
        const incomingEventType = req.body.eventType || currentEvent.eventType;
        if (incomingEventType === 'Internal Audit') {
            const desired = String(req.user.organizationId);
            const provided = req.body.relatedToId ? String(req.body.relatedToId).trim() : null;
            
            // Only error if a different organization ID was explicitly provided and it's not empty
            // Allow null, undefined, empty string, or matching org ID
            if (provided && provided !== '' && provided !== 'null' && provided !== 'undefined' && provided !== desired) {
                return res.status(400).json({
                    success: false,
                    message: 'Internal Audit organization is locked and cannot be changed.',
                    code: 'INTERNAL_AUDIT_ORG_LOCKED'
                });
            }
            // Always set to user's organization for Internal Audit
            req.body.relatedToId = req.user.organizationId;
        }
        
        if (req.body.eventType && req.body.eventType !== currentEvent.eventType) {
            const moduleDefForClear = await ModuleDefinition.findOne({
                key: 'events',
                organizationId: req.user.organizationId
            });
            
            if (moduleDefForClear && moduleDefForClear.fields) {
                const allowSelfReviewField = moduleDefForClear.fields.find(f =>
                    f.key && f.key.toLowerCase() === 'allowselfreview'
                );
                if (allowSelfReviewField) {
                    const validationDataForClear = { ...currentEvent.toObject(), ...req.body };
                    const depState = getFieldDependencyState(allowSelfReviewField, validationDataForClear);
                    if (!depState.visible) {
                        req.body.allowSelfReview = false;
                    }
                }

                const reviewerField = moduleDefForClear.fields.find(f =>
                    f.key && f.key.toLowerCase() === 'reviewerid'
                );
                if (reviewerField) {
                    const validationDataForClear = { ...currentEvent.toObject(), ...req.body };
                    const depState = getFieldDependencyState(reviewerField, validationDataForClear);
                    if (!depState.visible) {
                        req.body.reviewerId = null;
                    }
                }

                const correctiveOwnerField = moduleDefForClear.fields.find(f =>
                    f.key && f.key.toLowerCase() === 'correctiveownerid'
                );
                if (correctiveOwnerField) {
                    const validationDataForClear = { ...currentEvent.toObject(), ...req.body };
                    const depState = getFieldDependencyState(correctiveOwnerField, validationDataForClear);
                    if (!depState.visible) {
                        req.body.correctiveOwnerId = null;
                    }
                }
            }
        }
        
        // Normalize meeting participants → User ObjectIds (edit body often sends populated objects)
        if (Array.isArray(req.body.attendees)) {
            req.body.attendees = req.body.attendees
                .map((a) => {
                    if (a == null || a === '') return null;
                    if (typeof a === 'object') return a._id || a.userId || a.id || a.value || null;
                    return a;
                })
                .filter(Boolean);
        } else if (req.body.attendees === null || req.body.attendees === '') {
            req.body.attendees = [];
        }

        let participantAudit = [];
        try {
            participantAudit = await applyEventParticipants(req, req.body, currentEvent);
        } catch (participantErr) {
            if (!participantErr.statusCode) throw participantErr;
            return res.status(participantErr.statusCode).json({ success: false, message: participantErr.message });
        }

        // Status transition via shared helper (audit entry + terminal timestamps)
        if (req.body.status && req.body.status !== currentEvent.status && req.body.statusCategory) {
            eventStatusService.applyStatusTransition(currentEvent, {
                newStatus: req.body.status,
                category: req.body.statusCategory,
                userId: req.user._id,
                reason: req.body.cancellationReason || 'Status updated',
            });
            req.body.completedAt = currentEvent.completedAt;
            req.body.cancelledAt = currentEvent.cancelledAt;
            req.body.cancelledBy = currentEvent.cancelledBy;
            req.body.cancellationReason = currentEvent.cancellationReason;
            req.body.statusCategory = currentEvent.statusCategory;
        }
        
        // If linkedFormId is being updated, check if form is Ready and activate it
        if (req.body.linkedFormId !== undefined) {
            // Handle empty string or null
            if (req.body.linkedFormId === '' || req.body.linkedFormId === null) {
                req.body.linkedFormId = null;
                // Clear formAssignment if form is being unlinked
                req.body.formAssignment = null;
            } else if (req.body.linkedFormId !== currentEvent.linkedFormId?.toString()) {
                const Form = require('../models/Form');
                const linkedForm = await Form.findOne({
                    _id: req.body.linkedFormId,
                    organizationId: req.user.organizationId
                });
                
                if (linkedForm && linkedForm.status === 'Ready') {
                    // Automatically activate the form when linked to an event
                    linkedForm.status = 'Active';
                    linkedForm.modifiedBy = req.user._id;
                    await linkedForm.save();
                    console.log(`Form ${linkedForm._id} automatically activated from Ready to Active`);
                }
                
                // Set formAssignment if not already provided and form is being linked
                if (!req.body.formAssignment || !req.body.formAssignment.assignedAuditor) {
                    req.body.formAssignment = {
                        assignedAuditor: currentEvent.auditorId || currentEvent.assignedTo || req.user._id,
                        dueDate: req.body.endDateTime ? new Date(req.body.endDateTime) : (currentEvent.endDateTime || null),
                        assignedAt: new Date()
                    };
                    console.log('[updateEvent] Auto-set formAssignment:', req.body.formAssignment);
                }
            }
        }
        
        // Track reschedule for audit
        const oldStart = currentEvent.startDateTime;
        const oldEnd = currentEvent.endDateTime;
        const newStart = req.body.startDateTime ? new Date(req.body.startDateTime) : null;
        const newEnd = req.body.endDateTime ? new Date(req.body.endDateTime) : null;
        
        if ((newStart && oldStart && newStart.getTime() !== oldStart.getTime()) ||
            (newEnd && oldEnd && newEnd.getTime() !== oldEnd.getTime())) {
            currentEvent.addAuditEntry('rescheduled', req.user._id, {
                startDateTime: oldStart,
                endDateTime: oldEnd
            }, {
                startDateTime: newStart || oldStart,
                endDateTime: newEnd || oldEnd
            }, {
                reason: req.body.rescheduleReason || 'No reason provided'
            });
        }
        
        // Merge audit history
        const updateData = {
            ...req.body,
            modifiedBy: req.user._id,
            auditHistory: currentEvent.auditHistory
        };

        // Keep audit auditor selection consistent: auditorId is source of truth; mirror to assignedTo for ownership.
        const effectiveEventType = updateData.eventType || currentEvent.eventType;
        const isAuditType = isAuditEventType(effectiveEventType);
        if (isAuditType) {
            const auditorSelection = updateData.auditorId || currentEvent.auditorId || currentEvent.assignedTo;
            if (auditorSelection) {
                updateData.auditorId = auditorSelection;
                updateData.assignedTo = auditorSelection;
            }
            // Ignore any client attempt to set assignedTo directly in audit events.
            if (updateData.assignedTo && updateData.auditorId && String(updateData.assignedTo) !== String(updateData.auditorId)) {
                updateData.assignedTo = updateData.auditorId;
            }
        }
        
        // Validate field dependencies (configurable, not hardcoded)
        // Merge current event data with update data for validation
        const validationData = { ...currentEvent.toObject(), ...updateData };
        // Ensure forced org is reflected in validationData too
        if (effectiveEventType === 'Internal Audit') {
            validationData.relatedToId = req.user.organizationId;
        }
        const moduleDef = await ModuleDefinition.findOne({
            key: 'events',
            organizationId: req.user.organizationId
        });
        
        if (moduleDef && moduleDef.fields) {
            // Validate dependency-driven required fields (no hardcoding of eventType logic)
            const requiredByDependency = [
                { keyLower: 'auditorid', fieldKey: 'auditorId', emptyCheck: (v) => !v },
                { keyLower: 'reviewerid', fieldKey: 'reviewerId', emptyCheck: (v) => !v },
                { keyLower: 'correctiveownerid', fieldKey: 'correctiveOwnerId', emptyCheck: (v) => !v }
            ];

            const validationErrors = [];
            for (const item of requiredByDependency) {
                const f = moduleDef.fields.find(x => x.key && x.key.toLowerCase() === item.keyLower);
                if (!f) continue;
                const depState = getFieldDependencyState(f, validationData);
                if (depState.visible && depState.required) {
                    const v = validationData[item.fieldKey];
                    if (item.emptyCheck(v)) {
                        validationErrors.push({
                            field: item.fieldKey,
                            message: `${f.label || item.fieldKey} is required.`
                        });
                    }
                }
            }

            if (validationErrors.length > 0) {
                return res.status(400).json({
                    success: false,
                    message: 'Validation failed.',
                    error: 'One or more required fields are missing.',
                    validationErrors
                });
            }

            const { validatePicklistDependencyValues } = require('../utils/dependencyEvaluation');
            const picklistErrors = validatePicklistDependencyValues(moduleDef.fields, validationData);
            if (picklistErrors.length > 0) {
                return res.status(400).json({
                    success: false,
                    message: 'Validation failed.',
                    code: 'PICKLIST_DEPENDENCY_VIOLATION',
                    validationErrors: picklistErrors
                });
            }
        }

        // Audit role scope + self-review validation (backend guard; do not rely on UI)
        if (isAuditEventType(effectiveEventType)) {
            const inferredAllowSelfReview =
                validationData.allowSelfReview === true ||
                (validationData.allowSelfReview === undefined && effectiveEventType === 'Internal Audit');

            await validateAuditUserRoleScopes({
                eventType: effectiveEventType,
                requesterOrgId: req.user.organizationId,
                relatedToId: validationData.relatedToId,
                auditorUserId: validationData.assignedTo || validationData.auditorId,
                reviewerUserId: validationData.reviewerId,
                correctiveOwnerUserId: validationData.correctiveOwnerId,
                allowSelfReview: inferredAllowSelfReview
            });
        }

        normalizeEventGeoLocation(validationData);
        const geoValidationError = validateEventGeoLocationPayload(validationData);
        if (geoValidationError) {
            return res.status(400).json(geoValidationError);
        }
        if (Object.prototype.hasOwnProperty.call(updateData, 'geoLocation')) {
            updateData.geoLocation = validationData.geoLocation;
        }

        let splitFromAnchorId = null;
        let detachedFromSeries = null;
        let detachedAnchor = false;
        if (recurrenceScope === 'following' && currentEvent.recurrenceSeriesId && currentEvent.recurrenceIndex > 0) {
            const ruleCheck = eventRecurrenceService.normalizeRecurrenceInput(
                updateData.recurrence ?? currentEvent.recurrence,
                updateData.recurrenceRule ?? currentEvent.recurrenceRule?.toObject?.() ?? currentEvent.recurrenceRule,
                updateData.startDateTime || currentEvent.startDateTime
            );
            if (!ruleCheck.ok) {
                return res.status(400).json({ success: false, message: ruleCheck.message, code: 'INVALID_RECURRENCE', field: 'recurrence' });
            }
            splitFromAnchorId = await eventRecurrenceService.splitSeriesAt(currentEvent, updateData);
            if (splitFromAnchorId) currentEvent = await Event.findOne(query);
        } else if (
            recurrenceScope === 'this' &&
            eventRecurrenceService.isSeriesAnchor(currentEvent) &&
            eventRecurrenceService.hasOccurrenceEdits(currentEvent.toObject(), updateData)
        ) {
            detachedFromSeries = await eventRecurrenceService.detachAnchor(currentEvent);
            detachedAnchor = true;
            delete updateData.recurrence;
            delete updateData.recurrenceRule;
            currentEvent = await Event.findOne(query);
        }

        const seriesPlan = eventRecurrenceService.prepareSeriesUpdate(currentEvent, updateData, {
            forceRegenerate: !!splitFromAnchorId
        });
        if (!seriesPlan.ok) {
            return res.status(400).json({
                success: false,
                message: seriesPlan.message,
                code: 'INVALID_RECURRENCE',
                field: 'recurrence'
            });
        }
        
        // Generic description versioning: store previous description before update.
        if (Object.prototype.hasOwnProperty.call(updateData, 'description')) {
            try {
                const prevDesc = String(currentEvent?.description ?? currentEvent?.customFields?.description ?? '');
                const nextDesc = String(updateData.description ?? '');
                if (prevDesc !== nextDesc) {
                    await Event.updateOne(
                        query,
                        {
                            $push: {
                                descriptionVersions: {
                                    content: prevDesc,
                                    createdAt: new Date(),
                                    createdBy: req.user?._id
                                }
                            }
                        }
                    );
                }
            } catch (versionErr) {
                console.warn('Description version push (event) failed:', versionErr?.message || versionErr);
            }
        }

        const { buildUpdateWithCustomFields, flattenCustomFieldsForResponse } = require('../utils/customFieldsExtractor');
        // updateData already carries auditHistory, so append there (a $push would conflict)
        if (participantAudit.length) {
            updateData.auditHistory = [...(updateData.auditHistory || currentEvent.auditHistory || []), ...participantAudit];
        }
        const $set = buildUpdateWithCustomFields(updateData, Event);

        const updatedEvent = await Event.findOneAndUpdate(
            query,
            { $set },
            { new: true, runValidators: true }
        )
            .populate('assignedTo', 'firstName lastName email')
            .populate('attendees', 'firstName lastName email')
            .populate('auditorId', 'firstName lastName email')
            .populate('reviewerId', 'firstName lastName email')
            .populate('correctiveOwnerId', 'firstName lastName email')
            .populate('relatedToId', 'name')
            .populate('modifiedBy', 'firstName lastName')
            .populate('linkedFormId', 'name formId formType status');

        try {
            const { appendFieldChangeLogs } = require('../utils/recordActivityLogger');
            await appendFieldChangeLogs({
                organizationId: req.user.organizationId,
                moduleKey: 'events',
                recordId: updatedEvent._id,
                authorId: req.user._id,
                previous: currentEvent.toObject ? currentEvent.toObject() : currentEvent,
                updated: updatedEvent.toObject ? updatedEvent.toObject() : updatedEvent,
                updateDataKeys: Object.keys(req.body || {}),
                fieldLabels: moduleDef && Array.isArray(moduleDef.fields) ? moduleDef.fields : undefined
            });
        } catch (logErr) {
            console.warn('Record activity log (event update) failed:', logErr?.message || logErr);
        }

        try {
            const seriesResult = await eventRecurrenceService.applySeriesUpdate(updatedEvent, seriesPlan);
            if (seriesResult.removed || seriesResult.created || seriesResult.propagated || splitFromAnchorId || detachedAnchor) {
                const { appendRecordActivityLog } = require('../utils/recordActivityLogger');
                await appendRecordActivityLog({
                    organizationId: req.user.organizationId,
                    moduleKey: 'events',
                    recordId: updatedEvent._id,
                    authorId: req.user._id,
                    action: 'recurrence_updated',
                    message: splitFromAnchorId
                        ? 'updated this and following events of the recurring series'
                        : detachedAnchor
                            ? 'detached this event from the recurring series'
                            : 'updated the recurring series',
                    details: {
                        ...seriesResult,
                        scope: recurrenceScope,
                        splitFromSeriesId: splitFromAnchorId,
                        newSeriesAnchorId: detachedFromSeries?.promotedId || null
                    }
                });
            }
        } catch (seriesErr) {
            console.error('[updateEvent] recurrence series update failed:', seriesErr?.message || seriesErr);
        }

        let calendarSyncResult = null;
        try {
            const { safeSyncOnUpdate, safeCancelSeriesInstance } = require('../services/userCalendarSyncService');
            if (detachedFromSeries) {
                const promoted = await Event.findOne({ _id: detachedFromSeries.promotedId, organizationId: req.user.organizationId })
                    .select('organizationId assignedTo calendarSync')
                    .lean();
                await safeCancelSeriesInstance(promoted, detachedFromSeries.originalStart);
            }
            if (splitFromAnchorId) {
                await safeSyncOnUpdate({ _id: splitFromAnchorId }, { sendInvites });
            }
            calendarSyncResult = await safeSyncOnUpdate(updatedEvent, { sendInvites });
        } catch (syncErr) {
            console.warn('[updateEvent] user calendar sync failed:', syncErr?.message || syncErr);
        }

        await resetResponsesOnReschedule(updatedEvent, currentEvent);
        const participantInvites = await sendParticipantInvites({
            event: updatedEvent,
            previous: currentEvent,
            sendInvites,
            calendarResult: calendarSyncResult
        });
        
        res.status(200).json({
            success: true,
            message: 'Event updated successfully.',
            data: flattenCustomFieldsForResponse(
                await Event.findById(updatedEvent._id)
                    .populate('assignedTo', 'firstName lastName email')
                    .populate('attendees', 'firstName lastName email')
                    .populate('auditorId', 'firstName lastName email')
                    .populate('reviewerId', 'firstName lastName email')
                    .populate('correctiveOwnerId', 'firstName lastName email')
                    .populate('relatedToId', 'name')
                    .populate('modifiedBy', 'firstName lastName')
                    .populate('linkedFormId', 'name formId formType status')
            ),
            conference: calendarSyncResult?.conference || null,
            invitedCount: calendarSyncResult?.invitedCount ?? 0,
            sentInvites: calendarSyncResult?.sentInvites === true,
            participantInvites
        });
    } catch (error) {
        console.error('Error updating event:', error);
        res.status(400).json({ 
            success: false,
            message: 'Error updating event.', 
            error: error.message 
        });
    }
};

// Delete an event (move to trash; supports both _id and eventId)
exports.deleteEvent = async (req, res) => {
    try {
        const query = { organizationId: req.user.organizationId, deletedAt: null };
        if (req.params.id.match(/^[0-9a-f]{24}$/i)) {
            query._id = req.params.id;
        } else {
            query.eventId = req.params.id;
        }

        const event = await Event.findOne(query)
            .select('_id assignedTo organizationId calendarSync appointment recurrence recurrenceSeriesId recurrenceIndex')
            .lean();
        if (!event) {
            return res.status(404).json({ success: false, message: 'Event not found.' });
        }

        const recurrenceScope = (req.body?.recurrenceScope || req.query?.recurrenceScope) === 'following' ? 'following' : 'this';
        const seriesDelete = await eventRecurrenceService.prepareSeriesDelete(event, recurrenceScope);

        try {
            const { safeSyncOnDelete, safeSyncOnUpdate, safeCancelSeriesInstance } = require('../services/userCalendarSyncService');
            if (seriesDelete.promoted) {
                const promoted = await Event.findOne({ _id: seriesDelete.promoted.promotedId, organizationId: req.user.organizationId })
                    .select('organizationId assignedTo calendarSync')
                    .lean();
                await safeCancelSeriesInstance(promoted, seriesDelete.promoted.originalStart);
            }
            if (seriesDelete.resyncId) {
                await safeSyncOnUpdate({ _id: seriesDelete.resyncId }, { sendInvites: true });
            }
            if (!seriesDelete.skipCalendarDelete) {
                await safeSyncOnDelete(event);
            }
        } catch (syncErr) {
            console.warn('[deleteEvent] user calendar sync failed:', syncErr?.message || syncErr);
        }

        const deletionService = require('../services/deletionService');
        for (const followingId of seriesDelete.trashIds) {
            const followingResult = await deletionService.moveToTrash({
                moduleKey: 'events',
                recordId: followingId,
                organizationId: req.user.organizationId,
                userId: req.user._id,
                appKey: 'platform',
                reason: req.body?.reason,
                cascadeConfirmed: true
            });
            if (!followingResult.ok) {
                console.warn('[deleteEvent] series occurrence trash failed:', followingId, followingResult.message);
            }
        }
        const result = await deletionService.moveToTrash({
            moduleKey: 'events',
            recordId: event._id,
            organizationId: req.user.organizationId,
            userId: req.user._id,
            appKey: 'platform',
            reason: req.body?.reason,
            cascadeConfirmed: !!req.body?.cascadeConfirmed
        });

        if (!result.ok) {
            if (result.blocked) {
                return res.status(400).json({
                    success: false,
                    blocked: true,
                    dependencies: result.dependencies,
                    message: result.message
                });
            }
            return res.status(400).json({
                success: false,
                message: result.message || 'Failed to delete event'
            });
        }

        res.status(200).json({
            success: true,
            message: 'Event moved to trash',
            retentionExpiresAt: result.retentionExpiresAt
        });
    } catch (error) {
        console.error('Error deleting event:', error);
        res.status(500).json({
            success: false,
            message: 'Error deleting event.',
            error: error.message
        });
    }
};

// Bulk delete events (move to trash)
exports.bulkDeleteEvents = async (req, res) => {
    try {
        const { ids } = req.body;
        
        if (!ids || !Array.isArray(ids) || ids.length === 0) {
            return res.status(400).json({ 
                success: false,
                message: 'Please provide an array of event IDs.' 
            });
        }
        
        const query = {
            organizationId: req.user.organizationId,
            deletedAt: null,
            $or: []
        };
        const mongoIds = ids.filter(id => id.match(/^[0-9a-f]{24}$/i));
        const eventIds = ids.filter(id => !id.match(/^[0-9a-f]{24}$/i));
        if (mongoIds.length > 0) query.$or.push({ _id: { $in: mongoIds } });
        if (eventIds.length > 0) query.$or.push({ eventId: { $in: eventIds } });
        
        if (query.$or.length === 0) {
            return res.status(400).json({ success: false, message: 'No valid event IDs provided.' });
        }
        
        const events = await Event.find(query)
            .select('_id assignedTo organizationId calendarSync appointment recurrence recurrenceSeriesId recurrenceIndex')
            .lean();

        try {
            const { safeSyncOnDelete, safeCancelSeriesInstance } = require('../services/userCalendarSyncService');
            for (const ev of events) {
                const seriesDelete = await eventRecurrenceService.prepareSeriesDelete(ev, 'this');
                if (seriesDelete.promoted) {
                    const promoted = await Event.findOne({ _id: seriesDelete.promoted.promotedId, organizationId: req.user.organizationId })
                        .select('organizationId assignedTo calendarSync')
                        .lean();
                    await safeCancelSeriesInstance(promoted, seriesDelete.promoted.originalStart);
                } else {
                    await safeSyncOnDelete(ev);
                }
            }
        } catch (syncErr) {
            console.warn('[bulkDeleteEvents] user calendar sync failed:', syncErr?.message || syncErr);
        }

        const deletionService = require('../services/deletionService');
        const result = await deletionService.bulkMoveToTrash({
            moduleKey: 'events',
            recordIds: events.map((ev) => ev._id),
            organizationId: req.user.organizationId,
            userId: req.user._id,
            appKey: 'platform'
        });
        const movedCount = result.movedCount || 0;

        res.status(200).json({
            success: true,
            message: `Moved ${movedCount} event(s) to trash.`,
            deletedCount: movedCount
        });
    } catch (error) {
        console.error('Error bulk deleting events:', error);
        res.status(500).json({ 
            success: false,
            message: 'Error deleting events.', 
            error: error.message 
        });
    }
};

// Update event status (non-audit types only — category-backed vocabulary)
exports.updateEventStatus = async (req, res) => {
    try {
        let { status, reason } = req.body;
        if (!status || typeof status !== 'string') {
            return res.status(400).json({
                success: false,
                message: 'status is required.',
            });
        }
        status = status.trim();

        const query = { organizationId: req.user.organizationId, deletedAt: null };
        if (req.params.id.match(/^[0-9a-f]{24}$/i)) {
            query._id = req.params.id;
        } else {
            query.eventId = req.params.id;
        }

        const currentEvent = await Event.findOne(query);
        if (!currentEvent) {
            return res.status(404).json({
                success: false,
                message: 'Event not found.',
            });
        }

        if (!eventStatusService.allowsManualStatusChange(currentEvent.eventType)) {
            return res.status(403).json({
                success: false,
                message:
                    'Status for this event type is system-controlled. Use complete/cancel or the audit workflow.',
                code: 'STATUS_MANUAL_NOT_ALLOWED',
            });
        }

        const resolved = await eventStatusService.resolveStatusValue(
            req.user.organizationId,
            currentEvent.eventType,
            status
        );
        if (!resolved.ok) {
            return res.status(400).json({ success: false, message: resolved.message });
        }

        if (resolved.value.label === currentEvent.status) {
            return res.status(200).json({
                success: true,
                message: 'Event status unchanged.',
                data: currentEvent,
            });
        }

        const previousStatus = currentEvent.status;
        eventStatusService.applyStatusTransition(currentEvent, {
            newStatus: resolved.value.label,
            category: resolved.category,
            userId: req.user._id,
            reason: reason || 'Status updated',
        });

        currentEvent.modifiedBy = req.user._id;
        await currentEvent.save();

        try {
            const { appendRecordActivityLog } = require('../utils/recordActivityLogger');
            await appendRecordActivityLog({
                organizationId: req.user.organizationId,
                moduleKey: 'events',
                recordId: currentEvent._id,
                authorId: req.user._id,
                action: 'status_changed',
                details: {
                    field: 'status',
                    fieldLabel: 'Status',
                    from: previousStatus || 'Empty',
                    to: resolved.value.label
                }
            });
        } catch (logErr) {
            console.warn('Record activity log (event status) failed:', logErr?.message || logErr);
        }

        const updatedEvent = await Event.findById(currentEvent._id)
            .populate('assignedTo', 'firstName lastName email')
            .populate('modifiedBy', 'firstName lastName');

        if (updatedEvent?._id) {
            try {
                const { syncDealPlaybookFromActivity } = require('../services/playbookExecutionService');
                await syncDealPlaybookFromActivity({
                    activityId: updatedEvent._id,
                    activityType: 'event',
                    organizationId: req.user.organizationId,
                    activityDoc: updatedEvent,
                });
            } catch (playbookErr) {
                console.error(
                    '[eventController] playbook sync on status failed:',
                    playbookErr?.message || playbookErr
                );
            }
        }

        res.status(200).json({
            success: true,
            message: 'Event status updated successfully.',
            data: updatedEvent,
        });
    } catch (error) {
        console.error('Error updating event status:', error);
        res.status(400).json({
            success: false,
            message: 'Error updating event status.',
            error: error.message,
        });
    }
};

// Get events statistics
exports.getEventStats = async (req, res) => {
    try {
        const organizationId = req.user.organizationId;
        
        // Total events
        const totalEvents = await Event.countDocuments({ organizationId });
        
        // Upcoming events (now onwards; status enum is Planned/Completed/Cancelled)
        const upcomingEvents = await Event.countDocuments({
            organizationId,
            deletedAt: null,
            startDateTime: { $gte: new Date() },
            status: 'Planned'
        });
        
        // Today's events
        const { start: startOfToday, end: endOfToday } = getPresetRange('today');
        const todayEvents = await Event.countDocuments({
            organizationId,
            startDateTime: { $gte: startOfToday, $lte: endOfToday }
        });
        
        // This week's events
        const { start: startOfWeek, end: endOfWeek } = getPresetRange('thisWeek');
        const weekEvents = await Event.countDocuments({
            organizationId,
            startDateTime: { $gte: startOfWeek, $lte: endOfWeek }
        });
        
        // Events by type
        const eventsByType = await Event.aggregate([
            { $match: { organizationId } },
            { $group: { _id: '$eventType', count: { $sum: 1 } } }
        ]);
        
        // Events by status
        const eventsByStatus = await Event.aggregate([
            { $match: { organizationId } },
            { $group: { _id: '$status', count: { $sum: 1 } } }
        ]);
        
        res.status(200).json({
            success: true,
            data: {
                total: totalEvents,
                upcoming: upcomingEvents,
                today: todayEvents,
                thisWeek: weekEvents,
                byType: eventsByType.reduce((acc, item) => {
                    acc[item._id] = item.count;
                    return acc;
                }, {}),
                byStatus: eventsByStatus.reduce((acc, item) => {
                    acc[item._id] = item.count;
                    return acc;
                }, {})
            }
        });
    } catch (error) {
        console.error('Error fetching event stats:', error);
        res.status(500).json({ 
            success: false,
            message: 'Error fetching event statistics.', 
            error: error.message 
        });
    }
};

// Add note to event
exports.addNote = async (req, res) => {
    try {
        const { text } = req.body;
        
        if (!text || !text.trim()) {
            return res.status(400).json({
                success: false,
                message: 'Note text is required'
            });
        }
        
        // Build query (support both _id and eventId)
        const query = { organizationId: req.user.organizationId, deletedAt: null };
        if (req.params.id.match(/^[0-9a-f]{24}$/i)) {
            query._id = req.params.id;
        } else {
            query.eventId = req.params.id;
        }
        
        // Get current event
        const event = await Event.findOne(query);
        if (!event) {
            return res.status(404).json({ 
                success: false,
                message: 'Event not found.' 
            });
        }
        
        // Update notes field (append to existing notes)
        const existingNotes = event.notes || '';
        const newNoteText = existingNotes 
            ? `${existingNotes}\n\n[${formatInTimeZone(new Date(), { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' })}] ${text.trim()}`
            : text.trim();
        
        event.notes = newNoteText;
        
        // Add audit entry for note addition
        event.addAuditEntry('note_added', req.user._id, null, null, {
            noteText: text.trim().substring(0, 100) // Store first 100 chars in metadata
        });
        
        // Update modifiedBy and modifiedTime
        event.modifiedBy = req.user._id;
        event.modifiedTime = new Date();
        
        await event.save();
        
        const populatedEvent = await Event.findById(event._id)
            .populate('assignedTo', 'firstName lastName email')
            .populate('relatedToId', 'name')
            .populate('modifiedBy', 'firstName lastName');
        
        res.status(200).json({
            success: true,
            message: 'Note added successfully.',
            data: populatedEvent
        });
    } catch (error) {
        console.error('Error adding note:', error);
        res.status(400).json({ 
            success: false,
            message: 'Error adding note.', 
            error: error.message 
        });
    }
};

// Export events to CSV
exports.exportEvents = async (req, res) => {
    try {
        const events = await Event.find({ 
            organizationId: req.user.organizationId 
        })
            .populate('assignedTo', 'firstName lastName email')
            .populate('relatedToId', 'name')
            .sort({ startDateTime: -1 })
            .lean();
        
        const csvData = events.map(event => ({
            eventId: event.eventId,
            eventName: event.eventName,
            eventType: event.eventType,
            status: event.status,
            startDateTime: event.startDateTime,
            endDateTime: event.endDateTime,
            location: event.location,
            notes: event.notes || '',
            eventOwner: event.assignedTo ? 
                `${event.assignedTo.firstName} ${event.assignedTo.lastName}` : '',
            relatedOrganization: event.relatedToId ? event.relatedToId.name : '',
            recurrence: event.recurrence || '',
            visibility: event.visibility || 'Internal',
            createdTime: event.createdTime,
            modifiedTime: event.modifiedTime
        }));
        
        res.status(200).json({
            success: true,
            data: csvData
        });
    } catch (error) {
        console.error('Error exporting events:', error);
        res.status(500).json({ 
            success: false,
            message: 'Error exporting events.', 
            error: error.message 
        });
    }
};

// ===== EXECUTION WORKFLOW APIs =====

// Start Event Execution
exports.startEvent = async (req, res) => {
    try {
        const { id } = req.params;
        const { location } = req.body; // Optional: {latitude, longitude, accuracy}
        
        const query = { organizationId: req.user.organizationId, deletedAt: null };
        if (id.match(/^[0-9a-f]{24}$/i)) {
            query._id = id;
        } else {
            query.eventId = id;
        }
        
        const event = await Event.findOne(query);
        if (!event) {
            return res.status(404).json({
                success: false,
                message: 'Event not found.'
            });
        }
        
        // Enforce execution permissions
        const permission = deriveEventActionPermission({
            event: event.toObject ? event.toObject() : event,
            action: 'START_EXECUTION'
        });
        
        if (!permission.allowed) {
            return res.status(403).json({
                error: 'ACTION_NOT_ALLOWED',
                message: permission.reason || 'Action not allowed'
            });
        }
        
        // DEV-ONLY: Assert permission utility was called
        if (process.env.NODE_ENV === 'development') {
            console.assert(
                permission !== undefined,
                '[startEvent] Permission utility must be called before mutation'
            );
        }
        
        // If GEO required, validate location
        if (event.geoRequired) {
            if (!location || !location.latitude || !location.longitude) {
                return res.status(400).json({
                    success: false,
                    message: 'Location is required for GEO-enabled events'
                });
            }
            
            // If event location is not configured, use user's location as initial event location
            if (!event.geoLocation || !event.geoLocation.latitude || !event.geoLocation.longitude) {
                event.geoLocation = {
                    latitude: location.latitude,
                    longitude: location.longitude,
                    radius: event.geoLocation?.radius || 100, // Use existing radius or default to 100m
                    accuracy: location.accuracy || null
                };
            } else {
                // Validate user location against event location
                const validation = geoValidationService.validateLocation(
                    event.geoLocation,
                    location
                );
                
                if (!validation.isValid) {
                    return res.status(400).json({
                        success: false,
                        message: validation.message,
                        distance: validation.distance
                    });
                }
            }
            
            // Update geoLocation with current accuracy if available
            if (location.accuracy) {
                event.geoLocation.accuracy = location.accuracy;
            }
        }
        
        // Status remains 'Planned' during execution (system-controlled)
        // Only transitions to 'Completed' or 'Cancelled' via explicit actions
        event.executionStartTime = new Date();
        // Note: For audit events, auditState is managed separately (Ready to start -> checked_in -> submitted)
        // Do not change auditState here
        
        // Add audit entry for execution start
        event.addAuditEntry('status_changed', req.user._id, null, 'execution_started', {
            location: location,
            deviceInfo: req.headers['user-agent'],
            executionStartTime: event.executionStartTime
        });
        
        event.modifiedBy = req.user._id;
        await event.save();
        
        // Create tracking entry
        if (event.geoRequired && location) {
            await EventTracking.create({
                eventId: event._id,
                organizationId: event.organizationId,
                userId: req.user._id,
                entryType: 'GPS_POINT',
                location: {
                    latitude: location.latitude,
                    longitude: location.longitude,
                    accuracy: location.accuracy
                },
                timestamp: new Date(),
                deviceInfo: {
                    userAgent: req.headers['user-agent']
                }
            });
        }
        
        const populatedEvent = await Event.findById(event._id)
            .populate('assignedTo', 'firstName lastName email')
            .populate('linkedFormId', 'name formId formType status');
        
        res.status(200).json({
            success: true,
            message: 'Event started successfully.',
            data: populatedEvent
        });
    } catch (error) {
        console.error('Error starting event:', error);
        res.status(500).json({
            success: false,
            message: 'Error starting event.',
            error: error.message
        });
    }
};

// Check-In (GEO mode)
exports.checkIn = async (req, res) => {
    try {
        const { id } = req.params;
        const { location, orgIndex } = req.body; // orgIndex for multi-org routes
        
        if (!location || !location.latitude || !location.longitude) {
            return res.status(400).json({
                success: false,
                message: 'Location is required for check-in'
            });
        }
        
        const query = { organizationId: req.user.organizationId, deletedAt: null };
        if (id.match(/^[0-9a-f]{24}$/i)) {
            query._id = id;
        } else {
            query.eventId = id;
        }
        
        const event = await Event.findOne(query);
        if (!event) {
            return res.status(404).json({
                success: false,
                message: 'Event not found.'
            });
        }
        
        if (!event.geoRequired) {
            return res.status(400).json({
                success: false,
                message: 'This event does not require GEO check-in'
            });
        }
        
        // For multi-org routes, validate orgIndex
        let targetLocation = event.geoLocation;
        if (event.isMultiOrg && orgIndex !== undefined) {
            const org = event.orgList.find(o => o.sequence === orgIndex);
            if (!org) {
                return res.status(400).json({
                    success: false,
                    message: 'Invalid organization index'
                });
            }
            // Use org-specific location if available
            // For now, use event location
        }
        
        // If event location is not configured, use user's location as initial event location
        // This allows check-in even if the event location wasn't set during creation
        if (!event.geoLocation || !event.geoLocation.latitude || !event.geoLocation.longitude) {
            event.geoLocation = {
                latitude: location.latitude,
                longitude: location.longitude,
                radius: event.geoLocation?.radius || 100, // Use existing radius or default to 100m
                accuracy: location.accuracy || null
            };
            targetLocation = event.geoLocation;
            // Note: event will be saved at the end of this function
        }
        
        // Validate location
        const validation = geoValidationService.validateLocation(targetLocation, location);
        if (!validation.isValid) {
            return res.status(400).json({
                success: false,
                message: validation.message,
                distance: validation.distance
            });
        }
        
        // Check GPS accuracy
        const accuracyCheck = geoValidationService.checkAccuracy(location.accuracy);
        if (!accuracyCheck.acceptable) {
            return res.status(400).json({
                success: false,
                message: accuracyCheck.message
            });
        }
        
        // Update event
        if (event.isMultiOrg && orgIndex !== undefined) {
            const org = event.orgList.find(o => o.sequence === orgIndex);
            if (org) {
                org.checkIn = {
                    timestamp: new Date(),
                    location: {
                        latitude: location.latitude,
                        longitude: location.longitude
                    }
                };
                org.status = 'IN_PROGRESS';
                event.currentOrgIndex = orgIndex;
            }
        } else {
            event.checkIn = {
                timestamp: new Date(),
                location: {
                    latitude: location.latitude,
                    longitude: location.longitude,
                    accuracy: location.accuracy
                },
                userId: req.user._id
            };
        }
        
        // Status remains 'Planned' during execution (system-controlled)
        // Update audit state for audit events
        const previousAuditState = event.auditState;
        if (event.auditState && ['Internal Audit', 'External Audit — Single Org', 'External Audit Beat'].includes(event.eventType)) {
            event.auditState = 'checked_in';
        }
        
        event.addAuditEntry('status_changed', req.user._id, null, 'checked_in', {
            location: location,
            orgIndex: orgIndex
        });
        
        event.modifiedBy = req.user._id;
        await event.save();
        
        // Sync to Audit App (explicit call for semantic action)
        if (['Internal Audit', 'External Audit — Single Org', 'External Audit Beat'].includes(event.eventType)) {
            try {
                const auditSyncService = require('../services/auditSyncService');
                await auditSyncService.syncAuditAssignmentFromEvent(event);
                await auditSyncService.syncAuditTimelineFromEvent(event, {
                    action: 'CHECK_IN',
                    fromState: previousAuditState || 'Ready to start',
                    toState: 'checked_in',
                    actorId: req.user._id,
                    timestamp: new Date(),
                    meta: {
                        location: location,
                        orgIndex: orgIndex
                    }
                });
            } catch (syncError) {
                // Never throw - log and continue
                console.error('[checkIn] Sync error (non-blocking):', syncError.message);
            }
        }
        
        // Create tracking entry
        await EventTracking.create({
            eventId: event._id,
            organizationId: event.organizationId,
            userId: req.user._id,
            orgIndex: orgIndex || null,
            entryType: 'CHECK_IN',
            location: {
                latitude: location.latitude,
                longitude: location.longitude,
                accuracy: location.accuracy
            },
            timestamp: new Date(),
            deviceInfo: {
                userAgent: req.headers['user-agent']
            }
        });
        
        // Event → Response execution handoff
        // If event has an assigned form, create/update response
        let formResponse = null;
        let formResponseId = null;
        
        if (event.linkedFormId) {
            try {
                const FormResponse = require('../models/FormResponse');
                const Form = require('../models/Form');
                
                // Verify form exists and is active
                const form = await Form.findOne({
                    _id: event.linkedFormId,
                    organizationId: event.organizationId,
                    status: 'Active'
                });
                
                if (form) {
                    // Check if response already exists for this event
                    formResponse = await FormResponse.findOne({
                        formId: event.linkedFormId,
                        organizationId: event.organizationId,
                        'linkedTo.type': 'Event',
                        'linkedTo.id': event._id,
                        executionStatus: { $in: ['Not Started', 'In Progress'] }
                    });
                    
                    if (!formResponse) {
                        // Create new response record
                        console.log('[checkIn] Creating new form response for event:', {
                            eventId: event._id,
                            eventIdField: event.eventId,
                            formId: event.linkedFormId,
                            organizationId: event.organizationId
                        });
                        
                        const frPayload = {
                            formId: event.linkedFormId,
                            organizationId: event.organizationId,
                            submittedBy: req.user._id,
                            submittedAt: new Date(),
                            linkedTo: {
                                type: 'Event',
                                id: event._id // Use event._id (ObjectId) for consistent lookup
                            },
                            executionStatus: 'In Progress',
                            reviewStatus: null, // Review status only applies after submission
                            ipAddress: req.ip || req.connection.remoteAddress,
                            userAgent: req.get('user-agent')
                        };
                        assignResolvedSource(frPayload, 'ui');
                        formResponse = new FormResponse(frPayload);
                        
                        await formResponse.save();
                        console.log('[checkIn] ✅ Created form response:', {
                            responseId: formResponse._id,
                            linkedToId: formResponse.linkedTo.id,
                            linkedToIdType: typeof formResponse.linkedTo.id
                        });
                        
                        // Update event metadata with form response ID
                        if (!event.metadata) {
                            event.metadata = {};
                        }
                        if (!event.metadata.formResponses) {
                            event.metadata.formResponses = [];
                        }
                        if (!event.metadata.formResponses.includes(formResponse._id.toString())) {
                            event.metadata.formResponses.push(formResponse._id.toString());
                        }
                        await event.save();
                    } else {
                        // Update existing response to In Progress if it was Not Started
                        if (formResponse.executionStatus === 'Not Started') {
                            formResponse.executionStatus = 'In Progress';
                            await formResponse.save();
                        }
                    }
                    
                    formResponseId = formResponse._id.toString();
                }
            } catch (formError) {
                console.error('Error creating form response during check-in:', formError);
                // Don't fail check-in if form response creation fails
                // Log error but continue with check-in success
            }
        }
        
        res.status(200).json({
            success: true,
            message: 'Checked in successfully.',
            data: event,
            warning: accuracyCheck.warning ? accuracyCheck.message : null,
            formResponseId: formResponseId, // Include response ID for frontend redirect
            hasForm: !!event.linkedFormId
        });
    } catch (error) {
        console.error('Error checking in:', error);
        res.status(500).json({
            success: false,
            message: 'Error checking in.',
            error: error.message
        });
    }
};

// Check-Out (GEO mode)
exports.checkOut = async (req, res) => {
    try {
        const { id } = req.params;
        const { location, orgIndex } = req.body;
        
        const query = { organizationId: req.user.organizationId, deletedAt: null };
        if (id.match(/^[0-9a-f]{24}$/i)) {
            query._id = id;
        } else {
            query.eventId = id;
        }
        
        const event = await Event.findOne(query);
        if (!event) {
            return res.status(404).json({
                success: false,
                message: 'Event not found.'
            });
        }
        
        // Allow checkout for both GEO and non-GEO events (after form submission)
        // For non-GEO events, checkout is allowed when status is CHECKOUT_PENDING
        if (!event.geoRequired && event.status !== 'CHECKOUT_PENDING') {
            return res.status(400).json({
                success: false,
                message: 'Check-out is only available after form submission'
            });
        }
        
        // Update event
        if (event.isMultiOrg && orgIndex !== undefined) {
            const org = event.orgList.find(o => o.sequence === orgIndex);
            if (org) {
                org.checkOut = {
                    timestamp: new Date(),
                    location: location ? {
                        latitude: location.latitude,
                        longitude: location.longitude
                    } : null
                };
                org.status = 'COMPLETED';
                org.completedAt = new Date();
            }
        } else {
            event.checkOut = {
                timestamp: new Date(),
                location: location ? {
                    latitude: location.latitude,
                    longitude: location.longitude,
                    accuracy: location.accuracy
                } : null,
                userId: req.user._id
            };
        }
        
        // Status remains 'Planned' during execution (system-controlled)
        // Only transitions to 'Completed' or 'Cancelled' via explicit actions
        event.modifiedBy = req.user._id;
        
        // Calculate execution duration (time from check-in to check-out, or from start to check-out)
        const checkoutTime = new Date();
        if (event.checkIn && event.checkIn.timestamp) {
            // Calculate from check-in to check-out
            const timeSpent = Math.floor((checkoutTime - event.checkIn.timestamp) / 1000);
            event.timeSpent = (event.timeSpent || 0) + timeSpent;
        } else if (event.executionStartTime) {
            // Calculate from execution start to check-out
            const timeSpent = Math.floor((checkoutTime - event.executionStartTime) / 1000);
            event.timeSpent = (event.timeSpent || 0) + timeSpent;
        }
        
        // Set execution end time
        event.executionEndTime = checkoutTime;
        
        event.addAuditEntry('status_changed', req.user._id, previousStatus, 'CHECKED_OUT', {
            location: location,
            orgIndex: orgIndex
        });
        
        await event.save();
        
        // Create tracking entry
        if (location) {
            await EventTracking.create({
                eventId: event._id,
                organizationId: event.organizationId,
                userId: req.user._id,
                orgIndex: orgIndex || null,
                entryType: 'CHECK_OUT',
                location: {
                    latitude: location.latitude,
                    longitude: location.longitude,
                    accuracy: location.accuracy
                },
                timestamp: new Date(),
                deviceInfo: {
                    userAgent: req.headers['user-agent']
                }
            });
        }
        
        res.status(200).json({
            success: true,
            message: 'Checked out successfully.',
            data: event
        });
    } catch (error) {
        console.error('Error checking out:', error);
        res.status(500).json({
            success: false,
            message: 'Error checking out.',
            error: error.message
        });
    }
};

// Submit Audit Form
exports.submitAudit = async (req, res) => {
    try {
        const { id } = req.params;
        const { formResponseId, orgIndex } = req.body;
        
        if (!formResponseId) {
            return res.status(400).json({
                success: false,
                message: 'Form response ID is required'
            });
        }
        
        const FormResponse = require('../models/FormResponse');
        
        // Verify form response exists and belongs to event's form
        const formResponse = await FormResponse.findOne({
            _id: formResponseId,
            organizationId: req.user.organizationId
        });
        
        if (!formResponse) {
            return res.status(404).json({
                success: false,
                message: 'Form response not found'
            });
        }
        
        const query = { organizationId: req.user.organizationId, deletedAt: null };
        if (id.match(/^[0-9a-f]{24}$/i)) {
            query._id = id;
        } else {
            query.eventId = id;
        }
        
        const event = await Event.findOne(query);
        if (!event) {
            return res.status(404).json({
                success: false,
                message: 'Event not found.'
            });
        }
        
        // Validate event type
        if (!['Internal Audit', 'External Audit — Single Org', 'External Audit Beat'].includes(event.eventType)) {
            return res.status(400).json({
                success: false,
                message: 'This event type does not support audit submission'
            });
        }
        
        // Validate form response belongs to event's linked form
        if (formResponse.formId.toString() !== event.linkedFormId?.toString()) {
            return res.status(400).json({
                success: false,
                message: 'Form response does not match event\'s linked form'
            });
        }
        
        // Validate check-in for GEO events
        if (event.geoRequired) {
            if (event.isMultiOrg && orgIndex !== undefined) {
                const org = event.orgList.find(o => o.sequence === orgIndex);
                if (!org || !org.checkIn || !org.checkIn.timestamp) {
                    return res.status(400).json({
                        success: false,
                        message: 'Please check in before submitting audit'
                    });
                }
            } else {
                if (!event.checkIn || !event.checkIn.timestamp) {
                    return res.status(400).json({
                        success: false,
                        message: 'Please check in before submitting audit'
                    });
                }
            }
        }
        
        // Check if form response has failures (needs corrective action)
        const hasFailures = formResponse.responseDetails?.some(detail => detail.passFail === 'Fail');
        
        // Automatically create corrective actions for all failed questions
        if (hasFailures) {
            const Form = require('../models/Form');
            const form = await Form.findById(event.linkedFormId);
            
            if (form) {
                // Helper function to find question in form structure
                const findQuestionInForm = (form, questionId) => {
                    if (!form.sections || !Array.isArray(form.sections)) {
                        return { question: null, section: null, subsection: null };
                    }
                    
                    for (const section of form.sections) {
                        // Check section-level questions
                        if (section.questions && Array.isArray(section.questions)) {
                            for (const question of section.questions) {
                                if (question.questionId === questionId) {
                                    return { question, section, subsection: null };
                                }
                            }
                        }
                        
                        // Check subsection-level questions
                        if (section.subsections && Array.isArray(section.subsections)) {
                            for (const subsection of section.subsections) {
                                if (subsection.questions && Array.isArray(subsection.questions)) {
                                    for (const question of subsection.questions) {
                                        if (question.questionId === questionId) {
                                            return { question, section, subsection };
                                        }
                                    }
                                }
                            }
                        }
                    }
                    
                    return { question: null, section: null, subsection: null };
                };
                
                // Get all failed questions
                const failedQuestions = formResponse.responseDetails.filter(detail => detail.passFail === 'Fail');
                
                // Initialize correctiveActions array if it doesn't exist
                if (!formResponse.correctiveActions) {
                    formResponse.correctiveActions = [];
                }
                
                // Create corrective action for each failed question
                for (const failedDetail of failedQuestions) {
                    // Check if corrective action already exists for this question
                    const existingAction = formResponse.correctiveActions.find(
                        action => action.questionId === failedDetail.questionId
                    );
                    
                    if (!existingAction) {
                        // Find question in form to get question text and section info
                        const { question, section } = findQuestionInForm(form, failedDetail.questionId);
                        
                        // Create new corrective action
                        const correctiveAction = {
                            eventId: event._id,
                            responseId: formResponse._id,
                            sectionId: failedDetail.sectionId || (section ? section.sectionId : null),
                            questionId: failedDetail.questionId,
                            questionText: question ? question.questionText : 'Unknown Question',
                            auditorFinding: failedDetail.answer ? String(failedDetail.answer) : '',
                            managerAction: {
                                comment: '',
                                proof: [],
                                status: 'open',
                                addedBy: null,
                                addedAt: null
                            },
                            auditorVerification: {
                                approved: false,
                                comment: '',
                                verifiedBy: null,
                                verifiedAt: null
                            }
                        };
                        
                        formResponse.correctiveActions.push(correctiveAction);
                    }
                }
                
                // Save form response with corrective actions
                await formResponse.save();
                
                // Notify the single corrective owner (explicit accountability)
                if (event.correctiveOwnerId) {
                    const User = require('../models/User');
                    const owner = await User.findById(event.correctiveOwnerId).select('email firstName lastName').lean();
                    // TODO: Implement notification service
                    console.log(`[Corrective Action] Created ${failedQuestions.length} corrective action(s) for event ${event.eventId}. Corrective Owner:`,
                        owner?.email || String(event.correctiveOwnerId));
                } else {
                    console.warn('[Corrective Action] Event has failures but no correctiveOwnerId set:', {
                        eventId: event._id,
                        eventIdField: event.eventId
                    });
                }
            }
        }
        
        // Update audit state - always set to submitted, then auto check-out
        event.auditState = 'submitted';
        
        // Auto check-out the event on form submission
        const checkoutTime = new Date();
        if (event.isMultiOrg && orgIndex !== undefined) {
            const org = event.orgList.find(o => o.sequence === orgIndex);
            if (org) {
                org.checkOut = {
                    timestamp: checkoutTime,
                    location: org.checkIn?.location || null
                };
            }
        } else {
            event.checkOut = {
                timestamp: checkoutTime,
                location: event.checkIn?.location || null,
                userId: req.user._id
            };
        }
        
        // Calculate execution duration
        if (event.checkIn && event.checkIn.timestamp) {
            const timeSpent = Math.floor((checkoutTime - event.checkIn.timestamp) / 1000);
            event.timeSpent = (event.timeSpent || 0) + timeSpent;
        }
        event.executionEndTime = checkoutTime;
        
        // Update auditState based on failures (status remains 'Planned' during workflow)
        if (hasFailures && formResponse.status === 'Pending Corrective Action') {
            event.auditState = 'pending_corrective';
            // Status remains 'Planned' - will transition to 'Completed' when audit workflow completes
        } else {
            // No failures - go directly to needs_review (auditor can approve/reject)
            // This allows auditor to review even when there are no failures
            event.auditState = 'needs_review';
            // Status remains 'Planned' - will transition to 'Completed' when approved
        }
        
        // Ensure correctiveOwnerId exists for audit events with failures
        if (hasFailures && !event.correctiveOwnerId) {
            console.warn('[submitAudit] Event has failures but no correctiveOwnerId set:', {
                eventId: event._id,
                eventIdField: event.eventId
            });
        }
        
        // Link form response to event (store in metadata)
        if (!event.metadata) {
            event.metadata = {};
        }
        if (!event.metadata.formResponses) {
            event.metadata.formResponses = [];
        }
        if (!event.metadata.formResponses.includes(formResponseId)) {
            event.metadata.formResponses.push(formResponseId);
        }
        
        // For multi-org, mark current org as completed
        if (event.isMultiOrg && orgIndex !== undefined) {
            const org = event.orgList.find(o => o.sequence === orgIndex);
            if (org) {
                org.status = 'COMPLETED';
                org.completedAt = new Date();
            }
        }
        
        const previousAuditState = 'checked_in';
        event.addAuditEntry('status_changed', req.user._id, 'checked_in', event.auditState, {
            formResponseId: formResponseId,
            orgIndex: orgIndex,
            hasFailures: hasFailures,
            autoCheckedOut: true
        });
        
        event.modifiedBy = req.user._id;
        await event.save();
        
        // Sync to Audit App (explicit call for semantic action)
        try {
            const auditSyncService = require('../services/auditSyncService');
            await auditSyncService.syncAuditAssignmentFromEvent(event);
            await auditSyncService.syncAuditTimelineFromEvent(event, {
                action: 'SUBMIT',
                fromState: previousAuditState,
                toState: event.auditState,
                actorId: req.user._id,
                timestamp: new Date(),
                meta: {
                    formResponseId: formResponseId,
                    orgIndex: orgIndex,
                    hasFailures: hasFailures,
                    autoCheckedOut: true
                }
            });
        } catch (syncError) {
            // Never throw - log and continue
            console.error('[submitAudit] Sync error (non-blocking):', syncError.message);
        }
        
        res.status(200).json({
            success: true,
            message: hasFailures 
                ? 'Audit submitted. Corrective actions required.' 
                : 'Audit submitted successfully.',
            data: event,
            requiresCorrective: hasFailures
        });
    } catch (error) {
        console.error('Error submitting audit:', error);
        res.status(500).json({
            success: false,
            message: 'Error submitting audit.',
            error: error.message
        });
    }
};

// Approve Audit
exports.approveAudit = async (req, res) => {
    try {
        const { id } = req.params;
        
        const query = { organizationId: req.user.organizationId, deletedAt: null };
        if (id.match(/^[0-9a-f]{24}$/i)) {
            query._id = id;
        } else {
            query.eventId = id;
        }
        
        const event = await Event.findOne(query);
        if (!event) {
            return res.status(404).json({
                success: false,
                message: 'Event not found.'
            });
        }
        
        // Validate event type
        if (!['Internal Audit', 'External Audit — Single Org', 'External Audit Beat'].includes(event.eventType)) {
            return res.status(400).json({
                success: false,
                message: 'This event type does not support audit approval.'
            });
        }
        
        // Validate current state
        if (event.auditState !== 'needs_review') {
            return res.status(400).json({
                success: false,
                message: `Event is not in 'needs_review' state. Current state: ${event.auditState}`
            });
        }
        
        // Authorization: Only event owner (auditor) can approve
        if (event.assignedTo.toString() !== req.user._id.toString()) {
            return res.status(403).json({
                success: false,
                message: 'Only the event owner (auditor) can approve this audit.'
            });
        }
        
        // Get all form responses linked to this event
        const FormResponse = require('../models/FormResponse');
        const eventResponses = await FormResponse.find({
            'linkedTo.type': 'Event',
            'linkedTo.id': event._id,
            organizationId: req.user.organizationId
        });
        
        // Update event state: approved -> immediately closed -> Completed
        const previousState = event.auditState;
        const previousStatus = event.status;
        event.auditState = 'approved';
        event.modifiedBy = req.user._id;
        
        // Immediately transition to closed
        event.auditState = 'closed';
        
        // Set status to Completed (system-controlled transition)
        event.status = 'Completed';
        event.completedAt = new Date();
        
        await event.save();
        
        // Sync to Audit App (explicit call for semantic action)
        try {
            const auditSyncService = require('../services/auditSyncService');
            await auditSyncService.syncAuditAssignmentFromEvent(event);
            await auditSyncService.syncAuditTimelineFromEvent(event, {
                action: 'APPROVE',
                fromState: previousState,
                toState: 'closed',
                actorId: req.user._id,
                timestamp: new Date(),
                meta: {
                    approvedBy: req.user._id,
                    completedAt: event.completedAt
                }
            });
        } catch (syncError) {
            // Never throw - log and continue
            console.error('[approveAudit] Sync error (non-blocking):', syncError.message);
        }
        
        // Make all form responses read-only by marking them as approved and closed
        for (const response of eventResponses) {
            if (response.executionStatus === 'Submitted') {
                response.approved = true;
                response.approvedBy = req.user._id;
                response.approvedAt = new Date();
                // Set review status to Closed
                response.reviewStatus = 'Closed';
                await response.save();
            }
        }
        
        // Add audit entry for status change
        event.addAuditEntry('status_changed', req.user._id, previousStatus, 'Completed', {
            action: 'approved',
            approvedBy: req.user._id,
            auditState: 'closed',
            completedAt: event.completedAt
        });
        await event.save();
        
        const populatedEvent = await Event.findById(event._id)
            .populate('assignedTo', 'firstName lastName email')
            .populate('relatedToId', 'name')
            .populate('modifiedBy', 'firstName lastName');
        
        res.status(200).json({
            success: true,
            message: 'Audit approved and closed successfully.',
            data: populatedEvent
        });
    } catch (error) {
        console.error('Error approving audit:', error);
        res.status(500).json({
            success: false,
            message: 'Error approving audit.',
            error: error.message
        });
    }
};

// Reject Audit
exports.rejectAudit = async (req, res) => {
    try {
        const { id } = req.params;
        const { reason } = req.body; // Optional rejection reason
        
        const query = { organizationId: req.user.organizationId, deletedAt: null };
        if (id.match(/^[0-9a-f]{24}$/i)) {
            query._id = id;
        } else {
            query.eventId = id;
        }
        
        const event = await Event.findOne(query);
        if (!event) {
            return res.status(404).json({
                success: false,
                message: 'Event not found.'
            });
        }
        
        // Validate event type
        if (!['Internal Audit', 'External Audit — Single Org', 'External Audit Beat'].includes(event.eventType)) {
            return res.status(400).json({
                success: false,
                message: 'This event type does not support audit rejection.'
            });
        }
        
        // Validate current state
        if (event.auditState !== 'needs_review') {
            return res.status(400).json({
                success: false,
                message: `Event is not in 'needs_review' state. Current state: ${event.auditState}`
            });
        }
        
        // Authorization: Only event owner (auditor) can reject
        if (event.assignedTo.toString() !== req.user._id.toString()) {
            return res.status(403).json({
                success: false,
                message: 'Only the event owner (auditor) can reject this audit.'
            });
        }
        
        // Get all form responses linked to this event
        const FormResponse = require('../models/FormResponse');
        const eventResponses = await FormResponse.find({
            'linkedTo.type': 'Event',
            'linkedTo.id': event._id,
            organizationId: req.user.organizationId
        });
        
        // Reopen all corrective actions (set status back to 'open')
        let reopenedCount = 0;
        for (const response of eventResponses) {
            if (response.correctiveActions && Array.isArray(response.correctiveActions)) {
                for (const correctiveAction of response.correctiveActions) {
                    if (correctiveAction.eventId && 
                        correctiveAction.eventId.toString() === event._id.toString() &&
                        correctiveAction.managerAction.status === 'completed') {
                        correctiveAction.managerAction.status = 'open';
                        // Clear verification
                        correctiveAction.auditorVerification.approved = false;
                        correctiveAction.auditorVerification.comment = '';
                        correctiveAction.auditorVerification.verifiedBy = null;
                        correctiveAction.auditorVerification.verifiedAt = null;
                        reopenedCount++;
                    }
                }
                await response.save();
            }
        }
        
        // Update event state
        // Status remains 'Planned' when rejected (can be retried)
        const previousState = event.auditState;
        event.auditState = 'rejected';
        event.modifiedBy = req.user._id;
        await event.save();
        
        // Sync to Audit App (explicit call for semantic action)
        try {
            const auditSyncService = require('../services/auditSyncService');
            await auditSyncService.syncAuditAssignmentFromEvent(event);
            await auditSyncService.syncAuditTimelineFromEvent(event, {
                action: 'REJECT',
                fromState: previousState,
                toState: 'rejected',
                actorId: req.user._id,
                timestamp: new Date(),
                meta: {
                    rejectedBy: req.user._id,
                    reason: reason || 'No reason provided',
                    reopenedCorrectiveActions: reopenedCount
                }
            });
        } catch (syncError) {
            // Never throw - log and continue
            console.error('[rejectAudit] Sync error (non-blocking):', syncError.message);
        }
        
        // Add audit entry
        event.addAuditEntry('status_changed', req.user._id, previousState, 'rejected', {
            action: 'rejected',
            rejectedBy: req.user._id,
            reason: reason || 'No reason provided',
            reopenedCorrectiveActions: reopenedCount
        });
        await event.save();
        
        // Notify corrective owner
        if (event.correctiveOwnerId) {
            const User = require('../models/User');
            const owner = await User.findById(event.correctiveOwnerId).select('email firstName lastName').lean();
            // TODO: Implement notification service
            console.log(`[Audit Rejection] Event ${event.eventId} rejected. Reopened ${reopenedCount} corrective action(s). Corrective Owner:`,
                owner?.email || String(event.correctiveOwnerId));
        }
        
        const populatedEvent = await Event.findById(event._id)
            .populate('assignedTo', 'firstName lastName email')
            .populate('relatedToId', 'name')
            .populate('modifiedBy', 'firstName lastName');
        
        res.status(200).json({
            success: true,
            message: `Audit rejected. ${reopenedCount} corrective action(s) reopened.`,
            data: populatedEvent,
            reopenedCount: reopenedCount
        });
    } catch (error) {
        console.error('Error rejecting audit:', error);
        res.status(500).json({
            success: false,
            message: 'Error rejecting audit.',
            error: error.message
        });
    }
};

// Move to Next Org (Multi-org routes)
exports.moveToNextOrg = async (req, res) => {
    try {
        const { id } = req.params;
        
        const query = { organizationId: req.user.organizationId, deletedAt: null };
        if (id.match(/^[0-9a-f]{24}$/i)) {
            query._id = id;
        } else {
            query.eventId = id;
        }
        
        const event = await Event.findOne(query);
        if (!event) {
            return res.status(404).json({
                success: false,
                message: 'Event not found.'
            });
        }
        
        if (!event.isMultiOrg) {
            return res.status(400).json({
                success: false,
                message: 'This is not a multi-organization route event'
            });
        }
        
        const currentIndex = event.currentOrgIndex || 0;
        const nextIndex = currentIndex + 1;
        
        if (nextIndex >= event.orgList.length) {
            return res.status(400).json({
                success: false,
                message: 'All organizations in route have been visited'
            });
        }
        
        event.currentOrgIndex = nextIndex;
        event.modifiedBy = req.user._id;
        
        event.addAuditEntry('status_changed', req.user._id, 
            `Org ${currentIndex}`, `Org ${nextIndex}`, {
            action: 'MOVE_TO_NEXT_ORG'
        });
        
        await event.save();
        
        res.status(200).json({
            success: true,
            message: 'Moved to next organization.',
            data: event,
            currentOrg: event.orgList[nextIndex]
        });
    } catch (error) {
        console.error('Error moving to next org:', error);
        res.status(500).json({
            success: false,
            message: 'Error moving to next organization.',
            error: error.message
        });
    }
};

// Create Order (Field Sales Beat)
exports.createOrder = async (req, res) => {
    try {
        const { id } = req.params;
        const { orderData, orgIndex } = req.body;
        
        const query = { organizationId: req.user.organizationId, deletedAt: null };
        if (id.match(/^[0-9a-f]{24}$/i)) {
            query._id = id;
        } else {
            query.eventId = id;
        }
        
        const event = await Event.findOne(query);
        if (!event) {
            return res.status(404).json({
                success: false,
                message: 'Event not found.'
            });
        }
        
        if (event.eventType !== 'Field Sales Beat') {
            return res.status(400).json({
                success: false,
                message: 'Orders can only be created for Field Sales Beat events'
            });
        }
        
        // Validate check-in if GEO required
        if (event.geoRequired) {
            if (event.isMultiOrg && orgIndex !== undefined) {
                const org = event.orgList.find(o => o.sequence === orgIndex);
                if (!org || !org.checkIn || !org.checkIn.timestamp) {
                    return res.status(400).json({
                        success: false,
                        message: 'Please check in before creating order'
                    });
                }
            } else {
                if (!event.checkIn || !event.checkIn.timestamp) {
                    return res.status(400).json({
                        success: false,
                        message: 'Please check in before creating order'
                    });
                }
            }
        }
        
        // Determine target org
        let targetOrgId = event.relatedToId; // Single org
        if (event.isMultiOrg && orgIndex !== undefined) {
            const org = event.orgList.find(o => o.sequence === orgIndex);
            if (!org) {
                return res.status(400).json({
                    success: false,
                    message: 'Invalid organization index'
                });
            }
            targetOrgId = org.organizationId;
        }
        
        // Create order
        const order = await EventOrder.create({
            eventId: event._id,
            organizationId: event.organizationId,
            targetOrgId: targetOrgId,
            orderType: 'ORDER',
            orderData: orderData,
            amount: orderData.amount || null,
            currency: orderData.currency || 'USD',
            status: 'CONFIRMED',
            createdBy: req.user._id
        });
        
        // Update KPI actuals
        event.kpiActuals = event.kpiActuals || {};
        event.kpiActuals.orderCount = (event.kpiActuals.orderCount || 0) + 1;
        event.kpiActuals.orderValue = (event.kpiActuals.orderValue || 0) + (orderData.amount || 0);
        event.kpiActuals.ordersCreated = (event.kpiActuals.ordersCreated || 0) + 1;
        
        event.modifiedBy = req.user._id;
        await event.save();
        
        res.status(201).json({
            success: true,
            message: 'Order created successfully.',
            data: order
        });
    } catch (error) {
        console.error('Error creating order:', error);
        res.status(500).json({
            success: false,
            message: 'Error creating order.',
            error: error.message
        });
    }
};

// Complete Event - System-controlled status transition
exports.completeEvent = async (req, res) => {
    try {
        const { id } = req.params;
        
        const query = { organizationId: req.user.organizationId, deletedAt: null };
        if (id.match(/^[0-9a-f]{24}$/i)) {
            query._id = id;
        } else {
            query.eventId = id;
        }
        
        const event = await Event.findOne(query);
        if (!event) {
            return res.status(404).json({
                success: false,
                message: 'Event not found.'
            });
        }
        
        // Enforce execution permissions
        const permission = deriveEventActionPermission({
            event: event.toObject ? event.toObject() : event,
            action: 'COMPLETE_EXECUTION'
        });
        
        if (!permission.allowed) {
            return res.status(403).json({
                error: 'ACTION_NOT_ALLOWED',
                message: permission.reason || 'Action not allowed'
            });
        }
        
        // DEV-ONLY: Assert permission utility was called
        if (process.env.NODE_ENV === 'development') {
            console.assert(
                permission !== undefined,
                '[completeEvent] Permission utility must be called before mutation'
            );
        }
        
        // Already completed (idempotent - return success)
        if (isDoneStatus(event.status) || event.statusCategory === 'DONE') {
            return res.status(200).json({
                success: true,
                message: 'Event is already completed.',
                data: event
            });
        }
        
        // Validate all orgs completed for multi-org routes
        if (event.isMultiOrg) {
            const incompleteOrgs = event.orgList.filter(o => o.status !== 'COMPLETED');
            if (incompleteOrgs.length > 0) {
                return res.status(400).json({
                    success: false,
                    message: `Please complete all organizations in route. ${incompleteOrgs.length} remaining.`
                });
            }
        }
        
        const terminal = await eventStatusService.getDefaultTerminalStatus(
            req.user.organizationId,
            event.eventType,
            'DONE'
        );

        const previousStatus = event.status;
        eventStatusService.applyStatusTransition(event, {
            newStatus: terminal.label,
            category: 'DONE',
            userId: req.user._id,
            reason: 'Event manually completed',
        });
        
        event.modifiedBy = req.user._id;
        await event.save();

        try {
            const { appendRecordActivityLog } = require('../utils/recordActivityLogger');
            await appendRecordActivityLog({
                organizationId: req.user.organizationId,
                moduleKey: 'events',
                recordId: event._id,
                authorId: req.user._id,
                action: 'status_changed',
                details: {
                    field: 'status',
                    fieldLabel: 'Status',
                    from: previousStatus || 'Empty',
                    to: terminal.label
                }
            });
        } catch (logErr) {
            console.warn('Record activity log (event complete) failed:', logErr?.message || logErr);
        }

        try {
            const { syncDealPlaybookFromActivity } = require('../services/playbookExecutionService');
            await syncDealPlaybookFromActivity({
                activityId: event._id,
                activityType: 'event',
                organizationId: req.user.organizationId,
                activityDoc: event
            });
        } catch (playbookErr) {
            console.error('[eventController] playbook sync on complete failed:', playbookErr?.message || playbookErr);
        }
        
        res.status(200).json({
            success: true,
            message: 'Event completed successfully.',
            data: event
        });
    } catch (error) {
        console.error('Error completing event:', error);
        res.status(500).json({
            success: false,
            message: 'Error completing event.',
            error: error.message
        });
    }
};

// Cancel Event - System-controlled status transition
exports.cancelEvent = async (req, res) => {
    try {
        const { id } = req.params;
        const { reason } = req.body; // Optional cancellation reason
        
        const query = { organizationId: req.user.organizationId, deletedAt: null };
        if (id.match(/^[0-9a-f]{24}$/i)) {
            query._id = id;
        } else {
            query.eventId = id;
        }
        
        const event = await Event.findOne(query);
        if (!event) {
            return res.status(404).json({
                success: false,
                message: 'Event not found.'
            });
        }
        
        // Authorization: Only event owner or admin can cancel
        const isOwner = event.assignedTo.toString() === req.user._id.toString();
        const isAdmin = req.user.role === 'admin' || req.user.role === 'Admin';
        
        if (!isOwner && !isAdmin) {
            return res.status(403).json({
                success: false,
                message: 'Only event owner or admin can cancel this event.'
            });
        }
        
        // Enforce execution permissions
        const permission = deriveEventActionPermission({
            event: event.toObject ? event.toObject() : event,
            action: 'CANCEL_EXECUTION'
        });
        
        if (!permission.allowed) {
            return res.status(403).json({
                error: 'ACTION_NOT_ALLOWED',
                message: permission.reason || 'Action not allowed'
            });
        }
        
        // DEV-ONLY: Assert permission utility was called
        if (process.env.NODE_ENV === 'development') {
            console.assert(
                permission !== undefined,
                '[cancelEvent] Permission utility must be called before mutation'
            );
        }
        
        // Already cancelled (idempotent - return success)
        if (isCancelledStatus(event.status) || event.statusCategory === 'CANCELLED') {
            return res.status(200).json({
                success: true,
                message: 'Event is already cancelled.',
                data: event
            });
        }
        
        const terminal = await eventStatusService.getDefaultTerminalStatus(
            req.user.organizationId,
            event.eventType,
            'CANCELLED'
        );

        const previousStatus = event.status;
        eventStatusService.applyStatusTransition(event, {
            newStatus: terminal.label,
            category: 'CANCELLED',
            userId: req.user._id,
            reason: reason || 'Event cancelled',
        });
        
        event.modifiedBy = req.user._id;
        await event.save();

        try {
            const { appendRecordActivityLog } = require('../utils/recordActivityLogger');
            await appendRecordActivityLog({
                organizationId: req.user.organizationId,
                moduleKey: 'events',
                recordId: event._id,
                authorId: req.user._id,
                action: 'status_changed',
                details: {
                    field: 'status',
                    fieldLabel: 'Status',
                    from: previousStatus || 'Empty',
                    to: terminal.label
                }
            });
        } catch (logErr) {
            console.warn('Record activity log (event cancel) failed:', logErr?.message || logErr);
        }
        
        res.status(200).json({
            success: true,
            message: 'Event cancelled successfully.',
            data: event
        });
    } catch (error) {
        console.error('Error cancelling event:', error);
        res.status(500).json({
            success: false,
            message: 'Error cancelling event.',
            error: error.message
        });
    }
};

exports.getEventsListMeta = async (req, res) => {
    try {
        const query = buildEventsListQuery(req);
        const meta = await fetchListMeta(Event, query, { updatedAtField: 'modifiedTime' });
        sendListMetaResponse(res, meta);
    } catch (error) {
        console.error('[getEventsListMeta] error:', error);
        res.status(500).json({ success: false, message: 'Failed to fetch events list meta' });
    }
};
