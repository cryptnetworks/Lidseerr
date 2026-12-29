// Closed, synthetic workload. No runtime configuration, HTTP listener, integration
// credentials, real database, or submission client participates in the test.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as wait } from 'node:timers/promises';
import { hashPassword } from '../server/auth.mts';
import { digest, migrate, token } from '../server/database.mts';
import { application } from '../server/server.mts';
import type { Read } from '../server/service.mts';
import type { Discovery, RequestState, Session } from '../shared/contracts.mts';

const quick = process.argv[2] === '--quick';
assert.equal(
  process.argv.length,
  quick ? 3 : 2,
  'Usage: node tools/performance.mts [--quick]',
);
const duration = quick ? 8000 : 600000;
const origin = 'http://127.0.0.1:5056';
const base = 'https://192.0.2.200/';
const limits = {
  discover: 250,
  session: 250,
  create: 500,
  withdraw: 500,
  login: 2000,
};
type Route = keyof typeof limits;
const samples: Record<Route, number[]> = {
  discover: [],
  session: [],
  create: [],
  withdraw: [],
  login: [],
};

function catalog() {
  const identity = (id: number) =>
    id.toString(16).padStart(8, '0') + '-a58e-42a7-b26e-148c2152e372';
  const artists = Array.from({ length: 2000 }, (_, i) => ({
    id: i + 1,
    artistName: 'Artist ' + i,
    foreignArtistId: identity(i + 1),
    metadataProfileId: 1,
    added: '2024-01-01',
    images: [{ coverType: 'poster' }],
  }));
  const albums = artists.flatMap((artist) =>
    Array.from({ length: 10 }, (_, offset) => {
      const id = (artist.id - 1) * 10 + offset + 1;
      return {
        id,
        artistId: artist.id,
        artist,
        foreignAlbumId: identity(10000 + id),
        title: 'Album ' + id,
        albumType: 'Album',
        secondaryTypes: [],
        images: [{ coverType: 'cover' }],
        releaseDate: offset === 9 ? '2090-01-01' : '2024-01-01',
        releases: [
          {
            id,
            albumId: id,
            foreignReleaseId: identity(40000 + id),
            monitored: true,
            status: 'Official',
            trackCount: 10,
          },
        ],
      };
    }),
  );
  const byGroup = new Map(albums.map((album) => [album.foreignAlbumId, album]));
  const summaries = artists.map((artist, i) => ({
    ...artist,
    lastAlbum: albums[10 * i + 8],
    nextAlbum: albums[10 * i + 9],
  }));
  const unexpected = new Set<string>();
  const read: Read = async (route, params) => {
    switch (route) {
      case 'artist':
        return summaries;
      case 'album/lookup':
        return [byGroup.get(params!.term.slice(5))];
      case 'album':
        if (params?.artistId) {
          const start = (Number(params.artistId) - 1) * 10;
          return albums.slice(start, start + 10);
        }
        return [byGroup.get(params!.foreignAlbumId)];
      case 'metadataprofile':
        return [
          {
            id: 1,
            primaryAlbumTypes: [
              { albumType: { name: 'Album' }, allowed: true },
            ],
            secondaryAlbumTypes: [
              { albumType: { name: 'Studio' }, allowed: true },
            ],
            releaseStatuses: [
              { releaseStatus: { name: 'Official' }, allowed: true },
            ],
          },
        ];
      case 'track':
        return Array.from({ length: 10 }, (_, i) => ({
          id: i + 1,
          albumId: Number(params!.albumReleaseId),
          albumReleaseId: Number(params!.albumReleaseId),
          hasFile: false,
          title: 'Track ' + i,
        }));
      case 'trackfile':
        return [];
      default:
        unexpected.add(route);
        throw Error('Unexpected fixture lookup');
    }
  };
  return { read, unexpected, artists: artists.length, albums: byGroup.size };
}

