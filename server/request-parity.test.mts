import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import { accounts, ApiError } from './auth.mts';
import { registerProfiles } from './profile.mts';
import { registerAccess } from './access.mts';
import { digest, migrate } from './database.mts';
import { registerRequests } from './requests.mts';
import { submitNext } from './submission-worker.mts';
import { progressMonitor } from './progress.mts';
import { transferEstimate } from './request-extensions.mts';
import type { Read } from './service.mts';
import type { Write } from './submission.mts';
import type { Music } from '../shared/contracts.mts';
import type { RequestPage } from '../shared/request-parity.mts';
import {
  ruleOrder,
  suggestedPreset,
  selectionBudget,
} from '../shared/request-parity.mts';
import { claim } from './jobs.mts';

const base = 'http://127.0.0.1:8686/';
const config = () => ({
  scope: digest(base),
  revision: 1,
  root: 1,
  quality: 1,
  metadata: 1,
});
const artist = 'd831d571-81a5-43a8-b35b-d07beacff136';
const release = 'd9498791-f40c-4578-82cf-fec4aaf3de2b';
function album(id: number) {
  return {
    id: String(id),
    group: id.toString(16).padStart(8, '0') + '-5f90-4959-a31c-f9944a37d148',
    source: 'Lidarr',
    artist,
  };
}
const create = (id: number) => ({ ...album(id), follow: '' });
const filters = {
  view: 'history',
  page: '1',
  kind: '',
  state: '',
  sort: 'oldest',
  query: '',
  id: '',
};
const approve = { id: '1', decision: 'approved', reason: '' };
const choices = {
  name: 'Lossless',
  root: '2',
  quality: '3',
  metadata: '4',
  tag: '5',
};
const options = { ...approve, preset: '1', strict: '1' };
const day = 86400000;

function catalog() {
  const owner = { artistName: 'Echo', foreignArtistId: artist, id: 0 };
  const monitored = {
    foreignReleaseId: release,
    trackCount: 2,
    monitored: true,
    status: 'Official',
  };
  const remote = {
    id: 0,
    artist: owner,
    artistId: 0,
    title: 'Record 1',
    foreignAlbumId: album(1).group,
    albumType: 'Album',
    secondaryTypes: [],
    releases: [monitored],
    monitored: false,
  };
  const profile = {
    name: 'Studio',
    id: 4,
    primaryAlbumTypes: [{ albumType: { name: 'Album' }, allowed: true }],
    secondaryAlbumTypes: [{ albumType: { name: 'Studio' }, allowed: true }],
    releaseStatuses: [{ releaseStatus: { name: 'Official' }, allowed: true }],
  };
  const root = {
    name: 'New artists',
    id: 2,
    path: '/private/library',
    accessible: true,
    freeSpace: 500,
  };
  const quality = { id: 3, name: 'FLAC', cutoff: 5 };
  const tag = { id: 5, label: 'internal-tag' };
  const data: Record<string, unknown> = {
    'system/status': { appName: 'Lidarr', version: '3.1.6.5079' },
    rootfolder: [root],
    qualityprofile: [quality],
    metadataprofile: [profile, { ...profile, id: 1 }],
    tag: [tag],
    artist: [],
    album: [],
    'album/lookup': [remote],
    'artist/lookup': [owner],
    queue: { records: [], totalRecords: 0 },
    command: [],
  };
  const read: Read = async (route) => structuredClone(data[route]);
  return { read, data, root, quality, tag, remote, monitored };
}

