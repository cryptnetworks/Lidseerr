import { artworkSources, loadArt, randomArtwork } from './artwork.mts';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import { statSync, readFileSync } from 'node:fs';
import { openDatabase } from './database.mts';
import { accounts, ApiError, body } from './auth.mts';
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
    const catalog = route === 'artist';
    const art =
      /^mediacover\/(artist\/[1-9]\d{0,8}\/fanart|album\/[1-9]\d{0,8}\/cover)\.jpg$/.test(
        route,
      );
    if (
      !catalog &&
      !art &&
      !/^(system\/status|rootfolder|qualityprofile|metadataprofile|queue|album\/\d+|track|trackfile|manualimport)$/.test(
        route,
      )
    )
      throw Error();
    const endpoint = new URL('api/v1/' + route, url);
    endpoint.search = new URLSearchParams(params).toString();
    const response = await fetch(endpoint, {
      redirect: 'error',
      signal: AbortSignal.timeout(catalog ? 90000 : 10000),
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
      if (length > (catalog ? 64_000_000 : 2_000_000)) throw Error();
      chunks.push(chunk);
    }
    if (art)
      return response.headers.get('content-type')?.split(';')[0] ===
        'image/jpeg'
        ? Buffer.concat(chunks)
        : null;
    return JSON.parse(Buffer.concat(chunks).toString());
  };
}

