import type { HealthStatus } from './contracts.mts';
export type QueueReport = {
  revision: number;
  minutes: number;
  next: number;
  last: number | null;
  ready: boolean;
  state: 'running' | 'queued' | 'idle' | 'failed';
  canCancel: boolean;
  totals: HealthStatus['jobs'];
};
export type InstallationReport = {
  channel: 'stable' | 'prerelease' | 'unknown';
  timeZone: string;
  ready: boolean;
  users: number;
  requests: number;
  pending: number;
  completed: number;
  checkedServices: number;
  unhealthy: number;
  update?: { tag: string; newer: boolean };
};