async function fixture(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  migrate(db, true);
  db.exec(`INSERT INTO users VALUES (1,'member-one','hash','listener',1),(2,'member-two','hash','listener',1),
 (3,'reviewer','hash','moderator',1),(4,'operator','hash','admin',1);
 UPDATE settings SET rootFolderId=1,qualityProfileId=1,metadataProfileId=1;`);
  const login = (id: number, age = 0) =>
    db
      .prepare('INSERT OR REPLACE INTO sessions VALUES(?,?,?,?)')
      .run(digest('session-' + id), id, Date.now() - age, Date.now());
  for (const id of [1, 2, 3, 4]) login(id);
  const app = Fastify();
  t.after(async () => {
    await app.close();
    db.close();
  });
  await app.register(cookie);
  await app.register(rateLimit, { global: false });
  const authorize = accounts(app, db, false);
  const source = catalog();
  const services: Parameters<typeof registerRequests>[3] = {
    enabled: true,
    config,
    read: source.read,
    resolve(input): Music {
      const target = album(Number(input.id));
      if (
        input.source !== 'Lidarr' ||
        input.group !== target.group ||
        input.artist !== target.artist
      )
        throw new ApiError(404, 'Unknown selection.');
      return {
        id: input.id,
        kind: 'album',
        type: Number(input.id) % 2 ? 'Album' : 'EP',
        artist: 'Echo',
        title: 'Record ' + input.id,
        mbid: input.group,
        artistMbid: input.artist,
      };
    },
    verify: async () => ({
      state: 'missing',
      profile: 'allowed',
      tracks: [],
      observedAt: Date.now(),
      releaseMbid: release,
      expected: 2,
    }),
  };
  registerRequests(app, db, authorize, services);
  registerProfiles(app, db, authorize);
  registerAccess(app, db, authorize);
  await app.ready();
  async function send(
    id: number,
    route: string,
    payload?: Record<string, string>,
    code = 200,
  ) {
    const raw = 'session-' + id;
    const response = await app.inject({
      method: payload ? 'POST' : 'GET',
      url:
        '/api/v1' +
        (route.startsWith('/')
          ? route
          : '/requests' + (route ? '/' + route : '')),
      headers: {
        cookie: 'lidseerr-dev=' + raw,
        'x-csrf-token': digest('csrf:' + raw),
      },
      payload,
    });
    assert.equal(response.statusCode, code, route + ' ' + response.body);
    return response.json();
  }
  const sql = (query: string) => db.prepare(query).get()!;
  const policy = () => send(4, 'policy');
  const preset = async () => {
    const { revision } = await send(4, 'presets/choices');
    return send(4, 'presets', { ...choices, revision });
  };
  const monitor = progressMonitor(db, { base, read: source.read }, config);
  const writes: Parameters<Write>[] = [];
  const worker = () =>
    submitNext(db, config, source.read, async (route, payload) => {
      writes.push([route, payload]);
      throw Error('Unknown outcome');
    });
  const rule = (subject: string, permission: string, enabled: number) =>
    db
      .prepare('INSERT OR REPLACE INTO permission_rules VALUES(?,?,?)')
      .run(subject, permission, enabled);
  return {
    db,
    login,
    source,
    services,
    send,
    sql,
    policy,
    preset,
    monitor,
    worker,
    writes,
    rule,
  };
}

test('navigation only discloses authorized queue counts and personal quota', async (t) => {
  const { send, rule } = await fixture(t);
  await send(1, 'create', create(1));
  const listener = await send(1, '/navigation');
  assert.deepEqual(Object.keys(listener), ['quota']);
  assert.equal((await send(3, '/navigation')).pending, 1);
  assert.equal((await send(4, '/navigation')).issues, 0);
  rule('1', 'request', 0);
  assert.deepEqual(await send(1, '/navigation'), {});
  await send(0, '/navigation', undefined, 401);
});
test('recent shelf, deep links and filters share the requester and follower privacy boundary', async (t) => {
  const { send, rule } = await fixture(t);
  await send(1, 'create', create(1));
  assert.deepEqual(await send(2, 'shelf'), { recent: [] });
  await send(2, 'query', filters, 403);
  await send(2, 'query', { ...filters, view: 'mine', sort: 'requester' }, 400);
  assert.equal(
    (await send(2, 'query', { ...filters, view: 'mine', id: '1' })).total,
    0,
  );
  const free = await send(2, 'preview', album(1));
  assert.equal(free.active.relation, 'other');
  await send(2, 'create', { ...album(1), follow: '1' });
  for (const id of [1, 2]) {
    const shelf = await send(id, 'shelf');
    const mine = await send(id, 'query', { ...filters, view: 'mine', id: '1' });
    assert.equal(shelf.recent[0].id, 1);
    assert.equal(shelf.recent[0].group, album(1).group);
    assert.equal(mine.items[0].artistMbid, artist);
    assert.equal(mine.items[0].relation, id === 1 ? 'owner' : 'following');
    assert.doesNotMatch(
      JSON.stringify([shelf, mine]),
      /member-|requester|operator|release"|onBehalfBy|private/,
    );
  }
  assert.equal((await send(3, 'shelf')).pending, 1);
  rule('listener', 'recent', 0);
  assert.deepEqual(await send(1, 'shelf'), { recent: [] });
  rule('1', 'recent', 1);
  assert.equal((await send(1, 'shelf')).recent.length, 1);
  rule('3', 'history', 0);
  await send(3, 'history', undefined, 403);
  assert.equal((await send(3, 'shelf')).delivery, undefined);
  rule('3', 'review', 0);
  await send(3, 'decide', approve, 403);
  rule('2', 'review', 1);
  await send(2, 'decide', approve);
  assert.equal((await send(4, 'shelf')).delivery, 1);
  assert.equal((await send(4, 'shelf')).pending, 0);
});