type Integration = { base: string; read: Read };
export async function application(
  db: DatabaseSync,
  origin: string,
  lidarr?: Integration,
  publicBackdrops = '',
) {
  const endpoint = new URL(origin);
  if (
    endpoint.origin !== origin ||
    (endpoint.protocol !== 'https:' &&
      !(endpoint.protocol === 'http:' && endpoint.hostname === '127.0.0.1'))
  )
    throw Error('Set the exact HTTPS origin or development loopback origin.');
  const app = Fastify({ logger: false, bodyLimit: 4096 });
  await app.register(cookie);
  await app.register(rateLimit, { global: false });
  app.addHook('onRequest', async (req, reply) => {
    reply.headers({
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy':
        "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; form-action 'self'",
    });
    if (req.headers.host !== endpoint.host) return reply.code(403).send();
    if (
      req.method !== 'GET' &&
      req.method !== 'HEAD' &&
      (req.headers.origin !== origin ||
        req.headers['content-type']?.split(';')[0] !== 'application/json')
    )
      return reply.code(403).send();
  });
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ApiError)
      return reply.code(err.statusCode).send({ error: err.message });
    const status = (err as { statusCode?: number }).statusCode;
    if (status === 429)
      return reply
        .code(429)
        .send({ error: 'Too many attempts. Try again in a minute.' });
    if (status && status >= 400 && status < 500)
      return reply.code(status).send({ error: 'Invalid request.' });
    return reply
      .code(503)
      .send({ error: 'Check unavailable. Previous results are unchanged.' });
  });
  for (const [route, file, type] of [
    ['/', 'index.html', 'text/html'],
    ['/app.js', 'app.js', 'text/javascript'],
    ['/style.css', 'style.css', 'text/css'],
    ['/style.woff2', 'style.woff2', 'font/woff2'],
    ['/concert.webp', 'concert.webp', 'image/webp'],
    [
      '/THIRD_PARTY_NOTICES.md',
      'THIRD_PARTY_NOTICES.md',
      'text/plain; charset=utf-8',
    ],
  ]) {
    const bytes = readFileSync(new URL('../dist/' + file, import.meta.url));
    app.get(route, async (_, reply) => reply.type(type).send(bytes));
  }
  const automatic = publicBackdrops === 'random';
  const rotation = automatic && lidarr ? randomArtwork(lidarr.read) : undefined;
  const sources = automatic ? [] : artworkSources(publicBackdrops);
  // Warm the cache without blocking the login form.
  if (rotation) void rotation.list();
  let images: Buffer[] = [];
  const ready =
    lidarr && sources.length
      ? loadArt(lidarr.read, sources).then((result) => {
          images = result;
        })
      : undefined;
  app.get('/api/v1/backdrops', async () => {
    if (rotation) return { images: await rotation.list(), automatic: true };
    await ready;
    return images.map((_, i) => '/backdrops/' + i);
  });
  app.get<{ Params: { index: string } }>(
    '/backdrops/:index',
    async (req, reply) => {
      const i = req.params.index;
      const image = rotation
        ? rotation.image(i)
        : /^[0-7]$/.test(i)
          ? images[Number(i)]
          : undefined;
      if (!image) return reply.code(404).send();
      return reply.type('image/jpeg').send(image);
    },
  );
  app.get('/health', async () => ({ ok: !!db.prepare('SELECT 1').get() }));
  const requireUser = accounts(app, db, endpoint.protocol === 'https:');
  let busy = false;
  function snapshot(admin: boolean) {
    if (!lidarr) return { configured: false, cards: [] };
    const cards = assistance(db, lidarr.read, lidarr.base, 'read').list();
    return {
      configured: true,
      cards,
      ...(admin ? { lidarr: lidarr.base } : {}),
    };
  }
  app.get('/api/v1/holds', async (req) =>
    snapshot(requireUser(req, 'staff').role === 'admin'),
  );
  app.post<{ Params: { action: string } }>(
    '/api/v1/holds/:action',
    async (req) => {
      const user = requireUser(req, 'admin');
      body(req);
      if (!lidarr) throw new ApiError(409, 'Lidarr is not configured.');
      if (busy) throw new ApiError(409, 'Another check is running.');
      const service = assistance(db, lidarr.read, lidarr.base, user.username);
      busy = true;
      try {
        let errors = 0;
        if (req.params.action === 'scan') errors = await service.scan();
        else if (!(await service.recheck(req.params.action)))
          throw new ApiError(404, 'Hold not found.');
        requireUser(req, 'admin');
        return { ...snapshot(true), errors };
      } finally {
        busy = false;
      }
    },
  );
  app.get('/api/v1/events', async (req) => {
    requireUser(req, 'admin');
    return db
      .prepare(
        'SELECT time,actor,action,outcome FROM events ORDER BY rowid DESC LIMIT 50',
      )
      .all();
  });
  app.post('/api/v1/connection', async (req) => {
    requireUser(req, 'admin');
    body(req);
    if (!lidarr)
      throw new ApiError(409, 'Configure the server URL and key file first.');
    const [status, folders, quality, metadata] = await Promise.all(
      ['system/status', 'rootfolder', 'qualityprofile', 'metadataprofile'].map(
        (r) => lidarr.read(r),
      ),
    );
    const version = (status as { version: string }).version;
    if (typeof version !== 'string' || !/^3\.\d+\.\d+\.\d+$/.test(version))
      throw new ApiError(409, 'Expected a Lidarr 3.x server.');
    if (
      !Array.isArray(folders) ||
      !Array.isArray(quality) ||
      !Array.isArray(metadata)
    )
      throw Error();
    requireUser(req, 'admin');
    return {
      version,
      folders: folders.length,
      quality: quality.length,
      metadata: metadata.length,
    };
  });
  return app;
}
if (import.meta.main) {
  process.umask(0o077);
  const env = process.env;
  const port = Number(env.PORT ?? 5056);
  const origin = env.PUBLIC_ORIGIN ?? 'http://127.0.0.1:' + port;
  let integration: Integration | undefined;
  if (env.LIDARR_URL || env.LIDARR_KEY_FILE) {
    const file = env.LIDARR_KEY_FILE,
      base = env.LIDARR_URL?.replace(/\/?$/, '/');
    if (
      !base ||
      !file ||
      !statSync(file).isFile() ||
      statSync(file).mode & 0o077
    )
      throw Error('Provide LIDARR_URL and an owner-only LIDARR_KEY_FILE.');
    integration = {
      base,
      read: connection(
        base,
        readFileSync(file, 'utf8').trim(),
        env.ALLOW_PRIVATE_HTTP === '1',
      ),
    };
  }
  const db = openDatabase();
  const app = await application(db, origin, integration, env.PUBLIC_BACKDROPS);
  app.addHook('onClose', async () => db.close());
  await app.listen({ host: '127.0.0.1', port });
  console.log('Lidseerr listening at', origin);
}
