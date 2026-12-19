import appRouter from '@/router';
import { getNotificationRoute, validateRoute } from '@/utils/notificationRouteMap';

/**
 * Resolve a tab path for a notification entity, or null when unavailable.
 *
 * @param {string} appKey
 * @param {{ type?: string, id?: string, title?: string, name?: string, caseId?: string }} entity
 * @param {string} [eventType]
 * @returns {string|null}
 */
export function getNotificationPath(appKey, entity, eventType) {
  const route = getNotificationRoute(appKey, entity, eventType);
  if (!route || !validateRoute(appRouter, route)) {
    return null;
  }
  try {
    const resolved = appRouter.resolve(route);
    // Prefer fullPath so query deep-links (e.g. internal chat ?spaceId=&messageId=) survive.
    return resolved.fullPath || resolved.path || null;
  } catch {
    return null;
  }
}

/**
 * @param {{ title?: string, name?: string, caseId?: string }} [entity]
 */
export function buildNotificationOpenTabOptions(entity) {
  const recordName = entity?.title || entity?.name || entity?.caseId;
  return recordName
    ? { title: recordName, params: { name: recordName }, insertAdjacent: true }
    : { insertAdjacent: true };
}

/**
 * @param {string} appKey
 * @param {{ type?: string, id?: string, title?: string, name?: string, caseId?: string }} entity
 * @param {string} [eventType]
 * @returns {boolean}
 */
export function canNavigateFromNotification(appKey, entity, eventType) {
  return !!getNotificationPath(appKey, entity, eventType);
}