test('stable history pagination, field constraints and exact totals across terminal decisions', async (t) => {
  const { db, send } = await fixture(t);
  for (let i = 1; i <= 43; i++) {
    const { group } = album(i);
    db.prepare('INSERT INTO album_snapshots VALUES(?,?,?,NULL,?,?,1)').run(
      i,
      group,
      artist,
      'Echo',
      'Record ' + i,
    );
    db.prepare('INSERT INTO requests VALUES(?,?,?,?,1,?,NULL)').run(
      i,
      group,
      i,
      i % 2 ? 1 : 2,
      i === 1 ? 'declined' : i === 2 ? 'withdrawn' : 'pending',
    );
    db.prepare(
      'INSERT INTO request_context(requestId,scope,revision,type) VALUES(?,?,1,?)',
    ).run(i, config().scope, i % 2 ? 'Album' : 'EP');
  }
  const pages: RequestPage[] = await Promise.all(
    ['1', '2', '3'].map((page) => send(3, 'query', { ...filters, page })),
  );
  assert.deepEqual(
    pages.map((p) => [p.page, p.pages, p.items.length, p.total]),
    [
      [1, 3, 20, 43],
      [2, 3, 20, 43],
      [3, 3, 3, 43],
    ],
  );
  assert.deepEqual(
    pages.flatMap((p) => p.items.map((row) => row.id)),
    Array.from({ length: 43 }, (_, i) => i + 1),
  );
  assert.equal(
    (
      await send(3, 'query', {
        ...filters,
        query: 'member-two',
        kind: 'EP',
        state: 'pending',
        sort: 'requester',
      })
    ).total,
    20,
  );
  assert.equal(
    (await send(3, 'query', { ...filters, state: 'withdrawn', page: '9' }))
      .page,
    1,
  );
  assert.equal(
    (await send(3, 'query', { ...filters, state: 'declined' })).items[0].id,
    1,
  );
  assert.equal((await send(3, 'shelf')).pending, 41);
  for (const key of ['page', 'view', 'sort', 'kind', 'state', 'id'])
    await send(3, 'query', { ...filters, [key]: '__proto__' }, 400);
});

test('rolling type caps count declines, withdrawals and mid-window changes, but never follows', async (t) => {
  const { db, send, policy, sql } = await fixture(t);
  const original = await policy();
  const controls = {
    revision: original.revision,
    AlbumDays: '2',
    Album: '2',
    EPDays: '3',
    EP: '1',
  };
  await send(3, 'windows', controls, 403);
  await send(4, 'windows', { ...controls, EPDays: '366' }, 400);
  assert.equal((await policy()).revision, original.revision);
  const edited = await send(4, 'windows', controls);
  await send(4, 'quota', { limit: '90', revision: original.revision }, 409);
  await send(4, 'windows', controls, 409);
  await send(1, 'create', create(1));
  await send(1, 'withdraw', { id: '1' });
  await send(1, 'create', create(3));
  await send(3, 'decide', {
    id: '2',
    decision: 'declined',
    reason: 'Outside library scope',
  });
  await send(4, 'windows', {
    ...controls,
    revision: edited.revision,
    Album: '1',
  });
  const now = Date.now();
  db.prepare('UPDATE requests SET created=? WHERE id=1').run(now - day);
  db.prepare('UPDATE requests SET created=? WHERE id=2').run(now - 100);
  const result = await send(1, 'preview', album(5));
  assert.equal(result.blocked, 'No allowance remaining');
  assert.equal(result.budgets[0].reset, now - 100 + 2 * day);
  await send(1, 'create', create(5), 429);
  await send(1, 'create', create(2));
  await send(1, 'create', create(4), 429);
  await send(2, 'create', create(7));
  await send(1, 'create', { ...album(7), follow: '4' });
  db.prepare('UPDATE requests SET created=? WHERE id IN (1,2)').run(
    Date.now() - 2 * day,
  );
  await send(1, 'create', create(5));
  assert.equal(sql('SELECT count(*) n FROM requests WHERE owner=1').n, 4);
});

test('bulk approval narrowing clears sessions, prevents stale changes and quarantines earlier work', async (t) => {
  const { send, policy, login, sql } = await fixture(t);
  const revision = (await policy()).revision;
  const grant = { ids: '1,2', mode: 'EP', revision };
  await send(4, 'bulk-auto', { ...grant, ids: '1,1' }, 400);
  await send(4, 'bulk-auto', { ...grant, ids: '1,999' }, 403);
  assert.equal((await policy()).revision, revision);
  const updated = await send(4, 'bulk-auto', grant);
  assert.equal(updated.modes[1], 'EP');
  assert.equal(sql('SELECT count(*) n FROM sessions').n, 2);
  await send(4, 'bulk-auto', grant, 409);
  login(1);
  assert.equal((await send(1, 'create', create(1))).active.decision, 'pending');
  assert.equal(
    (await send(1, 'create', create(2))).active.decision,
    'approved',
  );
  await send(4, 'bulk-auto', {
    ...grant,
    revision: updated.revision,
    mode: 'Album',
  });
  assert.equal(
    sql("SELECT state FROM jobs WHERE kind='submit'").state,
    'review',
  );
  login(1);
  assert.equal(
    (await send(1, 'create', create(3))).active.decision,
    'approved',
  );
  await send(4, 'auto', { userId: '1', enabled: '0' });
  assert.equal(
    sql('SELECT count(*) n FROM request_auto_type WHERE userId=1').n,
    0,
  );
});

