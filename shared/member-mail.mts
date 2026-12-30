export const personalEvents = {
  approved: 'Approved requests',
  declined: 'Declined requests',
  hold: 'Import holds',
  finished: 'Imported albums',
  recovered: 'Recovered imports',
  issue: 'Replies and status changes on your issues',
  release: 'New releases from artists you follow',
};
export type MemberEvent = keyof typeof personalEvents;
export type Personal = {
  revision: number;
  available: boolean;
  push: boolean;
  verified: boolean;
  recovery: boolean;
  pending: boolean;
  events: MemberEvent[];
  email: boolean;
  details: boolean;
  devices: { id: number; name: string; active: boolean }[];
  history: {
    id: number;
    event: MemberEvent | 'test';
    channel: 'Email' | 'Push';
    state: string;
    time: number;
    attempts: number;
  }[];
};
export type MailConfig = {
  help: string;
  enabled: boolean;
  available: boolean;
  revision: number;
};
