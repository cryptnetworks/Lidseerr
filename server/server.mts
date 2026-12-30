import { createChannelDNS, sendChannel } from './channel-adapters.mts';
import { registerMetadata } from './metadata.mts';
import { registerChannels } from './channels.mts';
import { registerPush } from './push.mts';
import { preferences, registerPreferences } from './preferences.mts';
import { registerProgress } from './progress.mts';
import { registerNotifications, loadWebhook } from './notifications.mts';
import { registerMemberMail } from './member-mail.mts';
import { registerProvisioning } from './provision.mts';
import { registerProfiles } from './profile.mts';
import { registerAccess } from './access.mts';
import { registerLists } from './lists.mts';
import { registerCatalogArt } from './catalog-art.mts';
import { registerLibrarySync, playbackFor } from './library-sync.mts';
import { setupRegistry } from './setup.mts';
import { acquireLock } from './lock.mts';
import { inspectLidarr } from './lidarr-setup.mts';
import { registerJobs } from './jobs.mts';
import { lidarrCatalog, registerDiscover } from './discover.mts';
import { albumStatus } from './album-status.mts';
import { registerRequests } from './requests.mts';
import { registerSubmissionWorker } from './submission-worker.mts';
import { registerAudit } from './audit.mts';
import { registerHealth } from './health.mts';
import {
  runtimeIntegrations,
  type Integration,
  type ConnectionSettings,
  type Rotations,
} from './credentials.mts';
import { rows } from './media.mts';
import { validSearch, refreshSelection } from './lookup.mts';
import { type MediaCandidate, type Library } from './media.mts';
import { artworkSources, loadArt, randomArtwork } from './artwork.mts';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import { readFileSync } from 'node:fs';
import { openDatabase, dataDir, firstAdminPending } from './database.mts';
import { accounts, ApiError, body } from './auth.mts';
import { DatabaseSync } from 'node:sqlite';
import { serviceDestination } from './remote.mts';
import { lidarrRequest } from './service-request.mts';
import { type Read } from './service.mts';

const version: string = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
).version;

export function connection(
  address: string,
  key: string,
  http = false,
  timeout?: () => number,
  publicHost = '',
): Read {
  const url = serviceDestination('Lidarr', address, key, http, publicHost);
  return async (route, params) => {
    const catalog = route === 'artist' && !params;
    const oneParam = Object.keys(params ?? {}).length === 1;
    const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
    const term = params?.term ?? '';
    const lookup =
      (route === 'artist/lookup' || route === 'album/lookup') &&
      oneParam &&
      (validSearch(term) ||
        (term.startsWith('mbid:') && uuid.test(term.slice(5))));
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
      !(route === 'artist' && oneParam && uuid.test(params?.mbId ?? '')) &&
      !(/^command(?:\/[1-9]\d{0,9})?$/.test(route) && !params) &&
      !lookup &&
      !albums &&
      !art &&
      !/^(system\/status|rootfolder|qualityprofile|metadataprofile|tag|queue|album\/\d+|track|trackfile|manualimport)$/.test(
        route,
      )
    )
      throw Error();
    const endpoint = new URL('api/v1/' + route, url);
    endpoint.search = new URLSearchParams(params).toString();
    const { data, type } = await lidarrRequest(
      endpoint,
      key,
      catalog
        ? 90000
        : albums && params?.artistId
          ? 60000
          : (timeout?.() ?? 10000),
      catalog
        ? 64_000_000
        : route === 'album'
          ? 12_000_000
          : lookup
            ? 4_000_000
            : 2_000_000,
      undefined,
      publicHost,
    );
    if (art) return type?.split(';')[0] === 'image/jpeg' ? data : null;
    const result = JSON.parse(data.toString());
    // A service might reflect its own credential in a display label.
    if (
      ['rootfolder', 'qualityprofile', 'metadataprofile', 'tag'].includes(
        route,
      ) &&
      Array.isArray(result) &&
      result.some((entry) =>
        [entry?.name, entry?.label].some(
          (value) => typeof value === 'string' && value.includes(key),
        ),
      )
    )
      throw Error('Invalid profile label');
    return result;
  };
}