test('delegation always charges the beneficiary and batch review schedules a single atomic decision', async (t) => {
  const { send, policy, sql, login, worker } = await fixture(t);
  await send(4, 'quota', { limit: '1' });
  await send(4, 'bulk-auto', {
    ids: '1',
    mode: 'both',
    revision: (await policy()).revision,
  });
  login(1);
  const delegated = { ...create(1), beneficiary: '1' };
  await send(3, 'for', delegated, 403);
  await send(4, 'for', delegated);
  await send(4, 'for', { ...create(3), beneficiary: '1' }, 429);
  assert.equal((await send(1, '')).quota.remaining, 0);
  assert.equal((await send(4, '')).quota.remaining, 1);
  assert.equal((await send(3, 'review')).items[0].onBehalfBy, 'operator');
  assert.doesNotMatch(JSON.stringify(await send(1, '')), /operator/);
  assert.equal(
    sql("SELECT actor FROM events WHERE action='request-on-behalf'").actor,
    'operator',
  );
  await send(2, 'create', create(2));
  const batch = {
    ids: '1,2',
    decision: 'approved',
    reason: 'Ready',
    delay: '24',
  };
  await send(3, 'batch', batch, 403);
  await send(4, 'batch', { ...batch, ids: '1,2,5' }, 409);
  await send(4, 'batch', { ...batch, ids: '1,1' }, 400);
  assert.equal(
    sql("SELECT count(*) n FROM requests WHERE decision='pending'").n,
    2,
  );
  assert.equal(sql('SELECT count(*) n FROM jobs').n, 0);
  const now = Date.now();
  await send(4, 'batch', batch);
  assert.ok(
    Number(
      sql("SELECT min(due) earliest FROM jobs WHERE kind='submit'").earliest,
    ) >=
      now + day,
  );
  assert.equal((await send(1, '')).items[0].scheduled >= now + day, true);
  assert.equal(await worker(), 'idle');
  await send(4, 'batch', batch, 409);
});

test('only one retry after a proven no-intent preflight, with no replay on stale evidence', async (t) => {
  const { send, source, worker, sql, writes, db } = await fixture(t);
  source.data['system/status'] = null;
  await send(1, 'create', create(1));
  await send(3, 'decide', approve);
  assert.equal(await worker(), 'review');
  assert.equal((await send(4, 'delivery')).items[0].canRetry, true);
  assert.equal((await send(3, 'delivery')).items[0].canRetry, undefined);
  await send(3, 'retry', { id: '1' }, 403);
  await send(4, 'retry', { id: '1' });
  await send(4, 'retry', { id: '1' }, 409);
  assert.equal(await worker(), 'review');
  assert.equal(
    sql("SELECT attempts FROM jobs WHERE kind='submit'").attempts,
    2,
  );
  await send(4, 'retry', { id: '1' }, 409);
  await send(2, 'create', create(2));
  await send(3, 'decide', { ...approve, id: '2' });
  assert.equal(await worker(), 'review');
  db.exec(
    "INSERT INTO submission_steps(requestId,step,started) VALUES(2,'artist',1)",
  );
  await send(4, 'retry', { id: '2' }, 409);
  assert.deepEqual(writes, []);
});

test('a delivery preset binds the exact root, profiles and tag, hides private settings and rejects shared artists', async (t) => {
  const { send, source, sql, worker, writes } = await fixture(t);
  await send(3, 'presets/choices', undefined, 403);
  const initial = await send(4, 'presets/choices');
  assert.doesNotMatch(JSON.stringify(initial), /private|internal-tag|cutoff/);
  const payload = { ...choices, revision: initial.revision };
  source.root.path = '/private/changed';
  await send(4, 'presets', payload, 409);
  source.root.path = '/private/library';
  source.root.freeSpace = 300;
  await send(4, 'presets', { ...payload, tag: '999' }, 409);
  const saved = await send(4, 'presets', payload);
  assert.equal(saved[0].tag, 5);
  await send(1, 'create', create(1));
  await send(3, 'decide', options, 403);
  await send(4, 'decide', { ...options, preset: '7' }, 409);
  source.data.artist = [{ id: 8 }];
  await send(4, 'decide', options, 409);
  source.data.artist = [];
  source.monitored.trackCount = 8;
  await send(4, 'decide', options, 409);
  source.monitored.trackCount = 2;
  await send(4, 'decide', options);
  await send(4, 'presets/retire', { id: '1' }, 409);
  assert.equal((await send(3, 'delivery')).items[0].preset, 'Lossless');
  assert.doesNotMatch(
    JSON.stringify(await send(1, '')),
    /Lossless|internal-tag|private|requireEdition|preset"/,
  );
  assert.equal(await worker(), 'review');
  assert.equal(writes.length, 1);
  assert.equal(writes[0][0], 'artist');
  assert.deepEqual(writes[0][1], {
    foreignArtistId: artist,
    artistName: 'Echo',
    rootFolderPath: '/private/library',
    qualityProfileId: 3,
    metadataProfileId: 4,
    tags: [5],
    monitored: true,
    monitorNewItems: 'none',
    addOptions: {
      albumsToMonitor: [album(1).group],
      searchForMissingAlbums: false,
    },
  });
  assert.equal(sql('SELECT count(*) n FROM request_preflight_failures').n, 0);
  await send(4, 'retry', { id: '1' }, 409);
  await send(4, 'presets/retire', { id: '1' });
});

