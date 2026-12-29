import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { application, connection } from './server.mts';
import { runtimeIntegrations } from './credentials.mts';
import { digest, migrate, token } from './database.mts';
import type { HealthStatus, Source } from '../shared/contracts.mts';

const host = '127.0.0.1:5056',
  origin = 'http://' + host;
const version = '3.1.6.5079';
const rotate = { source: 'Lidarr', slot: 'A', revision: '1' };
const check = { source: 'Lidarr', revision: '1' };
const old = 'privateOldKey',
  next = 'privateNewKey';
async function fixture(t: TestContext, source: Source = 'Lidarr') {
  const db = new DatabaseSync(':memory:');
  migrate(db, token());
  const dir = mkdtempSync(join(tmpdir(), 'lidseerr-slot-'));
  const a = join(dir, 'a'),
    b = join(dir, 'b');
  writeFileSync(a, old, { mode: 0o600 });
  writeFileSync(b, next, { mode: 0o600 });
  const base = 'http://127.0.0.1:8686/';
  const prefix = source.toUpperCase();
  const env: NodeJS.ProcessEnv = {
    [prefix + '_URL']: base,
    [prefix + '_KEY_FILE']: a,
    [prefix + '_KEY_FILE_B']: b,
  };
  const runtime = () => runtimeIntegrations(db, env, connection);
  const { integration, candidates, rotations } = runtime();
  const library = {
    Plex: '7',
    Jellyfin: 'a'.repeat(32),
    Navidrome: 'account',
    Lidarr: '',
  }[source];
  const scope = source === 'Lidarr' ? digest(base) : candidates[0].scope;
  db.prepare('INSERT INTO connections VALUES(?,?,?,?,?,42)').run(
    source,
    scope,
    version,
    library,
    'private-profile',
  );
  db.exec(`UPDATE settings SET rootFolderId=1,qualityProfileId=2,metadataProfileId=3,setupComplete=1;
    INSERT INTO users VALUES(1,'manager','digest','admin',1),(2,'member','digest','listener',1),(3,'reviewer','digest','moderator',1);
    INSERT INTO auto_approval VALUES(2);
    INSERT INTO album_snapshots VALUES(1,'31018e7c-93de-440b-8235-47287816c4bf','1ee54860-a957-4a2a-9a5f-f30d407ecb9c',1,'Band','Album',7);
    INSERT INTO requests(snapshotId,releaseGroup,owner,created,decision,processing)
    SELECT id,releaseGroup,2,8,'approved','queued' FROM album_snapshots;
    INSERT INTO jobs(kind,requestId,generation,due) VALUES('submit',1,0,99);
    INSERT INTO request_progress(requestId,attempted,checked,due,failed,state,library) VALUES(1,6,5,10,1,'review','unknown');
    INSERT INTO notification_events VALUES(1,1,'hold','secret-event',9,9),(2,1,'recovered','secret-event',10,10);
    INSERT INTO discord_delivery VALUES(1,'secret-event','failed',2,9),(2,'secret-event','uncertain',1,10);`);
  const signIn = (id: number, age = 0) =>
    db
      .prepare('INSERT OR REPLACE INTO sessions VALUES(?,?,?,?)')
      .run(digest('session' + id), id, Date.now() - age, Date.now());
  for (const id of [1, 2, 3]) signIn(id);
  const app = await application(
    db,
    origin,
    integration,
    '',
    [],
    candidates,
    undefined,
    rotations,
  );
  t.after(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const calls: string[] = [];
  const remote = {
    fail: false,
    before: () => {},
    root: 1,
    serverVersion: version,
  };
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    const headers = new Headers(init.headers);
    const key =
      headers.get('X-Api-Key') ??
      headers.get('X-Plex-Token') ??
      headers.get('Authorization')?.split('Token="')[1].slice(0, -1) ??
      (init.body as URLSearchParams).get('apiKey')!;
    calls.push(key);
    remote.before();
    if (remote.fail) throw Error('secret-event ' + key);
    const path = url.pathname;
    if (source === 'Plex')
      return Response.json({
        MediaContainer:
          path === '/identity'
            ? { machineIdentifier: 'safe', version }
            : path === '/library/sections'
              ? {
                  Directory: [{ type: 'artist', key: library, title: 'Music' }],
                }
              : { size: 0 },
      });
    if (source === 'Jellyfin')
      return Response.json(
        path === '/System/Info/Public'
          ? { Id: 'safe', ProductName: 'Jellyfin', Version: version }
          : {
              Items:
                path === '/Library/MediaFolders'
                  ? [{ Id: library, Name: 'Music', CollectionType: 'music' }]
                  : [],
            },
      );
    if (source === 'Navidrome')
      return Response.json({
        'subsonic-response': {
          status: 'ok',
          type: 'navidrome',
          serverVersion: version,
          musicFolders: { musicFolder: [{ id: 1 }] },
          albumList2: { album: [] },
        },
      });
    const data: Record<string, unknown> = {
      'system/status': { appName: 'Lidarr', version: remote.serverVersion },
      rootfolder: [{ id: remote.root, name: 'Music', accessible: true }],
      qualityprofile: [{ id: 2, name: 'Lossless' }],
      metadataprofile: [{ id: 3, name: 'Standard' }],
      artist: [],
    };
    return Response.json(data[path.slice('/api/v1/'.length)]);
  });
  const call = async (
    route = '',
    payload?: Record<string, string>,
    id = 1,
    csrf = true,
  ) => {
    const raw = 'session' + id;
    const response = await app.inject({
      url:
        '/api/v1/' +
        (route.startsWith('discover') ? route : 'integrations' + route),
      method: payload ? 'POST' : 'GET',
      headers: {
        host,
        origin,
        cookie: 'lidseerr-dev=' + raw,
        'x-csrf-token': csrf ? digest('csrf:' + raw) : 'bad',
      },
      payload,
    });
    for (const value of [
      old,
      next,
      dir,
      base,
      scope,
      'secret-event',
      'private-profile',
    ])
      assert.ok(!response.body.includes(value));
    return response;
  };
  const status = async () => (await call()).json<HealthStatus>();
  return {
    call,
    status,
    db,
    a,
    b,
    runtime,
    signIn,
    remote,
    calls,
    env,
    integration,
  };
}

