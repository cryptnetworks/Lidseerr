import type { Source } from '../shared/contracts.mts';
import {
  serviceHostname,
  publicServiceHost,
  servicePort,
} from '../shared/service-address.mts';
import { isIPv4 } from 'node:net';
import { lstatSync, readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';

export function secret(file: string) {
  const info = lstatSync(file);
  if (
    !isAbsolute(file) ||
    !info.isFile() ||
    info.mode & 0o077 ||
    info.size > 4096 ||
    info.uid !== process.getuid?.()
  )
    throw Error('Use an absolute path to an owner-only credential file.');
  const value = readFileSync(file, 'utf8').trim();
  if (!/^[!-~]{1,4096}$/.test(value)) throw Error('Invalid credential file.');
  return value;
}

export async function bytes(response: Response, max: number) {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw Error('Upstream unavailable');
  }
  return boundedBytes(response.body, max);
}

export async function boundedBytes(
  body: AsyncIterable<Uint8Array>,
  max: number,
) {
  let length = 0;
  const chunks = [];
  for await (const chunk of body) {
    length += chunk.length;
    if (length > max) throw Error('Upstream size limit');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

// Check the unparsed authority. URL normalisation would otherwise accept
// escaped names, dot segments, or an empty port, and discard explicit :80.
export function canonicalNamedAddress(
  name: Source,
  address: string,
): string | undefined {
  if (address.length > 2048) return;
  const match =
    /^(https?):\/\/([a-zA-Z0-9.-]+)(?::([1-9]\d{0,4}))?((?:\/[a-zA-Z0-9_-]+)*\/?)$/.exec(
      address,
    );
  if (!match) return;
  const [, protocol, raw, explicit, path] = match;
  const host = serviceHostname(name, raw);
  if (!host || Number(explicit) > 65535) return;
  const ssl = protocol === 'https';
  const web = ssl ? '443' : '80';
  // A URL with a domain follows web port conventions. A short service
  // name always stores its port so an explicit :80 or :443 survives reload.
  const port = host.includes('.')
    ? explicit === web
      ? undefined
      : explicit
    : (explicit ?? servicePort(name, ssl));
  return (
    protocol +
    '://' +
    host +
    (port ? ':' + port : '') +
    path.replace(/\/?$/, '/')
  );
}

export function serviceDestination(
  name: Source,
  address: string,
  key: string,
  http = false,
  publicHost = '',
) {
  const base = canonicalNamedAddress(name, address);
  if (!publicHost && !base) return privateDestination(address, key, http);
  if (!base || !key || (!http && base.startsWith('http:')))
    throw Error('Invalid operator configuration');
  const url = new URL(base);
  if (
    publicHost &&
    (http ||
      url.protocol !== 'https:' ||
      publicServiceHost(name, publicHost) !== publicHost ||
      url.hostname !== publicHost)
  )
    throw Error(
      'Public access requires approval for this exact HTTPS hostname.',
    );
  return url;
}

// Keep an approval, queue or library selection from following the same
// name across the public/private DNS boundary. Legacy scopes stay unchanged.
export function serviceIdentity({
  base,
  publicHost,
}: {
  base: string;
  publicHost?: string;
}) {
  return publicHost ? 'public:' + base : base;
}

export function privateDestination(address: string, key: string, http = false) {
  const raw =
    /^https?:\/\/([0-9.]+)(?::([1-9]\d{0,4}))?(?:\/[a-zA-Z0-9_-]+)*\/?$/.exec(
      address,
    );
  if (!raw || !isIPv4(raw[1])) throw Error('Invalid operator configuration');
  const url = new URL(address);
  const host = url.hostname;
  const local = host === '127.0.0.1';
  const lan = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host);
  if (
    !isIPv4(host) ||
    (!local && !lan) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !/^\/(?:[a-zA-Z0-9_-]+\/)*$/.test(url.pathname) ||
    (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && (local || http))) ||
    !key
  )
    throw Error('Invalid operator configuration');
  return url;
}