for (const change of [
  'tag',
  'quality',
  'edition',
  'reviewer',
  'owner',
] as const)
  test(
    'no dispatch when a selected ' + change + ' changes before delivery',
    async (t) => {
      const { send, source, preset, rule, worker, writes } = await fixture(t);
      rule('3', 'advanced', 1);
      await preset();
      await send(1, 'create', create(1));
      await send(3, 'decide', options);
      if (change === 'tag') source.tag.label = 'renamed';
      if (change === 'quality') source.quality.cutoff = 8;
      if (change === 'edition') source.monitored.trackCount = 14;
      if (change === 'reviewer') rule('3', 'advanced', 0);
      if (change === 'owner') rule('1', 'request', 0);
      assert.equal(await worker(), 'review');
      assert.deepEqual(writes, []);
    },
  );

test('download estimates follow a pinned download across renames and clear on ambiguity or stalled checks', async (t) => {
  const { send, source, monitor } = await fixture(t);
  await send(1, 'create', create(1));
  await send(4, 'decide', approve);
  source.data.album = [
    {
      ...source.remote,
      id: 10,
      artistId: 9,
      artist: { ...source.remote.artist, id: 9 },
      releases: [{ ...source.monitored, id: 20, albumId: 10 }],
    },
  ];
  source.data.track = [1, 2].map((id) => ({
    id,
    albumId: 10,
    albumReleaseId: 20,
    hasFile: false,
  }));
  source.data.trackfile = [];
  const row = {
    id: 11,
    albumId: 10,
    downloadId: 'hidden-id',
    title: 'old-name',
    size: 400,
    sizeleft: 100,
    timeleft: '00:15:30',
    status: 'downloading',
  };
  source.data.queue = { records: [row], totalRecords: 1 };
  const now = Date.now();
  await monitor.check(1);
  const view = async () => (await send(1, '')).items[0];
  const item = await view();
  assert.equal(item.percent, 75);
  assert.ok(item.eta >= now + 930000);
  assert.doesNotMatch(JSON.stringify(item), /hidden-id|old-name/);
  row.title = 'new-name';
  row.sizeleft = 50;
  await monitor.check(1);
  assert.equal((await view()).percent, 87);
  row.downloadId = 'conflict';
  assert.equal(await monitor.check(1), 'unavailable');
  assert.equal((await view()).eta, undefined);
  assert.equal((await view()).percent, undefined);
  assert.deepEqual(
    transferEstimate({ size: 0, sizeleft: -1, timeleft: '99.20:59:59' }),
    { percent: undefined, eta: undefined },
  );
  const future = new Date(Date.now() + 3600000);
  assert.equal(
    transferEstimate({ estimatedCompletionTime: future.toISOString() }).eta,
    +future,
  );
});

test('a changed monitored release cannot mark strict delivery complete even with all files', async (t) => {
  const { send, source, monitor } = await fixture(t);
  await send(1, 'create', create(1));
  await send(4, 'decide', { ...options, preset: '' });
  const local = {
    ...source.monitored,
    id: 20,
    albumId: 10,
    foreignReleaseId: album(7).group,
  };
  source.data.album = [
    {
      ...source.remote,
      id: 10,
      artistId: 9,
      artist: { ...source.remote.artist, id: 9 },
      releases: [local],
    },
  ];
  source.data.track = [1, 2].map((id) => ({
    id,
    albumId: 10,
    albumReleaseId: 20,
    hasFile: true,
    trackFileId: id,
  }));
  source.data.trackfile = [1, 2].map((id) => ({ id, albumId: 10, size: 50 }));
  await monitor.check(1);
  assert.equal((await send(1, '')).items[0].processing, 'review');
  local.foreignReleaseId = release;
  await monitor.check(1);
  assert.equal((await send(1, '')).items[0].processing, 'finished');
});

