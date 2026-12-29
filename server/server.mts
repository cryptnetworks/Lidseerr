import { setupRegistry } from './setup.mts';
import { acquireLock } from './lock.mts';
import { inspectLidarr } from './lidarr-setup.mts';
import { registerJobs } from './jobs.mts';
import { lidarrCatalog, registerDiscover } from './discover.mts';
import { validSearch } from './lookup.mts';
import {
  mediaCandidates,
  type MediaCandidate,
  type Library,
} from './media.mts';
import { artworkSources, loadArt, randomArtwork } from './artwork.mts';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import { readFileSync } from 'node:fs';
import { openDatabase } from './database.mts';
import { accounts, ApiError, body } from './auth.mts';
import { DatabaseSync } from 'node:sqlite';
import { privateDestination, bytes, secret } from './remote.mts';
import { assistance, type Read } from './service.mts';

export function connection(address: string, key: string, http = false): Read {
  const url = privateDestination(address, key, http);
  return async (route, params) => {
    const catalog = route === 'artist';
    const oneParam = Object.keys(params ?? {}).length === 1;
    const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
    const term = params?.term ?? '';
    const lookup =
      (route === 'artist/lookup' || route === 'album/lookup') &&
      oneParam &&
      (validSearch(term) ||
        (route === 'artist/lookup' &&
          term.startsWith('mbid:') &&
          uuid.test(term.slice(5))));
    const albums =
      route === 'album' &&
      oneParam &&
      (/^[1-9]\d{0,8}$/.test(params?.artistId ?? '') ||
        uuid.test(params?.foreignAlbumId ?? ''));
    const art =
      /^mediacover\/(artist\/[1-9]\d{0,8}\/(fanart|poster)|album\/[1-9]\d{0,8}\/cover)\.jpg$/.test(
        route,
      );
    if (
      !catalog &&
      !lookup &&
      !albums &&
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
      signal: AbortSignal.timeout(
        catalog ? 90000 : albums && params?.artistId ? 60000 : 10000,
      ),
      headers: { 'X-Api-Key': key },
    });
    const data = await bytes(
      response,
      catalog
        ? 64_000_000
        : route === 'album'
          ? 12_000_000
          : lookup
            ? 4_000_000
            : 2_000_000,
    );
    if (art)
      return response.headers.get('content-type')?.split(';')[0] ===
        'image/jpeg'
        ? data
        : null;
    return JSON.parse(data.toString());
  };
}

type Integration = { base: string; read: Read };
export async function application(
  db: DatabaseSync,
  origin: string,
  lidarr?: Integration,
  publicBackdrops = '',
  media: Library[] = [],
  candidates: MediaCandidate[] = [],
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
  const catalog = lidarr ? lidarrCatalog(lidarr.read) : undefined;
  const automatic = publicBackdrops === 'random';
  const rotation =
    automatic && catalog ? randomArtwork(catalog.artworkRead) : undefined;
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
  registerJobs(app, db, (req) => requireUser(req, 'admin'));
  const setup = setupRegistry(db, lidarr, candidates);
  const replace = registerDiscover(
    app,
    requireUser,
    [...media, ...setup.libraries, ...(catalog ? [catalog.library] : [])],
    catalog,
    setup.metadataProfile,
  );
  setup.register(app, requireUser, replace);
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
    const { version, folders, quality, metadata } = await inspectLidarr(
      lidarr.read,
    );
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
    if (!base || !file)
      throw Error('Provide LIDARR_URL and an owner-only LIDARR_KEY_FILE.');
    integration = {
      base,
      read: connection(base, secret(file), env.ALLOW_PRIVATE_HTTP === '1'),
    };
  }
  const candidates = mediaCandidates(env);
  const release = acquireLock();
  const db = openDatabase();
  const app = await application(
    db,
    origin,
    integration,
    env.PUBLIC_BACKDROPS,
    [],
    candidates,
  );
  app.addHook('onClose', async () => {
    db.close();
    release();
  });
  await app.listen({ host: '127.0.0.1', port });
  console.log('Lidseerr listening at', origin);
}