export async function application(
  db: DatabaseSync,
  origin: string,
  lidarr?: Integration,
  publicBackdrops = '',
  media: Library[] = [],
  candidates: MediaCandidate[] = [],
  webhook?: string,
  rotations: Rotations = new Map(),
  settings?: ConnectionSettings,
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
    ['/app.webmanifest', 'app.webmanifest', 'application/manifest+json'],
    ['/icon.svg', 'icon.svg', 'image/svg+xml'],
    ['/icon-192.png', 'icon-192.png', 'image/png'],
    ['/icon-512.png', 'icon-512.png', 'image/png'],
    ['/push.js', 'push.js', 'text/javascript'],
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
  let lastCatalog: number | undefined;
  const automatic = publicBackdrops === 'random';
  const sources = automatic ? [] : artworkSources(publicBackdrops);
  function newCatalog(client: Integration) {
    return lidarrCatalog(client.read, () => {
      if (client === lidarr) lastCatalog = Date.now();
    });
  }
  function artwork(
    client?: Integration,
    catalog?: ReturnType<typeof lidarrCatalog>,
  ) {
    // Public artwork is opt-in for a specific operator destination. Never
    // publish the contents of a new UI-selected host implicitly.
    const publish =
      client && (!settings || settings.publish(client.base, client.publicHost));
    const rotation =
      publish && automatic && catalog
        ? randomArtwork(catalog.artworkRead)
        : undefined;
    if (rotation) void rotation.list();
    const images: Buffer[] = [];
    const ready =
      publish && sources.length
        ? loadArt(client.read, sources).then((result) => {
            images.push(...result);
          })
        : undefined;
    return { rotation, images, ready };
  }
  const catalog = lidarr ? newCatalog(lidarr) : undefined;
  let art = artwork(lidarr, catalog);
  app.get('/api/v1/backdrops', async () => {
    const current = art;
    if (current.rotation) {
      const images = await current.rotation.list();
      return current === art ? { images, automatic: true } : { images: [] };
    }
    await current.ready;
    return current === art
      ? current.images.map((_, i) => '/backdrops/' + i)
      : [];
  });
  app.get<{ Params: { index: string } }>(
    '/backdrops/:index',
    async (req, reply) => {
      const i = req.params.index;
      const { rotation, images } = art;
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
  const setup = setupRegistry(db, lidarr, candidates, settings);
  const requireUser = accounts(app, db, endpoint.protocol === 'https:', setup);
  const jobsReady = registerJobs(
    app,
    db,
    (req) => requireUser(req, 'admin'),
    (req) => requireUser(req, 'recent'),
    version,
  );
  const catalogArt = registerCatalogArt(
    app,
    db,
    requireUser,
    settings?.directory,
    () => preferences(db).cacheImages,
  );
  const discovery = registerDiscover(
    app,
    requireUser,
    [...media, ...setup.libraries, ...(catalog ? [catalog.library] : [])],
    catalog,
    setup.metadataProfile,
    {
      db,
      catalogArt,
      options: () => preferences(db),
      scope: () => setup.scope('Lidarr'),
    },
  );
  const dns = createChannelDNS(() => preferences(db));
  function caches() {
    const { images, feeds } = discovery.statistics();
    const options = preferences(db);
    return [
      {
        key: 'images',
        name: 'Cover images',
        size: images,
        ttl: options.cacheImages ? '5 min' : 'Off',
      },
      {
        key: 'feeds',
        name: 'Catalog and search',
        size: feeds,
        ttl: '5 min · searches 1 min',
      },
      {
        key: 'dns',
        name: 'Notification DNS',
        size: dns.size(),
        ttl: options.dnsCacheEnabled
          ? options.dnsCacheForceMinTtl +
            '–' +
            options.dnsCacheForceMaxTtl +
            ' seconds'
          : 'Off',
      },
    ];
  }
  app.get('/api/v1/caches', async (req) => {
    requireUser(req, 'admin');
    return caches();
  });
  app.post('/api/v1/caches', async (req) => {
    const actor = requireUser(req, 'recent');
    const { key } = body(req, 'key');
    if (key === 'dns') dns.clear();
    else if (key === 'feeds' || key === 'images') discovery.clearCache(key);
    else throw new ApiError(400, 'Choose a cache.');
    db.prepare(
      "INSERT INTO events VALUES('setup',?,?,'clear-cache','success')",
    ).run(Date.now(), actor.username);
    return caches();
  });
  registerPreferences(
    app,
    db,
    requireUser,
    () => ({
      ...discovery.statistics(),
      origin,
      version,
      schema: Number(db.prepare('PRAGMA user_version').get()?.user_version),
      writer: !!lidarr?.write,
    }),
    () => {
      discovery.clearCache();
      dns.clear();
    },
  );
  registerAccess(app, db, requireUser);
  registerProfiles(app, db, requireUser);
  registerProvisioning(app, db, requireUser, setup);
  registerMemberMail(app, db, requireUser, settings?.directory, origin, dns);
  registerLibrarySync(app, db, requireUser, setup, discovery.removeLibrary);
  registerLists(app, db, requireUser, {
    resolveAlbum: discovery.resolveAlbum,
    resolveArtist: discovery.resolveArtist,
    scope: () => setup.scope('Lidarr'),
  });
  registerRequests(app, db, requireUser, {
    resolve: discovery.resolveAlbum,
    requestCovers: discovery.requestCovers,
    read: (route, params) => {
      if (!lidarr) throw new ApiError(409, 'Connect Lidarr first.');
      return lidarr.read(route, params);
    },
    config: setup.submissionConfig,
    enabled: !!lidarr?.write,
    verify(item) {
      return discovery.bounded(async () => {
        const config = setup.submissionConfig();
        const active = lidarr;
        if (!active || !config)
          throw new ApiError(
            409,
            'Finish Lidarr setup before requesting music.',
          );
        const { fresh, release } = await refreshSelection(active.read, item);
        let profile = config.metadata;
        if (!fresh.localId) {
          const artists = rows(
            await active.read('artist', { mbId: fresh.artistMbid! }),
          );
          if (
            artists.length > 1 ||
            (artists.length === 1 &&
              (artists[0].foreignArtistId !== fresh.artistMbid ||
                typeof artists[0].metadataProfileId !== 'number'))
          )
            throw new ApiError(
              409,
              'Artist information changed. Refresh Discover.',
            );
          if (artists.length) profile = Number(artists[0].metadataProfileId);
        }
        const status = await albumStatus(active.read, fresh, profile, release);
        if (status.state === 'missing' || status.state === 'partial') {
          const playback = await playbackFor(db, fresh, status);
          if (playback?.some((result) => result.state === 'playable'))
            throw new ApiError(
              409,
              'This edition is already playable. Recheck the album to open your library.',
            );
        }
        return status;
      });
    },
  });
  if (lidarr?.write)
    registerSubmissionWorker(
      app,
      db,
      setup.submissionConfig,
      lidarr.read,
      lidarr.write,
    );
  const progress = registerProgress(
    app,
    db,
    lidarr,
    setup.submissionConfig,
    requireUser,
  );
  setup.register(app, requireUser, discovery.replaceLibrary, {
    busy: progress.busy,
    remove: discovery.removeLibrary,
    replace(next) {
      lidarr = next;
      lastCatalog = undefined;
      const fresh = next ? newCatalog(next) : undefined;
      discovery.replaceCatalog(fresh);
      progress.replace(next);
      art = artwork(next, fresh);
    },
  });
  registerNotifications(app, db, requireUser, webhook);
  registerMetadata(
    app,
    db,
    requireUser,
    discovery.resolveAlbum,
    {},
    discovery.match,
    catalogArt.fallback,
  );
  const push = registerPush(app, db, requireUser, settings?.directory, origin);
  const channels = registerChannels(
    app,
    db,
    requireUser,
    settings?.directory,
    push,
    (provider, options, event) => sendChannel(provider, options, event, dns),
  );
  if (settings?.directory) {
    let active: Promise<unknown> | undefined;
    let timer: ReturnType<typeof setInterval>;
    app.addHook('onReady', async () => {
      timer = setInterval(() => {
        if (!active)
          active = channels
            .tick()
            .catch(() =>
              console.error('{"event":"channel_worker_unavailable"}'),
            )
            .finally(() => {
              active = undefined;
            });
      }, 5000);
      timer.unref();
    });
    app.addHook('preClose', async () => {
      clearInterval(timer);
      await active;
    });
  }
  registerAudit(app, db, requireUser);
  registerHealth(
    app,
    db,
    requireUser,
    setup,
    () => lidarr,
    rotations,
    jobsReady,
    (name) => (name === 'Lidarr' ? lastCatalog : discovery.lastRead.get(name)),
    discovery.replaceLibrary,
  );
  app.post('/api/v1/connection', async (req) => {
    requireUser(req, 'admin');
    body(req);
    if (!lidarr) throw new ApiError(409, 'Connect Lidarr in Setup first.');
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
  const host = env.LIDSEERR_BIND ?? '127.0.0.1';
  if (host !== '127.0.0.1' && host !== '0.0.0.0')
    throw Error('LIDSEERR_BIND must be 127.0.0.1 or 0.0.0.0.');
  const release = acquireLock();
  const db = openDatabase();
  // A bridge or a port forward must never expose the first account claim.
  if (host !== '127.0.0.1' && firstAdminPending(db))
    throw Error(
      'Create the first administrator locally before enabling container access.',
    );
  const { integration, candidates, rotations, settings } = runtimeIntegrations(
    db,
    env,
    connection,
    dataDir,
  );
  const app = await application(
    db,
    origin,
    integration,
    env.PUBLIC_BACKDROPS,
    [],
    candidates,
    env.DISCORD_WEBHOOK_FILE
      ? loadWebhook(env.DISCORD_WEBHOOK_FILE)
      : undefined,
    rotations,
    settings,
  );
  app.addHook('onClose', async () => {
    db.close();
    release();
  });
  await app.listen({ host, port });
  console.log('Lidseerr listening at', origin);
}