test('queued delivery edits recheck quota and identity and cannot change a leased or stale job', async (t) => {
  const { send, preset, sql, db, source } = await fixture(t);
  await preset();
  await send(1, 'create', create(1));
  await send(3, 'decide', approve);
  const fields = {
    id: '1',
    version: '1',
    preset: '1',
    strict: '1',
    delay: '1',
  };
  const edited = async () => (await send(4, 'delivery')).items[0].edit;
  assert.deepEqual(await edited(), { version: 1, delay: 0, presetId: null });
  assert.equal((await send(3, 'delivery')).items[0].edit, undefined);
  await send(3, 'options', fields, 403);
  await send(4, 'options', { ...fields, owner: '2' }, 400);
  await send(4, 'quota', { limit: '0' });
  await send(4, 'options', fields, 429);
  await send(4, 'quota', { limit: '1' });
  source.remote.foreignAlbumId = album(3).group;
  await send(4, 'options', fields, 502);
  source.remote.foreignAlbumId = album(1).group;
  await send(4, 'options', fields);
  assert.deepEqual(await edited(), { version: 2, delay: 1, presetId: 1 });
  await send(4, 'options', { ...fields, delay: '24' }, 409);
  assert.equal(
    sql("SELECT actor FROM events WHERE action='request-options'").actor,
    'operator',
  );
  assert.equal(sql('SELECT approvedBy FROM request_context').approvedBy, 4);
  assert.equal(sql('SELECT count(*) n FROM requests').n, 1);
  assert.equal(sql('SELECT owner FROM requests').owner, 1);
  assert.equal(sql("SELECT count(*) n FROM jobs WHERE kind='submit'").n, 1);
  assert.ok(claim(db, 'submit', Date.now() + day));
  assert.equal(await edited(), undefined);
  await send(4, 'options', { ...fields, version: '2', delay: '24' }, 409);
});

test('ordered suggestions preserve immutable reviewed settings and reject stale or injected rule changes', async (t) => {
  const { send, sql, preset } = await fixture(t);
  await preset();
  const { revision } = await send(4, 'presets/choices');
  const available = await send(4, 'presets', {
    ...choices,
    revision,
    name: 'Any',
    tag: '',
  });
  const previous = ruleOrder(available);
  assert.equal(previous, '1:off,2:off');
  const change = { previous, next: '1:EP,2:both' };
  await send(3, 'presets/rules', change, 403);
  await send(4, 'presets/rules', { previous, next: '2:Album,2:EP' }, 409);
  await send(4, 'presets/rules', { previous, next: '2:Album,9:EP' }, 409);
  assert.equal(ruleOrder(await send(4, 'presets')), previous);
  const ordered = await send(4, 'presets/rules', change);
  assert.equal(suggestedPreset(ordered, 'album')?.name, 'Any');
  assert.equal(suggestedPreset(ordered, 'EP')?.name, 'Lossless');
  await send(1, 'create', create(1));
  await send(4, 'decide', options);
  await send(4, 'presets/rules', change, 409);
  const next = await send(4, 'presets/rules', {
    previous: ruleOrder(ordered),
    next: '2:both,1:EP',
  });
  assert.equal(suggestedPreset(next, 'EP')?.name, 'Any');
  assert.equal(sql('SELECT presetId FROM request_options').presetId, 1);
});

test('multi-selection preview accounts for free follows and excluded items, then resumes after an independent failure', async (t) => {
  const { send, policy, services } = await fixture(t);
  const revision = (await policy()).revision;
  await send(4, 'windows', {
    revision,
    AlbumDays: '1',
    Album: '1',
    EPDays: '1',
    EP: '2',
  });
  await send(4, 'quota', { limit: '2' });
  await send(2, 'create', create(1));
  const reserve = selectionBudget();
  const check = async (id: number) =>
    reserve(await send(1, 'preview', album(id)), id % 2 ? 'Album' : 'EP');
  assert.equal(await check(1), undefined);
  const verify = services.verify;
  services.verify = async () => ({
    state: 'imported',
    profile: 'allowed',
    tracks: [],
  });
  assert.equal(await check(7), 'Already in Lidarr');
  services.verify = verify;
  assert.equal(await check(3), undefined);
  assert.match((await check(5))!, /Album allowance/);
  assert.equal(await check(2), undefined);
  assert.match((await check(4))!, /weekly allowance/);
  await send(1, 'create', { ...album(1), follow: '1' });
  await send(1, 'create', create(3));
  services.verify = async () => ({
    state: 'unknown',
    profile: 'unknown',
    tracks: [],
  });
  await send(1, 'create', create(2), 409);
  services.verify = verify;
  assert.equal((await send(1, 'preview', album(3))).active.relation, 'owner');
  assert.equal(
    (await send(1, 'preview', album(1))).active.relation,
    'following',
  );
  assert.equal((await send(1, 'preview', album(2))).active, undefined);
  await send(1, 'create', create(2));
  const page: RequestPage = await send(1, '');
  assert.equal(page.total, 3);
  assert.equal(page.quota.remaining, 0);
  const ownerView = await send(3, 'query', { ...filters, requester: '1' });
  assert.equal(ownerView.total, 2);
  assert.equal(ownerView.items[0].requesterId, 1);
  await send(1, 'query', { ...filters, view: 'mine', requester: '2' }, 400);
});

