import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import { accounts } from './auth.mts';
import { digest, migrate } from './database.mts';
import { preferences, registerPreferences } from './preferences.mts';
import type { Preferences, Source } from '../shared/contracts.mts';

const defaults: Preferences = {
  revision: 1,
  title: 'Lidseerr',
  defaultSource: '',
  hideRequested: false,
  hideAvailable: false,
  cacheImages: false,
  allowPartial: true,
  allowEP: true,
  dnsCacheEnabled: false,
  dnsCacheForceMinTtl: 0,
  dnsCacheForceMaxTtl: 300,
  timeout: 12,
  pollMinutes: 1,
  libraryHours: 6,
};
const payload = {
  revision: '1',
  title: '  Music Club  ',
  defaultSource: 'Plex',
  hideRequested: '1',
  hideAvailable: '1',
  cacheImages: '1',
  allowPartial: '0',
  allowEP: '0',
  dnsCacheEnabled: '1',
  dnsCacheForceMinTtl: '1',
  dnsCacheForceMaxTtl: '100',
  timeout: '60',
  pollMinutes: '60',
  libraryHours: '24',
};

async function fixture(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  migrate(db, true);
  db.exec(`INSERT INTO users VALUES(1,'listener','hash','listener',1),
 (2,'reviewer','hash','moderator',1),(3,'owner','hash','admin',1)`);
  for (const id of [1, 2, 3])
    db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(
      digest('login-' + id),
      id,
      Date.now(),
      Date.now(),
    );
  const app = Fastify();
  t.after(async () => {
    await app.close();
    db.close();
  });
  await app.register(cookie);
  await app.register(rateLimit, { global: false });
  const info = {
    origin: 'https://music.example',
    sources: ['Lidarr', 'Plex'] as Source[],
    images: 4,
    feeds: 8,
    writer: false,
    version: 'test',
    schema: 8,
    secret: 'private-token',
    clears: 0,
    fail: false,
  };
  registerPreferences(
    app,
    db,
    accounts(app, db, false),
    () => info,
    () => {
      if (info.fail) throw Error('private-token');
      info.clears++;
      info.images = 0;
      info.feeds = 0;
    },
  );
  async function call(
    id = 3,
    data?: Record<string, unknown>,
    expected = 200,
    cache = false,
    csrf = true,
  ) {
    const raw = 'login-' + id;
    const reply = await app.inject({
      method: data ? 'POST' : 'GET',
      url: '/api/v1/preferences' + (cache ? '/cache' : ''),
      headers: {
        cookie: 'lidseerr-dev=' + raw,
        'x-csrf-token': csrf ? digest('csrf:' + raw) : 'bad',
      },
      payload: data,
    });
    assert.equal(reply.statusCode, expected, reply.body);
    assert.ok(!reply.body.includes('private-token'));
    return reply.json();
  }
  const events = () =>
    db
      .prepare('SELECT key,actor,action,outcome FROM events ORDER BY rowid')
      .all()
      .map((row) => ({ ...row }));
  return { call, db, info, events };
}

test('singleton defaults and diagnostics expose only the intended settings fields', async (t) => {
  const { call, db } = await fixture(t);
  assert.deepEqual(preferences(db), defaults);
  assert.deepEqual(await call(), {
    preferences: defaults,
    origin: 'https://music.example',
    sources: ['Lidarr', 'Plex'],
    images: 4,
    feeds: 8,
    writer: false,
    version: 'test',
    schema: 8,
  });
  assert.throws(() => db.exec('INSERT INTO preferences(id) VALUES(2)'));
  for (const bad of [
    'timeout=4',
    'pollMinutes=0',
    'libraryHours=25',
    'allowEP=2',
    "defaultSource='Other'",
  ])
    assert.throws(() => db.exec('UPDATE preferences SET ' + bad));
});

test('only administrators can inspect settings and both writes require recent authentication and CSRF', async (t) => {
  const { call, db, info, events } = await fixture(t);
  for (const id of [0, 1, 2]) {
    const code = id === 0 ? 401 : 403;
    await call(id, undefined, code);
    await call(id, payload, code);
    await call(id, {}, code, true);
  }
  await call(3, payload, 403, false, false);
  await call(3, {}, 403, true, false);
  db.exec('UPDATE sessions SET created=created-301000 WHERE userId=3');
  await call();
  await call(3, payload, 403);
  await call(3, {}, 403, true);
  assert.equal(info.clears, 0);
  assert.deepEqual(events(), []);
  assert.deepEqual(preferences(db), defaults);
});