async function exercise(db: DatabaseSync) {
  migrate(db, true);
  db.exec(
    'UPDATE settings SET adminPending=0,setupComplete=1,rootFolderId=1,qualityProfileId=1,metadataProfileId=1',
  );
  db.prepare(
    "INSERT INTO connections VALUES('Lidarr',?,'3.1.6.5079','','Synthetic',1)",
  ).run(digest(base));
  const fixture = catalog();
  const clients = Array.from({ length: 10 }, (_, i) => ({
    id: i + 1,
    ip: '192.0.2.' + (i + 1),
    username: 'fixture-' + i,
    password: token(),
    cookie: '',
    csrf: '',
  }));
  for (const { id, username, password } of clients)
    db.prepare("INSERT INTO users VALUES(?,?,?,'listener',1)").run(
      id,
      username,
      await hashPassword(password),
    );
  const app = await application(db, origin, { base, read: fixture.read });
  await app.ready();
  type Client = (typeof clients)[number];
  async function call(
    client: Client,
    route: Route,
    measure: boolean,
    payload?: Record<string, string>,
  ) {
    const name = ['create', 'withdraw'].includes(route)
      ? 'requests/' + route
      : route;
    const start = performance.now();
    const response = await app.inject({
      method: payload ? 'POST' : 'GET',
      url: '/api/v1/' + name,
      remoteAddress: client.ip,
      headers: {
        host: new URL(origin).host,
        origin,
        ...(route === 'login'
          ? {}
          : { cookie: client.cookie, 'x-csrf-token': client.csrf }),
      },
      payload,
    });
    if (measure) samples[route].push(performance.now() - start);
    assert.equal(
      response.statusCode,
      200,
      'Unexpected HTTP response for ' + route,
    );
    return response;
  }
  async function login(client: Client, measure: boolean) {
    const { username, password } = client;
    const response = await call(client, 'login', measure, {
      username,
      password,
    });
    const [cookie] = response.cookies;
    assert(cookie?.value && response.json().ok);
    if (!measure) client.cookie = cookie.name + '=' + cookie.value;
  }
  async function account(client: Client, measure: boolean) {
    const session = (await call(client, 'session', measure)).json<Session>();
    assert.equal(session.user.id, client.id);
    assert(session.csrf);
    client.csrf = session.csrf;
  }
  async function discover(client: Client, measure: boolean) {
    const result = (
      await call(client, 'discover', measure, {
        source: 'Lidarr',
        query: '',
        artist: '',
      })
    ).json<Discovery>();
    const albums = result.shelves.find(
      (s) => s.title === 'New Releases',
    )?.items;
    assert(albums && albums.length === 30);
    const item = albums[client.id - 1];
    assert(item.mbid && item.artistMbid);
    return {
      source: 'Lidarr',
      id: item.id,
      group: item.mbid,
      artist: item.artistMbid,
      follow: '',
    };
  }
  const writes = new Set<number>();
  async function write(
    client: Client,
    selection: Awaited<ReturnType<typeof discover>>,
    measure: boolean,
  ) {
    const { active } = (
      await call(client, 'create', measure, selection)
    ).json<RequestState>();
    assert(
      active &&
        active.relation === 'owner' &&
        active.decision === 'pending' &&
        !writes.has(active.id),
    );
    const rows = db
      .prepare(
        "SELECT id,owner FROM requests WHERE releaseGroup=? AND decision IN ('pending','approved')",
      )
      .all(selection.group);
    assert(
      rows.length === 1 &&
        rows[0].id === active.id &&
        rows[0].owner === client.id,
      'Duplicate or lost active request',
    );
    const reply = await call(client, 'withdraw', measure, {
      id: String(active.id),
    });
    assert(reply.json().ok);
    writes.add(active.id);
  }
  try {
    // Warm up the real session, Argon2id, discovery, eligibility and write paths.
    for (let i = 0; i < clients.length; i += 4)
      await Promise.all(clients.slice(i, i + 4).map((c) => login(c, false)));
    await Promise.all(clients.map((c) => account(c, false)));
    let primed = performance.now();
    const candidate = await discover(clients[0], false);
    const coldDiscoverMs = performance.now() - primed;
    await write(clients[0], candidate, false);
    const start = performance.now();
    let ticks = 0,
      batches = 0,
      nextLogin = start;
    while (performance.now() - start < duration) {
      const now = performance.now();
      // Cross the five-minute home feed TTL with unmeasured guard reads. Avoid
      // classifying a cold feed construction as a cache hit near the boundary.
      if (now - primed >= 299000) {
        await discover(clients[ticks % clients.length], false);
        if (now - primed >= 301000) primed = now;
      }
      const load = clients.map(async (client, i) => {
        await account(client, true);
        const album = await discover(client, true);
        if (i === ticks % clients.length) await write(client, album, true);
      });
      if (now >= nextLogin) {
        for (let i = 0; i < 4; i++)
          load.push(login(clients[(4 * batches + i) % clients.length], true));
        batches++;
        nextLogin = now + (quick ? 4000 : 20000);
      }
      await Promise.all(load);
      ticks++;
      const until = Math.min(now + 1000, start + duration);
      await wait(Math.max(0, until - performance.now()));
    }
    const elapsedMs = performance.now() - start;
    const completed = db
      .prepare(
        `SELECT r.id FROM requests r WHERE r.decision='withdrawn'
 AND (SELECT count(*) FROM request_history h WHERE h.requestId=r.id)=2
 AND EXISTS (SELECT 1 FROM request_history h WHERE h.requestId=r.id AND h.action='created')
 AND EXISTS (SELECT 1 FROM request_history h WHERE h.requestId=r.id AND h.action='withdrawn')`,
      )
      .all();
    assert.equal(writes.size, ticks + 1);
    assert.equal(completed.length, writes.size);
    assert(completed.every((row) => writes.has(Number(row.id))));
    assert.equal(
      db.prepare('SELECT count(*) AS total FROM requests').get()?.total,
      writes.size,
    );
    assert.equal(
      db.prepare("SELECT count(*) AS n FROM jobs WHERE kind='submit'").get()?.n,
      0,
    );
    assert.equal(fixture.unexpected.size, 0);
    const peakRssMiB = process.resourceUsage().maxRSS / 1024;
    const summary = Object.entries(samples).map(([key, times]) => {
      const route = key as Route;
      times.sort((a, b) => a - b);
      const p95 = times[Math.ceil(times.length * 0.95) - 1];
      return {
        route,
        samples: times.length,
        p95Ms: Number(p95.toFixed(3)),
        limitMs: limits[route],
        passed: times.length >= (quick ? 4 : 100) && p95 <= limits[route],
      };
    });
    const passed = summary.every((r) => r.passed) && peakRssMiB < 800;
    console.log(
      JSON.stringify({
        event: 'performance',
        quick,
        passed,
        platform: process.platform,
        arch: process.arch,
        node: process.version,
        cpu: cpus()[0]?.model,
        elapsedMs: Math.round(elapsedMs),
        artists: fixture.artists,
        albums: fixture.albums,
        clients: clients.length,
        loginConcurrency: 4,
        ticks,
        batches,
        coldDiscoverMs,
        peakRssMiB,
        completedPairs: ticks,
        lostWrites: 0,
        duplicateActive: 0,
        errors: 0,
        summary,
      }),
    );
    if (!passed) process.exitCode = 1;
  } finally {
    await app.close();
  }
}

process.umask(0o077);
const dir = mkdtempSync(join(tmpdir(), 'lidseerr-performance-'));
try {
  const db = new DatabaseSync(join(dir, 'fixture.sqlite'));
  try {
    await exercise(db);
  } finally {
    db.close();
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