test('preflight diagnostics expose only fixed guidance to staff and disappear after a successful recheck', async (t) => {
  const { send, source, worker } = await fixture(t);
  await send(1, 'create', create(1));
  await send(3, 'decide', approve);
  source.data['system/status'] = { appName: 'private-marker' };
  assert.equal(await worker(), 'review');
  const page = await send(3, 'delivery');
  assert.match(page.items[0].preflight, /supported Lidarr version/);
  assert.doesNotMatch(JSON.stringify(page), /private-marker/);
  assert.equal((await send(1, '')).items[0].preflight, undefined);
  await send(4, 'retry', { id: '1' });
  assert.equal((await send(3, 'delivery')).items[0].preflight, undefined);
});

test('request previews distinguish stale, unconfigured, unsupported, denied and imported selections without charging', async (t) => {
  const { services, send, sql, rule } = await fixture(t);
  const saved = services.resolve;
  const current = services.config;
  const verify = services.verify;
  services.config = () => undefined;
  assert.equal(
    (await send(1, 'preview', album(1))).blocked,
    'Lidarr setup is incomplete.',
  );
  services.config = current;
  services.resolve = (fields) => ({ ...saved(fields), type: 'Single' });
  assert.match((await send(1, 'preview', album(1))).blocked, /album or EP/);
  services.resolve = saved;
  services.verify = async () => ({
    state: 'unknown',
    profile: 'unknown',
    reason: 'ambiguous',
    tracks: [],
  });
  assert.match((await send(1, 'preview', album(1))).blocked, /Unavailable/);
  services.verify = async () => ({
    state: 'missing',
    profile: 'excluded',
    tracks: [],
  });
  assert.match((await send(1, 'preview', album(1))).blocked, /excluded/);
  services.verify = async () => ({
    state: 'imported',
    profile: 'allowed',
    tracks: [],
  });
  assert.match((await send(1, 'preview', album(1))).blocked, /Already/);
  services.verify = verify;
  rule('1', 'request', 0);
  await send(1, 'preview', album(1), 403);
  await send(1, 'create', create(1), 403);
  assert.match((await send(1, 'status', album(1))).blocked, /cannot request/);
  assert.equal(sql('SELECT count(*) n FROM requests').n, 0);
});

test('a transient root substitution during preparation cannot reach the artist payload', async (t) => {
  const { send, source, preset, worker, writes } = await fixture(t);
  await preset();
  await send(1, 'create', create(1));
  await send(4, 'decide', options);
  const read = source.read;
  let changes = 0;
  source.read = async (route, params) =>
    route === 'rootfolder' && changes++ === 0
      ? [{ ...source.root, path: '/private/unapproved' }]
      : read(route, params);
  assert.equal(await worker(), 'review');
  assert.deepEqual(writes, []);
  assert.equal(changes, 2);
});

test('losing request access on a role change permanently stops owned work, including leased jobs', async (t) => {
  const { send, db, sql, rule } = await fixture(t);
  rule('1', 'request', 1);
  rule('moderator', 'request', 0);
  await send(1, 'create', create(1));
  await send(3, 'decide', approve);
  assert.ok(claim(db, 'submit', Date.now()));
  await send(4, '/member/bulk', { members: '1:0', action: 'moderator' });
  assert.equal(
    sql("SELECT state FROM jobs WHERE kind='submit'").state,
    'review',
  );
  assert.equal(sql("SELECT lease FROM jobs WHERE kind='submit'").lease, null);
  assert.equal(
    sql("SELECT count(*) n FROM permission_rules WHERE subject='1'").n,
    0,
  );
  await send(4, '/member/bulk', { members: '1:1', action: 'listener' });
  assert.equal(sql('SELECT processing FROM requests').processing, 'review');
  await send(4, '/member', { id: '1', role: 'moderator', enabled: '0' }, 400);
  assert.equal(sql('SELECT role FROM users WHERE id=1').role, 'listener');
});

test('permissions revoke only deliveries that depended on the lost grant, and promotions keep valid approvals', async (t) => {
  const { send, db, rule } = await fixture(t);
  const jobs = () =>
    db
      .prepare("SELECT state FROM jobs WHERE kind='submit' ORDER BY requestId")
      .all()
      .map((j) => j.state);
  rule('3', 'advanced', 1);
  for (const id of [1, 2, 3, 4])
    await send(id === 3 ? 3 : 1, 'create', create(id));
  await send(3, 'decide', { ...approve, strict: '1', preset: '' });
  await send(3, 'decide', { ...approve, id: '2', delay: '24' });
  await send(4, 'decide', { ...approve, id: '3' });
  await send(3, 'decide', { ...approve, id: '4' });
  assert.deepEqual(jobs(), ['queued', 'queued', 'queued', 'queued']);
  await send(4, '/permissions', {
    subject: '3',
    grants: '',
    denials: '',
    revision: '0',
  });
  assert.deepEqual(jobs(), ['review', 'review', 'queued', 'queued']);
  await send(4, '/permissions', {
    subject: '3',
    grants: '',
    denials: 'request',
    revision: '1',
  });
  assert.deepEqual(jobs(), ['review', 'review', 'review', 'queued']);
  await send(4, '/member', { id: '3', role: 'admin', enabled: '1' });
  assert.deepEqual(jobs(), ['review', 'review', 'review', 'queued']);
  await send(4, '/member', { id: '3', role: 'listener', enabled: '1' });
  assert.deepEqual(jobs(), ['review', 'review', 'review', 'review']);
});

