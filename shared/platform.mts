import type { Player } from './library-sync.mts';

export const players: readonly Player[] = ['Plex', 'Jellyfin', 'Navidrome'];

export type PlatformStatus = {
  source: Player | '';
  revision: number;
  conflict: boolean;
};
