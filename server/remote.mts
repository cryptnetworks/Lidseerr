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
  let length = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > max) throw Error('Upstream size limit');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
export function privateDestination(address: string, key: string, http = false) {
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
