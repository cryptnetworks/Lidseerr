import type { User } from './contracts.mts';
export const permissions = {
  request: 'Request albums and EPs',
  review: 'Approve and decline requests',
  advanced: 'Choose advanced request options',
  issues: 'Report and discuss issues',
  manageIssues: 'Manage member issues',
  lists: 'Save artists and albums',
  blocklist: 'Manage blocked music',
  recent: 'Show recent requests on Discover',
  accounts: 'Invite new listeners',
  settings: 'Edit the application name',
  history: 'View request history across members',
};
export type Permission = keyof typeof permissions;
export type Overrides = { grants?: Permission[]; denials?: Permission[] };
export function can(
  user: Pick<User, 'role'> & Overrides,
  permission: Permission,
): boolean {
  if (user.role === 'admin') return true;
  if (user.denials?.includes(permission)) return false;
  if (user.grants?.includes(permission)) return true;
  return (
    ['request', 'issues', 'lists', 'recent'].includes(permission) ||
    (user.role === 'moderator' &&
      ['review', 'manageIssues', 'blocklist', 'history'].includes(permission))
  );
}