test('staff see only aggregate health and freshness, and only a fresh administrator session can switch credentials', async (t) => {
  const { call, signIn, calls } = await fixture(t);
  assert.equal((await call('', undefined, 0)).statusCode, 401);
  assert.equal((await call('', undefined, 2)).statusCode, 403);
  const response = await call('', undefined, 3);
  assert.equal(response.statusCode, 200);
  const info = response.json<HealthStatus>();
  assert.equal(info.services[0].version, version);
  assert.equal('slot' in info.services[0], false);
  assert.equal(info.jobs.queued, 1);
  assert.deepEqual(info.progress, { checked: 5, failed: 1 });
  assert.deepEqual(info.deliveries, { failed: 1, pending: 0, uncertain: 1 });
  for (const id of [2, 3]) {
    assert.equal((await call('/test', check, id)).statusCode, 403);
    assert.equal((await call('/rotate', rotate, id)).statusCode, 403);
  }
  assert.equal((await call('/rotate', rotate, 1, false)).statusCode, 403);
  assert.equal(
    (await call('/rotate', { ...rotate, key: 'bad' })).statusCode,
    400,
  );
  signIn(1, 301000);
  assert.equal((await call('/rotate', rotate)).statusCode, 403);
  assert.equal(calls.length, 0);
});

test('a failed key or profile check leaves working credentials, configuration and queued work intact', async (t) => {
  const { db, call, status, remote, calls, b } = await fixture(t);
  const jobs = db.prepare("SELECT * FROM jobs WHERE kind='submit'").all();
  assert.equal((await call('/test', check)).statusCode, 200);
  remote.fail = true;
  assert.equal((await call('/rotate', rotate)).statusCode, 502);
  assert.equal((await status()).services[0].healthy, true);
  assert.equal((await call('/test', check)).statusCode, 502);
  assert.equal((await status()).services[0].healthy, false);
  remote.fail = false;
  remote.root = 5;
  assert.equal((await call('/rotate', rotate)).statusCode, 502);
  remote.root = 1;
  remote.serverVersion = '3.3.3.3';
  assert.equal((await call('/rotate', rotate)).statusCode, 502);
  remote.serverVersion = version;
  chmodSync(b, 0o644);
  assert.equal((await call('/rotate', rotate)).statusCode, 502);
  chmodSync(b, 0o600);
  remote.before = () => writeFileSync(b, 'different');
  assert.equal((await call('/rotate', rotate)).statusCode, 502);
  assert.equal((await call('/test', check)).statusCode, 200);
  assert.equal(calls.at(-1), old);
  assert.equal((await status()).services[0].slot, 'A');
  assert.equal((await status()).revision, 1);
  assert.deepEqual(
    db.prepare("SELECT * FROM jobs WHERE kind='submit'").all(),
    jobs,
  );
  const events = db
    .prepare("SELECT * FROM events WHERE action='rotate-Lidarr'")
    .all();
  assert.equal(events.length, 5);
  assert.ok(
    events.every((e) => e.outcome === 'failed' && e.actor === 'manager'),
  );
});

