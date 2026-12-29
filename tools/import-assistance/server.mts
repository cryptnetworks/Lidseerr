import Fastify from 'fastify';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import {
  readFileSync,
  mkdirSync,
  statSync,
  writeFileSync,
  renameSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isIPv4 } from 'node:net';
import { assistance, type Read } from './service.mts';

export function connection(address: string, key: string, http = false): Read {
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
  return async (route, params) => {
    if (!/^(queue|album\/\d+|track|trackfile|manualimport)$/.test(route))
      throw Error();
    const endpoint = new URL('api/v1/' + route, url);
    endpoint.search = new URLSearchParams(params).toString();
    const response = await fetch(endpoint, {
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
      headers: { 'X-Api-Key': key },
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw Error();
    }
    let length = 0;
    const chunks = [];
    for await (const chunk of response.body) {
      length += chunk.length;
      if (length > 2_000_000) throw Error();
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString());
  };
}

export function dashboard(
  db: DatabaseSync,
  read: Read,
  base: string,
  token: string,
  port: number,
) {
  const app = Fastify({ logger: false, bodyLimit: 1024 });
  const service = assistance(db, read, base);
  const host = '127.0.0.1:' + port;
  let busy = false;
  const expires = Date.now() + 7 * 86400000;
  let idle = Date.now() + 1800000;
  app.addHook('onRequest', async (req, reply) => {
    reply.headers({
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy':
        "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; form-action 'none'",
    });
    if (req.headers.host !== host) return reply.code(403).send();
    if (['/', '/app.js', '/style.css'].includes(req.routeOptions.url ?? ''))
      return;
    if (req.method !== 'GET' && req.headers.origin !== 'http://' + host)
      return reply.code(403).send();
    const actual = Buffer.from(req.headers.authorization || '');
    const expected = Buffer.from('Bearer ' + token);
    if (
      Date.now() > Math.min(idle, expires) ||
      actual.length !== expected.length ||
      !timingSafeEqual(actual, expected)
    )
      return reply.code(401).send();
    idle = Date.now() + 1800000;
  });
  app.setErrorHandler((_err, _req, reply) =>
    reply.code(503).send({ error: 'Unavailable' }),
  );
  for (const [route, file, type] of [
    ['/', 'index.html', 'text/html'],
    ['/app.js', 'app.js', 'text/javascript'],
    ['/style.css', 'style.css', 'text/css'],
  ]) {
    const bytes = readFileSync(new URL('dist/' + file, import.meta.url));
    app.get(route, async (_, reply) => reply.type(type).send(bytes));
  }
  const snapshot = () => ({ cards: service.list(), lidarr: base });
  app.get('/api/holds', async () => snapshot());
  app.post<{ Params: { action: string } }>(
    '/api/holds/:action',
    async (req, reply) => {
      if (busy) return reply.code(409).send();
      busy = true;
      try {
        const action = req.params.action;
        if (action === 'scan')
          return { errors: await service.scan(), ...snapshot() };
        if (!(await service.recheck(action))) return reply.code(404).send();
        return snapshot();
      } finally {
        busy = false;
      }
    },
  );
  return app;
}

if (import.meta.main) {
  process.umask(0o077);
  const env = process.env;
  const base = (env.LIDARR_URL ?? '').replace(/\/?$/, '/');
  const file = env.LIDARR_KEY_FILE;
  if (!file || !statSync(file).isFile() || statSync(file).mode & 0o077)
    throw Error('Provide an owner-only LIDARR_KEY_FILE');
  const read = connection(
    base,
    readFileSync(file, 'utf8').trim(),
    env.ALLOW_PRIVATE_HTTP === '1',
  );
  const dir = join(homedir(), '.lidseerr-assistance');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dir, 'holds.sqlite'));
  const token = randomBytes(32).toString('base64url');
  const port = Number(env.ASSIST_PORT ?? 5056);
  const app = dashboard(db, read, base, token, port);
  await app.listen({ host: '127.0.0.1', port });
  const codePath = join(dir, 'access-' + port);
  const temp = codePath + '.' + process.pid;
  writeFileSync(temp, token + '\n', { mode: 0o600, flag: 'wx' });
  renameSync(temp, codePath);
  console.log('Open http://127.0.0.1:' + port);
  console.log('Local access code file: ' + codePath);
}
