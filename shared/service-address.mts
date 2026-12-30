import type { Source } from './contracts.mts';

// The built-in Docker aliases are reserved for their respective services.
const names = {
  Lidarr: 'lidarr',
  Plex: 'plex',
  Jellyfin: 'jellyfin',
  Navidrome: 'navidrome',
} as const satisfies Record<Source, string>;

export function dockerName(name: Source) {
  return names[name];
}

// Check the raw authority before URL parsing can expand alternate IPv4
// forms, discard control characters or turn Unicode into an ASCII hostname.
export function serviceHostname(name: Source, raw: string): string | undefined {
  if (raw.length > 253 || !/^[a-z0-9.-]+$/i.test(raw)) return;
  const host = raw.toLowerCase();
  const labels = host.split('.');
  if (
    labels.some(
      (label) =>
        label.startsWith('xn--') ||
        !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label),
    ) ||
    /^(?:\d+|0x[0-9a-f]*|localhost)$/.test(labels.at(-1)!) ||
    (host !== dockerName(name) &&
      Object.values(names).some((alias) => alias === host))
  )
    return;
  return host;
}

// Public access requires a full domain name. The server also checks the
// actual addresses before making any connection.
export function publicServiceHost(
  name: Source,
  raw: string,
): string | undefined {
  const host = serviceHostname(name, raw);
  if (
    !host ||
    !/\.[a-z]{2,63}$/.test(host) ||
    /\.(?:internal|local|lan|home|arpa|onion|invalid)$/.test(host)
  )
    return;
  return host;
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
