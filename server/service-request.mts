import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIPv4 } from 'node:net';
import os from 'node:os';
import type { Source } from '../shared/contracts.mts';
import {
  dockerName,
  publicServiceHost,
  serviceHostname,
} from '../shared/service-address.mts';
import { publicIPv4 } from './public-ip.mts';
import { boundedBytes, bytes } from './remote.mts';

const dockerDNS = '127.0.0.11';
const privateV4 = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;

type Scope = 'Docker' | 'private' | 'public';

export class ServiceDnsError extends Error {
  readonly scope: Scope;

  constructor(message: string, scope: Scope = 'Docker') {
    super(message);
    this.scope = scope;
  }

  hint(source: Source) {
    if (this.scope === 'public')
      return `The approved ${source} domain must use HTTPS and resolve only to public IPv4 addresses. Check DNS on the Lidseerr server.`;
    if (this.scope === 'private')
      return `${source} must resolve to one private IPv4 address other than Lidseerr’s own. For a public server, use HTTPS and approve the exact domain.`;
    return `Docker must resolve ${dockerName(source)} to one private container on a shared network. Check the service name and network.`;
  }
}

export function dockerPeer(source: Source, signal: AbortSignal) {
  return resolvePeer(dockerName(source), signal, 'Docker');
}

// Query the exact name in DNS without expanding search domains. The built-in
// Docker names stay restricted to Docker DNS and an attached private subnet.
async function resolvePeer(host: string, signal: AbortSignal, scope: Scope) {
  signal.throwIfAborted();
  const docker = scope === 'Docker';
  const servers = dns.getServers();
  const unavailable = () =>
    new ServiceDnsError(scope + ' DNS unavailable', scope);
  if (!servers.length || (docker && !servers.includes(dockerDNS)))
    throw unavailable();
  const resolver = new dns.Resolver({ timeout: 2000, tries: 1 });
  const cancel = () => resolver.cancel();
  signal.addEventListener('abort', cancel, { once: true });
  let answers: string[];
  try {
    resolver.setServers(docker ? [dockerDNS] : servers);
    answers = await resolver.resolve4(host);
  } catch {
    throw unavailable();
  } finally {
    signal.removeEventListener('abort', cancel);
    signal.throwIfAborted();
  }
  const [peer] = answers;
  const invalid = () =>
    new ServiceDnsError('Invalid ' + scope + ' peer', scope);
  // A public HTTPS domain may have several A records. Validate the entire
  // set, including non-selected addresses, before pinning the first one.
  if (scope === 'public') {
    if (!answers.length || !answers.every(publicIPv4)) throw invalid();
  } else if (answers.length !== 1 || !isIPv4(peer) || !privateV4.test(peer))
    throw invalid();
  const attached = docker ? new BlockList() : undefined;
  for (const network of Object.values(os.networkInterfaces())) {
    for (const nic of network ?? []) {
      if (nic.family !== 'IPv4') continue;
      if (answers.includes(nic.address)) throw invalid();
      if (attached && !nic.internal && nic.cidr && privateV4.test(nic.address))
        attached.addSubnet(nic.address, Number(nic.cidr.split('/')[1]));
    }
  }
  if (attached && !attached.check(peer)) throw invalid();
  return peer;
}

type Write = { method: 'POST' | 'PUT'; body: string };

export function lidarrRequest(
  url: URL,
  key: string,
  timeout: number,
  max: number,
  write?: Write,
  publicHost = '',
) {
  return serviceRequest(
    'Lidarr',
    url,
    {
      'X-Api-Key': key,
      ...(write && { 'Content-Type': 'application/json' }),
    },
    timeout,
    max,
    write,
    publicHost,
  );
}

// Callers validate the base with serviceDestination and allowlist the route.
// Apply the same deadline and byte limit to literal and named destinations.
export async function serviceRequest(
  source: Source,
  url: URL,
  headers: Record<string, string>,
  timeout: number,
  max: number,
  payload?: Write | { method: 'POST'; body: URLSearchParams },
  publicHost = '',
) {
  const signal = AbortSignal.timeout(timeout);
  if (
    publicHost &&
    (url.protocol !== 'https:' ||
      url.hostname !== publicHost ||
      publicServiceHost(source, publicHost) !== publicHost)
  )
    throw new ServiceDnsError('Invalid public service destination', 'public');
  if (isIPv4(url.hostname)) {
    if (url.hostname !== '127.0.0.1' && !privateV4.test(url.hostname))
      throw new ServiceDnsError('Invalid private service address', 'private');
    const response = await fetch(url, {
      redirect: 'error',
      signal,
      headers,
      ...payload,
    });
    return {
      data: await bytes(response, max),
      type: response.headers.get('content-type'),
    };
  }

  const host = serviceHostname(source, url.hostname);
  if (!host) throw new ServiceDnsError('Invalid service hostname', 'private');
  // Connect once to the checked literal. Preserve Host and certificate name
  // for TLS, with no second DNS lookup, connection reuse, or redirect.
  const peer =
    host === dockerName(source)
      ? await dockerPeer(source, signal)
      : await resolvePeer(host, signal, publicHost ? 'public' : 'private');
  const client = url.protocol === 'https:' ? https : http;
  const response = await new Promise<http.IncomingMessage>(
    (resolve, reject) => {
      const request = client.request(
        {
          hostname: peer,
          port: url.port || (url.protocol === 'https:' ? 443 : 80),
          servername: url.hostname,
          rejectUnauthorized: true,
          path: url.pathname + url.search,
          method: payload?.method ?? 'GET',
          headers: { ...headers, Host: url.host },
          agent: false,
          signal,
        },
        resolve,
      );
      request.on('error', reject);
      request.end(payload?.body.toString());
    },
  );
  if (
    !response.statusCode ||
    response.statusCode < 200 ||
    response.statusCode >= 300
  ) {
    response.destroy();
    throw Error('Upstream unavailable');
  }
  return {
    data: await boundedBytes(response, max),
    type: response.headers['content-type'],
  };
}