test('saves all fields, rejects competing revisions and flushes only on cache policy changes or explicit clears', async (t) => {
  const { call, db, info, events } = await fixture(t);
  const result = await call(3, payload);
  assert.deepEqual(result.preferences, {
    revision: 2,
    title: 'Music Club',
    defaultSource: 'Plex',
    hideRequested: true,
    hideAvailable: true,
    cacheImages: true,
    allowPartial: false,
    allowEP: false,
    dnsCacheEnabled: true,
    dnsCacheForceMinTtl: 1,
    dnsCacheForceMaxTtl: 100,
    timeout: 60,
    pollMinutes: 60,
    libraryHours: 24,
  });
  assert.equal(result.images, 0);
  assert.equal(result.feeds, 0);
  assert.equal(info.clears, 1);
  await call(3, { ...payload, cacheImages: '0' }, 409);
  assert.deepEqual(preferences(db), result.preferences);
  info.images = 1;
  const next = await call(3, {
    ...payload,
    revision: '2',
    defaultSource: '',
    title: '音'.repeat(40),
    timeout: '5',
    pollMinutes: '1',
    libraryHours: '1',
  });
  assert.equal(next.images, 1);
  assert.equal(next.preferences.revision, 3);
  const clear = await call(3, {}, 200, true);
  assert.equal(clear.images, 0);
  assert.deepEqual(clear.preferences, next.preferences);
  assert.equal(info.clears, 2);
  assert.deepEqual(
    events(),
    ['preferences', 'preferences', 'clear-cache'].map((action) => ({
      key: 'setup',
      actor: 'owner',
      action,
      outcome: 'success',
    })),
  );
  await call(3, { ...payload, revision: '3', cacheImages: '0' });
  assert.equal(info.clears, 3);
});

test('unsupported sources, unsafe titles, noncanonical values, extra and missing fields are rejected', async (t) => {
  const { call, db, info, events } = await fixture(t);
  for (const field of [
    { dnsCacheEnabled: '2' },
    { dnsCacheForceMinTtl: '61' },
    { dnsCacheForceMaxTtl: '3601' },
    { dnsCacheForceMaxTtl: '10', dnsCacheForceMinTtl: '11' },
    { revision: '0' },
    { title: '  ' },
    { title: 'x'.repeat(41) },
    { title: 'malicious\ntext' },
    { title: '<script>' },
    { title: 'hidden\u202e' },
    { defaultSource: 'Jellyfin' },
    { defaultSource: 'unknown' },
    { timeout: '4' },
    { timeout: '61' },
    { timeout: '1e1' },
    { pollMinutes: '0' },
    { pollMinutes: '61' },
    { libraryHours: '25' },
    { libraryHours: '0' },
    { allowPartial: 1 },
    { allowEP: 'true' },
    { cacheImages: '2' },
    { hideRequested: '01' },
    { hideAvailable: '-1' },
    { allowHttp: '1' },
  ])
    await call(3, { ...payload, ...field }, 400);
  await call(3, { revision: '1' }, 400);
  await call(3, { all: 'true' }, 400, true);
  assert.deepEqual(preferences(db), defaults);
  assert.deepEqual(events(), []);
  assert.equal(info.clears, 0);
});

test('poll timing changes respect prior attempts, overdue work and immediate checks', async (t) => {
  const { call, db } = await fixture(t);
  const now = Date.now();
  db.exec(`INSERT INTO album_snapshots VALUES(1,'11111111-1111-1111-1111-111111111111',
 '22222222-2222-2222-2222-222222222222',1,'Artist','Album',0)`);
  for (const id of [1, 2, 3, 4]) {
    db.prepare(
      `INSERT INTO requests(id,releaseGroup,snapshotId,owner,created,decision,processing)
    SELECT ?,releaseGroup,id,1,0,'approved',? FROM album_snapshots`,
    ).run(id, id === 1 ? 'waiting' : 'finished');
    db.prepare(
      `INSERT INTO request_progress(requestId,attempted,due,failed,state,library)
   VALUES(?,?,?,0,?,'unknown')`,
    ).run(
      id,
      now - 1000,
      id === 3 ? 0 : id === 4 ? now - 10 : now + 60000,
      id === 1 ? 'waiting' : 'finished',
    );
  }
  await call(3, payload);
  assert.deepEqual(
    db
      .prepare('SELECT due FROM request_progress ORDER BY requestId')
      .all()
      .map((row) => row.due),
    [now - 1000 + 3600000, now - 1000 + 86400000, 0, now - 10],
  );
});

test('failed cache clears or audit writes cannot commit settings or success events', async (t) => {
  const { call, db, info, events } = await fixture(t);
  info.fail = true;
  await call(3, payload, 503);
  await call(3, {}, 503, true);
  assert.deepEqual(preferences(db), defaults);
  assert.deepEqual(events(), []);
  info.fail = false;
  db.exec(
    "CREATE TRIGGER fail_audit BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT,'audit unavailable');END",
  );
  await call(3, payload, 500);
  await call(3, {}, 500, true);
  assert.deepEqual(preferences(db), defaults);
  assert.equal(info.clears, 0);
});
