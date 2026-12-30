import type { Source } from './contracts.mts';

// The UI and server must agree on the exact Docker alias and the port
// selected when a short URL omits one.
const names = {
  Lidarr: 'lidarr',
  Plex: 'plex',
  Jellyfin: 'jellyfin',
  Navidrome: 'navidrome',
} as const satisfies Record<Source, string>;

export function dockerName(name: Source) {
  return names[name];
}

export function servicePort(name: Source, ssl: boolean): string {
  switch (name) {
    case 'Lidarr':
      return '8686';
    case 'Plex':
      return '32400';
    case 'Jellyfin':
      return ssl ? '8920' : '8096';
    case 'Navidrome':
      return '4533';
  }
}
