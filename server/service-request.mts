import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIPv4 } from 'node:net';
import os from 'node:os';
import type { Source } from '../shared/contracts.mts';
import { dockerName } from '../shared/service-address.mts';
import { boundedBytes, bytes } from './remote.mts';

const dockerDNS = '127.0.0.11';
const privateV4 = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;

export class DockerPeerError extends Error {
  hint(source: Source) {
    return `Docker must resolve ${dockerName(source)} to one private container on a shared network. Check the service name and network.`;
  }
}

// Only the fixed service name in Docker's embedded DNS is eligible. Never
// ask a host resolver to expand search domains or select an alternate peer.
export async function dockerPeer(
  source: Source,
  signal: AbortSignal,
): Promise<string> {
  signal.throwIfAborted();
  if (!dns.getServers().includes(dockerDNS))
    throw new DockerPeerError('Docker DNS unavailable');
  const resolver = new dns.Resolver({ timeout: 2000, tries: 1 });
  resolver.setServers([dockerDNS]);
  const cancel = () => resolver.cancel();
  signal.addEventListener('abort', cancel, { once: true });
  let answers: string[];
  try {
    answers = await resolver.resolve4(dockerName(source));
  } catch {
    throw new DockerPeerError('Docker DNS unavailable');
  } finally {
    signal.removeEventListener('abort', cancel);
    signal.throwIfAborted();
  }
  const [peer] = answers;
  if (answers.length !== 1 || !isIPv4(peer) || !privateV4.test(peer))
    throw new DockerPeerError('Invalid Docker peer');
  const attached = new BlockList();
  for (const network of Object.values(os.networkInterfaces())) {
    for (const nic of network ?? []) {
      if (nic.family !== 'IPv4' || nic.internal) continue;
      if (nic.address === peer)
        throw new DockerPeerError('Invalid Docker peer');
      if (nic.cidr && privateV4.test(nic.address))
        attached.addSubnet(nic.address, Number(nic.cidr.split('/')[1]));
    }
  }
  if (!attached.check(peer)) throw new DockerPeerError('Invalid Docker peer');
  return peer;
}

type Write = { method: 'POST' | 'PUT'; body: string };

export function lidarrRequest(
  url: URL,
  key: string,
  timeout: number,
  max: number,
  write?: Write,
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
  );
}

// Callers validate the base with serviceDestination and allowlist the route.
// Apply the same deadline and byte limit to private IPs and Docker peers.
export async function serviceRequest(
  source: Source,
  url: URL,
  headers: Record<string, string>,
  timeout: number,
  max: number,
  payload?: Write | { method: 'POST'; body: URLSearchParams },
) {
  const signal = AbortSignal.timeout(timeout);
  if (isIPv4(url.hostname)) {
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

  if (url.hostname !== dockerName(source))
    throw new DockerPeerError('Invalid Docker service name');
  // Connect once to the checked literal. Preserve Host and certificate name
  // for TLS, with no second DNS lookup, connection reuse, or redirect.
  const peer = await dockerPeer(source, signal);
  const client = url.protocol === 'https:' ? https : http;
  const response = await new Promise<http.IncomingMessage>(
    (resolve, reject) => {
      const request = client.request(
        {
          hostname: peer,
          port: url.port || (url.protocol === 'https:' ? 443 : 80),
          servername: url.hostname,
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
