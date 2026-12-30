import type { Source } from '../shared/contracts.mts';
import {
  dockerName,
  serviceHostname,
  servicePort,
} from '../shared/service-address.mts';

type Endpoint = { host: string; port: string; ssl: boolean; base: string };
const ipv4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;

export function defaults(name: Source): Endpoint {
  return { host: '', port: servicePort(name, true), ssl: true, base: '' };
}

// Pasting a scheme and toggling SSL both switch Jellyfin's default port.
// A manually chosen nonstandard port stays in place.
export function sslFields(name: Source, ssl: boolean, current: Endpoint) {
  const standard = current.port === servicePort(name, current.ssl);
  return { ssl, port: standard ? servicePort(name, ssl) : current.port };
}

// Preserve a chosen port while typing. When switching to a built-in
// Docker alias, replace implicit web ports with the service default.
export function hostFields(
  name: Source,
  host: string,
  current: Endpoint,
  ssl = current.ssl,
) {
  if (
    host.toLowerCase() === dockerName(name) &&
    (!current.port ||
      (current.host !== host && ['80', '443'].includes(current.port)))
  )
    return { host, port: servicePort(name, ssl) };
  return { host, port: sslFields(name, ssl, current).port };
}

// Avoid URL normalization of alternate IPv4 forms, user information,
// escaped separators and relative path components.
export function splitAddress(
  name: Source,
  value: string,
  current = defaults(name),
): Endpoint | undefined {
  if (value.length > 2048 || /\p{Cc}/u.test(value)) return;
  const parts =
    /^(?:(https?):\/\/)?([a-z0-9.-]+)(?::([1-9]\d{0,4}))?((?:\/[a-z0-9_-]+)*\/?)$/i.exec(
      value.trim(),
    );
  if (!parts) return;
  const [, scheme, raw, port, path] = parts;
  const host = privateIPv4(raw) ? raw : serviceHostname(name, raw);
  if (!host || Number(port) > 65535) return;
  const ssl = scheme ? scheme.toLowerCase() === 'https' : current.ssl;
  // A full URL to a dotted host often points to a reverse proxy. A short
  // name instead targets the service directly, like the Docker aliases.
  let implicit = hostFields(name, host, current, ssl).port;
  if (scheme && host.includes('.')) implicit = ssl ? '443' : '80';
  else if (scheme && (!implicit || ['80', '443'].includes(implicit)))
    implicit = servicePort(name, ssl);
  return {
    host,
    ssl,
    port: port ?? implicit,
    base: path.replace(/\/$/, ''),
  };
}

function privateIPv4(host: string) {
  return (
    ipv4.test(host) &&
    /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host) &&
    host
      .split('.')
      .every((part) => Number(part) <= 255 && String(Number(part)) === part)
  );
}

export function address(name: Source, { host, port, ssl, base }: Endpoint) {
  const canonical = privateIPv4(host) ? host : serviceHostname(name, host);
  if (
    !canonical ||
    !/^[1-9]\d{0,4}$/.test(port) ||
    Number(port) > 65535 ||
    !/^(?:\/[a-z0-9_-]+)*\/?$/i.test(base)
  )
    return;
  const standard = ssl ? '443' : '80';
  const url =
    (ssl ? 'https://' : 'http://') +
    canonical +
    (canonical.includes('.') && port === standard ? '' : ':' + port) +
    base;
  return url.length <= 2048 ? url : undefined;
}
