import type { Source } from '../shared/contracts.mts';
import { dockerName, servicePort } from '../shared/service-address.mts';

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

// A pasted Docker address can reuse the selected application port. Never
// inherit an implicit web port when switching from an IPv4 destination.
export function hostFields(
  name: Source,
  host: string,
  current: Endpoint,
  ssl = current.ssl,
) {
  if (
    host === dockerName(name) &&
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
  const parts =
    /^(?:(https?):\/\/)?([a-z0-9.]+)(?::([1-9]\d{0,4}))?((?:\/[a-z0-9_-]+)*\/?)$/i.exec(
      value.trim(),
    );
  if (!parts) return;
  const [, scheme, host, port, path] = parts;
  const named = host === dockerName(name);
  if (!named && !ipv4.test(host)) return;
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
        : hostFields(name, host, current, ssl).port),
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
  const named = host === dockerName(name);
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
