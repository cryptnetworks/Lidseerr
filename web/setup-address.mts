import type { Source } from '../shared/contracts.mts';

type Endpoint = { host: string; port: string; ssl: boolean; base: string };
const ports = { Plex: 32400, Jellyfin: 8920, Navidrome: 4533, Lidarr: 8686 };

export function defaults(name: Source): Endpoint {
  return { host: '', port: String(ports[name]), ssl: true, base: '' };
}

function dockerHost(name: Source, host: string) {
  return name === 'Lidarr' && host === 'lidarr';
}

// A pasted Docker address can reuse the selected application port. Never
// inherit an implicit web port when switching from an IPv4 destination.
export function hostFields(name: Source, host: string, current: Endpoint) {
  if (
    dockerHost(name, host) &&
    (!current.port ||
      (current.host !== host && ['80', '443'].includes(current.port)))
  )
    return { host, port: String(ports.Lidarr) };
  return { host, port: current.port };
}

// Avoid URL normalization of alternate IPv4 forms, user information,
// escaped separators and relative path components.
export function splitAddress(
  name: Source,
  value: string,
  current = defaults(name),
): Endpoint | undefined {
  const parts =
    /^(?:(https?):\/\/)?((?:\d{1,3}\.){3}\d{1,3}|lidarr)(?::([1-9]\d{0,4}))?((?:\/[a-z0-9_-]+)*\/?)$/i.exec(
      value.trim(),
    );
  if (!parts) return;
  const [, scheme, host, port, path] = parts;
  const named = dockerHost(name, host);
  if (host.toLowerCase() === 'lidarr' && !named) return;
  const ssl = scheme ? scheme.toLowerCase() === 'https' : current.ssl;
  return {
    host,
    ssl,
    port:
      port ??
      (scheme && !named
        ? ssl
          ? '443'
          : '80'
        : hostFields(name, host, current).port),
    base: path.replace(/\/$/, ''),
  };
}

function privateIPv4(host: string) {
  return (
    /^(?:\d{1,3}\.){3}\d{1,3}$/.test(host) &&
    /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host) &&
    host
      .split('.')
      .every((part) => Number(part) <= 255 && String(Number(part)) === part)
  );
}

export function address(name: Source, { host, port, ssl, base }: Endpoint) {
  const named = dockerHost(name, host);
  if (
    (!named && !privateIPv4(host)) ||
    !/^[1-9]\d{0,4}$/.test(port) ||
    Number(port) > 65535 ||
    !/^(?:\/[a-z0-9_-]+)*\/?$/i.test(base)
  )
    return;
  const standard = ssl ? '443' : '80';
  const url =
    (ssl ? 'https://' : 'http://') +
    host +
    (!named && port === standard ? '' : ':' + port) +
    base;
  return url.length <= 2048 ? url : undefined;
}
