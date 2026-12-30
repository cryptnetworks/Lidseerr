import type { Source } from './contracts.mts';

export type Player = Exclude<Source, 'Lidarr'>;
export type Playback = {
  source: Player;
  state: 'playable' | 'unavailable' | 'unknown';
  reason?: 'stale' | 'identity' | 'tracks' | 'offline' | 'edition';
  link?: string;
};
export type LibraryState = {
  source: Player;
  revision: string;
  libraries: number;
  player: string;
  hours: number;
  state:
    'never' | 'scanning' | 'ok' | 'offline' | 'removed' | 'limit' | 'stale';
  checked?: number;
  next?: number;
  cancelling?: boolean;
  albums: number;
  indexed: number;
  changed: number;
};
export type SyncStatus = { services: LibraryState[] };
export const maxShares = 8;
