import { describe, expect, it } from 'vitest';
import { getNotificationRoute } from '@/utils/notificationRouteMap';

const USERS_ACCESS_ROUTE = {
  name: 'settings',
  query: { tab: 'users-access' },
};

describe('getNotificationRoute onboarding invite notifications', () => {
  it('opens Users & access for invite events that have no entity', () => {
    expect(getNotificationRoute('SALES', null, 'ONBOARDING_INVITE_ACCEPTED')).toEqual(USERS_ACCESS_ROUTE);
    expect(getNotificationRoute('SALES', undefined, 'ONBOARDING_MEMBER_READY')).toEqual(USERS_ACCESS_ROUTE);
    expect(getNotificationRoute('CORE', {}, 'ONBOARDING_INVITE_STALLED')).toEqual(USERS_ACCESS_ROUTE);
  });

  it('opens Users & access for USER entities', () => {
    expect(getNotificationRoute('SALES', { type: 'USER', id: 'abc123' })).toEqual(USERS_ACCESS_ROUTE);
  });

  it('still requires entity type and id for record notifications', () => {
    expect(getNotificationRoute('SALES', null)).toBeNull();
    expect(getNotificationRoute('SALES', { type: 'TASK' })).toBeNull();
    expect(getNotificationRoute('SALES', { type: 'TASK', id: 'task-1' })).toEqual({
      name: 'task-detail',
      params: { id: 'task-1' },
    });
  });
});