test('changing automatic approval from both release types to one preserves eligible queued work', async (t) => {
  const { send, db, policy, login } = await fixture(t);
  const grant = { ids: '1', mode: 'both', revision: (await policy()).revision };
  const approved = await send(4, 'bulk-auto', grant);
  login(1);
  await send(1, 'create', create(1));
  await send(1, 'create', create(2));
  await send(4, 'bulk-auto', {
    ...grant,
    mode: 'EP',
    revision: approved.revision,
  });
  assert.deepEqual(
    db
      .prepare("SELECT state FROM jobs WHERE kind='submit' ORDER BY requestId")
      .all()
      .map((r) => r.state),
    ['review', 'queued'],
  );
});

test('transfers of old requests charge at acceptance and roll back atomically on weekly or type exhaustion', async (t) => {
  const { send, db, sql, policy } = await fixture(t);
  for (const id of [1, 3]) await send(1, 'create', create(id));
  db.prepare('UPDATE requests SET created=?').run(Date.now() - 10 * day);
  await send(4, '/member/bulk', { members: '1:0', action: 'disable' });
  const transfer = { from: '1', to: '2' };
  await send(3, '/member/transfer', transfer, 403);
  await send(4, '/member/transfer', { from: '1', to: '2e0' }, 400);
  await send(4, 'quota', { limit: '1' });
  await send(4, '/member/transfer', transfer, 429);
  assert.equal(sql('SELECT count(*) n FROM transfers').n, 0);
  await send(4, 'quota', { limit: '2' });
  const windows = {
    revision: (await policy()).revision,
    Album: '1',
    AlbumDays: '2',
    EP: '',
    EPDays: '1',
  };
  const updated = await send(4, 'windows', windows);
  await send(4, '/member/transfer', transfer, 429);
  assert.equal(sql('SELECT count(*) n FROM requests WHERE owner=1').n, 2);
  assert.equal(
    sql("SELECT count(*) n FROM events WHERE action='request-transfer'").n,
    0,
  );
  await send(4, 'windows', {
    ...windows,
    Album: '2',
    revision: updated.revision,
  });
  const before = Date.now();
  await send(4, '/member/transfer', transfer);
  const owned = await send(2, '');
  assert.equal(owned.quota.remaining, 0);
  assert.equal(owned.budgets[0].remaining, 0);
  assert.ok(owned.reset >= before + 7 * day);
  assert.ok(owned.budgets[0].reset >= before + 2 * day);
  assert.equal(sql('SELECT count(*) n FROM transfers').n, 2);
  await send(2, 'create', create(5), 429);
});

test('multi-hop transfers keep original and intermediate charges, names and actor attribution private', async (t) => {
  const { send, db, sql, login } = await fixture(t);
  await send(4, 'quota', { limit: '1' });
  await send(1, 'create', create(1));
  await send(2, 'create', { ...create(1), follow: '1' });
  await send(4, '/member/bulk', { members: '1:0', action: 'disable' });
  await send(4, '/member/transfer', { from: '1', to: '2' });
  assert.equal(sql('SELECT count(*) n FROM followers').n, 0);
  await send(4, '/member/bulk', { members: '2:0', action: 'disable' });
  await send(4, '/member/transfer', { from: '2', to: '3' });
  await send(4, '/member/bulk', { members: '1:1,2:1', action: 'enable' });
  for (const id of [1, 2, 3]) {
    login(id);
    const mine = await send(id, '');
    assert.equal(mine.quota.remaining, 0);
    assert.equal(mine.total, id === 3 ? 1 : 0);
    assert.doesNotMatch(
      JSON.stringify(mine),
      /member-|reviewer|operator|transfers"/,
    );
    await send(id, 'create', create(5), 429);
  }
  const entry = (await send(4, 'history')).items[0];
  assert.equal(entry.requester, 'reviewer');
  assert.equal(entry.onBehalfBy, undefined);
  assert.deepEqual(
    entry.transfers.map((x: Record<string, string>) => [
      x.sender,
      x.recipient,
      x.actor,
    ]),
    [
      ['member-one', 'member-two', 'operator'],
      ['member-two', 'reviewer', 'operator'],
    ],
  );
  assert.equal(
    sql("SELECT count(*) n FROM request_history WHERE action='transferred'").n,
    2,
  );
  await send(4, '/member/bulk', { members: '3:0', action: 'disable' });
  await send(4, '/member/transfer', { from: '3', to: '1' });
  assert.equal(sql('SELECT count(*) n FROM transfers').n, 3);
  await send(4, 'quota', { limit: '2' });
  assert.equal((await send(1, '')).quota.remaining, 1);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});