test('rotation survives restart without a fallback or a new submission grant and preserves the verified target', async (t) => {
  const { call, db, runtime, integration, calls, env } = await fixture(t);
  db.exec(
    "UPDATE jobs SET state='leased',lease='test',expires=9999999999999 WHERE kind='submit'",
  );
  assert.equal((await call('/rotate', rotate)).statusCode, 409);
  db.exec(
    "UPDATE jobs SET state='queued',lease=NULL,expires=NULL WHERE kind='submit'",
  );
  const response = await call('/rotate', rotate);
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.json<HealthStatus>().services[0].slot, 'B');
  assert.equal((await call('/rotate', rotate)).statusCode, 409);
  assert.equal(
    (await call('/rotate', { ...rotate, revision: '2' })).statusCode,
    409,
  );
  assert.equal(
    db.prepare('SELECT checked FROM connections').get()?.checked,
    42,
  );
  assert.equal(
    db.prepare("SELECT state FROM jobs WHERE kind='submit'").get()?.state,
    'queued',
  );
  const restarted = runtime();
  for (const client of [integration!, restarted.integration!]) {
    assert.equal(client.write, undefined);
    await client.read('artist');
    assert.equal(calls.at(-1), next);
  }
  const saved = env.LIDARR_KEY_FILE_B;
  delete env.LIDARR_KEY_FILE_B;
  assert.throws(runtime);
  env.LIDARR_KEY_FILE_B = saved;
  assert.equal(
    (await call('/rotate', { ...rotate, slot: 'B', revision: '2' })).statusCode,
    200,
  );
  assert.equal(
    (await call('/test', { ...check, revision: '3' })).statusCode,
    200,
  );
  assert.equal(calls.at(-1), old);
});

test('a competing save, revoked session or audit failure cannot commit an in-flight credential change', async (t) => {
  const { call, status, db, remote, signIn } = await fixture(t);
  remote.before = () => db.exec('UPDATE settings SET revision=2');
  assert.equal((await call('/rotate', rotate)).statusCode, 409);
  remote.before = () => db.exec('DELETE FROM sessions');
  assert.equal(
    (await call('/rotate', { ...rotate, revision: '2' })).statusCode,
    401,
  );
  signIn(1);
  remote.before = () => {};
  db.exec(
    "CREATE TRIGGER reject BEFORE INSERT ON events WHEN NEW.outcome='success' BEGIN SELECT RAISE(ABORT,'blocked'); END;",
  );
  assert.equal(
    (await call('/rotate', { ...rotate, revision: '2' })).statusCode,
    502,
  );
  assert.equal((await status()).services[0].slot, 'A');
  assert.equal((await status()).revision, 2);
});

for (const source of ['Plex', 'Jellyfin', 'Navidrome'] as const) {
  test(
    source +
      ' validates the selected library and drops cached shelves on rotation',
    async (t) => {
      const { call, status, runtime, remote, calls } = await fixture(t, source);
      const browse = () => call('discover', { source, query: '', artist: '' });
      assert.equal((await browse()).statusCode, 200);
      assert.ok(
        (await status()).services.find((s) => s.name === source)?.catalog,
      );
      remote.fail = true;
      assert.equal(
        (await call('/rotate', { ...rotate, source })).statusCode,
        502,
      );
      remote.fail = false;
      assert.equal((await call('/test', { ...check, source })).statusCode, 200);
      assert.equal(calls.at(-1), old);
      const result = await call('/rotate', { ...rotate, source });
      assert.equal(result.statusCode, 200, result.body);
      assert.equal(
        (await status()).services.find((s) => s.name === source)?.catalog,
        undefined,
      );
      calls.length = 0;
      assert.equal((await browse()).statusCode, 200);
      await runtime().candidates[0].inspect();
      assert.ok(calls.length >= 2 && calls.every((key) => key === next));
    },
  );
}
