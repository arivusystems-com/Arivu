export type RsvpStatus = 'pending' | 'accepted' | 'declined' | 'tentative';

const KEYS: Record<RsvpStatus, string> = {
  pending: 'events.participantsRsvpPending',
  accepted: 'events.participantsRsvpAccepted',
  declined: 'events.participantsRsvpDeclined',
  tentative: 'events.participantsRsvpTentative'
};

export const rsvpLabelKey = (status: RsvpStatus): string => KEYS[status] ?? KEYS.pending;
