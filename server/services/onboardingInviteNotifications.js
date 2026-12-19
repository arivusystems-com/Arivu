'use strict';

const Notification = require('../models/Notification');
const { deliverNotificationSSE } = require('./notificationSSEDeliver');
const { serializeEntityForClient } = require('../utils/notificationEntityDisplay');

function displayName(user) {
  const name = [user?.firstName, user?.lastName].filter(Boolean).join(' ').trim();
  return name || user?.email || 'A teammate';
}

function inviteeEntity(invitee) {
  if (!invitee?._id) return undefined;
  return {
    type: 'USER',
    id: invitee._id,
    title: displayName(invitee)
  };
}

async function createInAppNotification({ userId, organizationId, eventType, title, body, appKey = 'SALES', entity }) {
  if (!userId || !organizationId) return null;

  const storedEntity = entity?.type && entity?.id
    ? {
        type: String(entity.type),
        id: entity.id,
        ...(entity.title ? { title: String(entity.title) } : {})
      }
    : undefined;

  const doc = await Notification.create({
    userId,
    organizationId,
    appKey,
    sourceAppKey: appKey,
    eventType,
    title,
    body,
    channel: 'IN_APP',
    priority: 'NORMAL',
    source: 'SYSTEM',
    ...(storedEntity ? { entity: storedEntity } : {})
  });

  try {
    await deliverNotificationSSE({
      userId,
      organizationId,
      appKey,
      payload: {
        id: String(doc._id),
        appKey,
        eventType,
        title,
        body,
        priority: 'NORMAL',
        entity: serializeEntityForClient(doc.entity),
        createdAt: doc.createdAt
      }
    });
  } catch (err) {
    console.warn('[onboardingInviteNotifications] SSE deliver failed:', err.message);
  }

  return doc;
}

async function notifyInviterInviteAccepted({ inviterId, invitee, organizationId }) {
  if (!inviterId || !invitee) return;

  const name = displayName(invitee);
  await createInAppNotification({
    userId: inviterId,
    organizationId,
    eventType: 'ONBOARDING_INVITE_ACCEPTED',
    title: 'Invitation accepted',
    body: `${name} accepted your invitation and joined the workspace.`,
    entity: inviteeEntity(invitee)
  });
}

async function notifyInviterMemberReady({ inviterId, invitee, organizationId }) {
  if (!inviterId || !invitee) return;

  const name = displayName(invitee);
  await createInAppNotification({
    userId: inviterId,
    organizationId,
    eventType: 'ONBOARDING_MEMBER_READY',
    title: 'Teammate is ready',
    body: `${name} completed getting started.`,
    entity: inviteeEntity(invitee)
  });
}

async function notifyInviterStalledInvite({ inviterId, invitee, organizationId }) {
  if (!inviterId || !invitee) return;

  const name = displayName(invitee);
  await createInAppNotification({
    userId: inviterId,
    organizationId,
    eventType: 'ONBOARDING_INVITE_STALLED',
    title: 'Invitation pending',
    body: `${name} has not accepted your invitation yet. Consider sending a reminder.`,
    entity: inviteeEntity(invitee)
  });
}

module.exports = {
  notifyInviterInviteAccepted,
  notifyInviterMemberReady,
  notifyInviterStalledInvite,
  createInAppNotification
};
