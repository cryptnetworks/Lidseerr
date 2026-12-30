import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import { EventEmitter, once } from 'node:events';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os, { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import { test, type TestContext } from 'node:test';
import { inspect } from 'node:util';
import type {
  HealthStatus,
  SetupStatus,
  Source,
} from '../shared/contracts.mts';
import { runtimeIntegrations } from './credentials.mts';
import { digest, migrate } from './database.mts';
import { ServiceDnsError } from './service-request.mts';
import { application, connection } from './server.mts';

const origin = 'http://127.0.0.1:5056';
const url = {
  Lidarr: 'http://192.168.40.10:8686/',
  Plex: 'https://192.168.40.11:32400/',
  Jellyfin: 'https://192.168.40.12:8096/',
  Navidrome: 'https://192.168.40.13:4533/',
};
const sources = Object.keys(url) as Source[];
const marker = 'syntheticPrivateCredential';
const key = (source: string) => (marker + source).padEnd(40, '0');
const music = { Plex: '7', Jellyfin: 'a'.repeat(32), Navidrome: 'account' };
const version = '3.1.6.5079';
const route = 'setup/connection';
const disconnect = 'setup/disconnect';
function input(source: Source, revision = 1) {
  return {
    source,
    url: url[source].slice(0, -1),
    key: key(source),
    allowHttp: source === 'Lidarr' ? '1' : '0',
    revision: String(revision),
  };
}

async function fixture(
  t: TestContext,
  provision?: 'locked' | 'unlocked',
  connect = connection,
) {
  const dir = mkdtempSync(join(tmpdir(), 'lidseerr-ui-'));
  const data = join(dir, 'data');
  mkdirSync(data, { mode: 0o700 });
  const file = join(data, 'lidseerr.sqlite');
  let db = new DatabaseSync(file);
  migrate(db, true);
  db.exec(`INSERT INTO users VALUES(1,'manager','hash','admin',1),
    (2,'listener','hash','listener',1),(3,'moderator','hash','moderator',1),(4,'peer','hash','admin',1)`);
  for (const id of [1, 2, 3, 4])
    db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(
      digest('session' + id),
      id,
      Date.now(),
      Date.now(),
    );

  const env: NodeJS.ProcessEnv = {};
  if (provision) {
    for (const name of ['Lidarr', 'Plex', 'Jellyfin'] as const) {
      const path = join(dir, name);
      writeFileSync(path, key(name), { mode: 0o600 });
      env[name.toUpperCase() + '_URL'] = url[name];
      env[name.toUpperCase() + '_KEY_FILE'] = path;
    }
    env.ALLOW_PRIVATE_HTTP = '1';
    if (provision === 'locked') {
      env.LIDARR_SUBMISSION_URL = url.Lidarr;
      env.PLEX_SECTION_ID = music.Plex;
    }
  }

  const calls: { path: string; key: string; url: string }[] = [];
  const logs: string[] = [];
  for (const level of ['error', 'warn', 'info', 'log'] as const)
    t.mock.method(console, level, (...args: unknown[]) =>
      logs.push(inspect(args)),
    );
  const remote: { root: number; before?: (path: string) => Promise<void> } = {
    root: 1,
  };
  async function respond(target: URL, init: RequestInit) {
    const headers = new Headers(init.headers);
    const supplied =
      headers.get('x-api-key') ??
      headers.get('x-plex-token') ??
      headers.get('authorization')?.split('Token="')[1]?.slice(0, -1) ??
      (init.body as URLSearchParams)?.get('apiKey') ??
      '';
    const path = target.pathname;
    calls.push({ path, key: supplied, url: target.href });
    await remote.before?.(path);
    if (supplied === key('invalid'))
      throw Error('upstream failure ' + supplied);
    const entries: Record<string, unknown> = {
      '/api/v1/system/status': { appName: 'Lidarr', version },
      '/api/v1/rootfolder': [
        { id: remote.root, name: 'Music', accessible: true },
      ],
      '/api/v1/qualityprofile': [{ id: 2, name: 'Lossless' }],
      '/api/v1/metadataprofile': [{ id: 3, name: 'Standard' }],
      '/api/v1/queue': { records: [], totalRecords: 0 },
      '/api/v1/artist': [{ id: 1, artistName: 'Lidarr Artist' }],
      '/identity': { MediaContainer: { machineIdentifier: 'server', version } },
      '/library/sections': {
        MediaContainer: {
          Directory: [{ type: 'artist', key: music.Plex, title: 'Music' }],
        },
      },
      '/library/sections/7/all': {
        MediaContainer: {
          Metadata: [{ type: 'album', ratingKey: '8', title: 'Plex Album' }],
        },
      },
      '/System/Info/Public': {
        Id: 'server',
        ProductName: 'Jellyfin',
        Version: version,
      },
      '/Library/MediaFolders': {
        Items: [{ Id: music.Jellyfin, Name: 'Music', CollectionType: 'music' }],
      },
      '/Items': { Items: [{ Id: '8', Name: 'Jellyfin Album' }] },
    };
    if (path.startsWith('/rest/'))
      return Response.json({
        'subsonic-response': {
          status: 'ok',
          type: 'navidrome',
          serverVersion: version,
          musicFolders: { musicFolder: [{ id: 1 }] },
          albumList2: { album: [{ id: '8', name: 'Navidrome Album' }] },
        },
      });
    return entries[path]
      ? Response.json(entries[path])
      : new Response(null, { status: 404 });
  }
  t.mock.method(globalThis, 'fetch', respond);

  const start = () => {
    const runtime = runtimeIntegrations(db, env, connect, data);
    return application(
      db,
      origin,
      runtime.integration,
      '',
      [],
      runtime.candidates,
      undefined,
      runtime.rotations,
      runtime.settings,
    );
  };
  let app = await start();
  const files = () =>
    readdirSync(data, { recursive: true, encoding: 'utf8' }).filter((name) =>
      statSync(join(data, name)).isFile(),
    );
  const settings = () =>
    files().filter((name) => !name.startsWith('lidseerr.sqlite'));
  function redacted(text: string | Buffer) {
    assert.ok(!text.includes(marker), 'Leaked a private credential');
  }
  t.after(async () => {
    try {
      await app.close();
      redacted(JSON.stringify(db.prepare('SELECT * FROM events').all()));
      for (const name of files()) {
        if (name.startsWith('lidseerr.sqlite'))
          redacted(readFileSync(join(data, name)));
        else assert.equal(statSync(join(data, name)).mode & 0o077, 0);
      }
      redacted(logs.join(' '));
      for (const call of calls) redacted(call.url);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
  async function restart() {
    await app.close();
    db.close();
    db = new DatabaseSync(file);
    migrate(db);
    app = await start();
  }
  async function call(
    path: string,
    payload?: object,
    code = 200,
    id = 1,
    csrf = true,
  ) {
    const raw = 'session' + id;
    const result = await app.inject({
      url: '/api/v1/' + path,
      method: payload ? 'POST' : 'GET',
      payload,
      headers: {
        host: new URL(origin).host,
        origin,
        cookie: 'lidseerr-dev=' + raw,
        'x-csrf-token': csrf ? digest('csrf:' + raw) : 'invalid',
      },
    });
    redacted(result.body);
    assert.ok(!result.body.includes(dir), 'Leaked private directory');
    assert.equal(result.statusCode, code, path + ' ' + result.body);
    return result.body ? result.json() : undefined;
  }
  const status = async (): Promise<SetupStatus> => call('setup');
  async function stage(source: Source, edit: Record<string, string> = {}) {
    const payload = { ...input(source, (await status()).revision), ...edit };
    const { options, check, revision } = await call(route, payload);
    assert.equal(String(revision), payload.revision);
    const library = source === 'Lidarr' ? '' : music[source];
    if (source === 'Lidarr') assert.equal(options.folders[0].id, '1');
    else assert.equal(options.libraries[0].id, library);
    return {
      source,
      check,
      revision: String(revision),
      library,
      ...(library
        ? { root: '', quality: '', metadata: '' }
        : { root: '1', quality: '2', metadata: '3' }),
    };
  }
  async function health(
    source: Source,
    expected = key(source),
    target = url[source],
  ) {
    const offset = calls.length;
    const result = await call('integrations/test', {
      source,
      revision: String((await status()).revision),
    });
    assert.equal(
      result.services.find((s: { name: string }) => s.name === source).healthy,
      true,
    );
    const checked = calls.slice(offset);
    assert.ok(
      checked.length > 0 &&
        checked.every((c) => c.url.startsWith(target) && c.key === expected),
      'Incorrect active destination or credential',
    );
  }
  const externalKey = (source: Source) =>
    readFileSync(join(dir, source), 'utf8');
  return {
    db,
    call,
    stage,
    status,
    health,
    settings,
    calls,
    remote,
    respond,
    restart,
    externalKey,
  };
}

test('Lidarr and one playback service activate after saving, preserving dormant credentials privately across restarts', async (t) => {
  const { stage, status, health, call, settings, restart, calls } =
    await fixture(t);
  assert.deepEqual(await call('libraries'), []);
  const verify = async (source: Source) => {
    const service = (await status()).services.find((s) => s.name === source)!;
    assert.equal(service.active, true);
    assert.deepEqual(service.connection, {
      url: url[source],
      managed: true,
      locked: false,
      allowHttp: source === 'Lidarr',
    });
    assert.ok((await call('libraries')).includes(source));
    await health(source);
    const feed = await call(
      'discover',
      { source, query: '', artist: '' },
      200,
      2,
    );
    assert.equal(feed.source, source);
    assert.ok(JSON.stringify(feed.shelves).includes(source + ' '), source);
    if (source === 'Lidarr') {
      assert.equal((await call('holds')).configured, true);
      await call('holds/scan', {});
      assert.ok(
        calls.some((c) => c.path === '/api/v1/queue' && c.key === key(source)),
      );
      assert.equal((await call('integrations')).writes, false);
    }
  };
  for (const source of sources) {
    const prior = settings();
    const staged = await stage(source);
    assert.ok(!(await call('libraries')).includes(source));
    assert.deepEqual(settings(), prior);
    const switchTo = source === 'Navidrome' || source === 'Jellyfin';
    await call(
      'setup/save',
      switchTo
        ? { ...staged, activate: source, share: staged.library }
        : staged,
    );
    await verify(source);
  }
  assert.ok(settings().length > 0);
  await restart();
  await verify('Lidarr');
  await verify('Navidrome');
  for (const source of ['Jellyfin', 'Plex'] as const) {
    const row = (await status()).services.find((s) => s.name === source)!;
    assert.ok(row.connection?.managed);
    assert.equal(row.active, false);
    const before = calls.length;
    await call(
      'integrations/test',
      { source, revision: String((await status()).revision) },
      400,
    );
    await call('discover', { source, query: '', artist: '' }, 400);
    assert.equal(calls.length, before);
  }
});

test('only Lidarr accepts its Docker alias and reloads the canonical destination after restart', async (t) => {
  const alias = 'http://lidarr';
  const canonical = 'http://lidarr:8686/';
  const source = 'Lidarr';
  const { call, calls, stage, status, settings, restart, health } =
    await fixture(t, undefined, (base, credential, http) => {
      assert.equal(base, canonical);
      assert.equal(http, true);
      // Use the existing offline Lidarr fixture in place of Docker DNS.
      return connection(url.Lidarr, credential, http);
    });
  for (const name of ['Plex', 'Jellyfin', 'Navidrome'] as const)
    for (const address of [alias, canonical])
      await call(route, { ...input(name), url: address, allowHttp: '1' }, 400);
  await call(route, { ...input(source), url: alias }, 403, 2);
  await call(route, { ...input(source), url: alias, allowHttp: '0' }, 400);
  assert.equal(calls.length, 0);
  const staged = await stage(source, { url: alias });
  assert.deepEqual(settings(), []);
  await call('setup/save', staged);
  await restart();
  const saved = (await status()).services.find((s) => s.name === source)!;
  assert.deepEqual(saved.connection, {
    url: canonical,
    managed: true,
    locked: false,
    allowHttp: true,
  });
  assert.equal(saved.verified?.version, version);
  assert.equal((await call('holds')).lidarr, undefined);
  await call('setup/check', { source });
  await health(source);
  await stage(source, { url: canonical });
});

function fixtureRequest(
  target: URL,
  headers: Headers,
  respond: (target: URL, init: RequestInit) => Promise<Response>,
  done: (response: unknown) => void,
) {
  const request = new EventEmitter();
  return Object.assign(request, {
    async end(body?: string) {
      try {
        const answer = await respond(target, {
          headers,
          body: new URLSearchParams(body),
        });
        const stream = Readable.from([await answer.bytes()]);
        done(
          Object.assign(stream, {
            statusCode: answer.status,
            headers: Object.fromEntries(answer.headers),
          }),
        );
      } catch (error) {
        request.emit('error', error);
      }
    },
  });
}

for (const [source, defaultPort] of [
  ['Plex', 32400],
  ['Jellyfin', 8096],
  ['Navidrome', 4533],
] as const) {
  test(`${source} alone accepts its Docker name and retains the selected music library and port after restart`, async (t) => {
    const { call, stage, status, restart, calls, respond } = await fixture(t);
    const host = source.toLowerCase();
    const alias = 'http://' + host;
    const peer = '172.21.0.7';
    t.mock.method(os, 'networkInterfaces', () => ({
      eth0: [
        {
          family: 'IPv4',
          address: '172.21.0.2',
          cidr: '172.21.0.2/16',
          internal: false,
        },
      ],
    }));
    t.mock.method(dns, 'getServers', () => ['127.0.0.11']);
    const resolve = t.mock.method(
      dns.Resolver.prototype,
      'resolve4',
      async (name: string) => {
        assert.equal(name, host);
        return [peer];
      },
    );
    let port: number;
    t.mock.method(
      http,
      'request',
      (options: http.RequestOptions, done: (response: unknown) => void) => {
        const headers = new Headers(options.headers as Record<string, string>);
        assert.equal(options.hostname, peer);
        assert.equal(Number(options.port), port);
        assert.equal(options.method, source === 'Navidrome' ? 'POST' : 'GET');
        if (source === 'Navidrome')
          assert.match(
            headers.get('content-type') ?? '',
            /^application\/x-www-form-urlencoded/,
          );
        assert.equal(
          headers.get('host'),
          port === 80 ? host : host + ':' + port,
        );
        const target = new URL(options.path!, alias + ':' + port);
        return fixtureRequest(target, headers, respond, done);
      },
    );
    for (const other of sources)
      if (other !== source)
        await call(route, { ...input(other), url: alias, allowHttp: '1' }, 400);
    await call(route, { ...input(source), url: alias }, 400);
    await call(
      route,
      { ...input(source), url: 'http://' + source + '.', allowHttp: '1' },
      400,
    );
    assert.equal(resolve.mock.callCount(), 0);
    for (port of [defaultPort, 80]) {
      const address = port === 80 ? alias + ':80' : 'http://' + source;
      const saved = await stage(source, { url: address, allowHttp: '1' });
      await call('setup/save', saved);
      await restart();
      const service = (await status()).services.find((s) => s.name === source)!;
      assert.equal(service.connection?.url, alias + ':' + port + '/');
      assert.equal(service.verified?.selection.library, music[source]);
      await call('setup/check', { source });
      const feed = await call(
        'discover',
        { source, query: '', artist: '' },
        200,
        2,
      );
      assert.equal(feed.shelves[0].items[0].title, source + ' Album');
    }
    assert.ok(calls.length > 0 && calls.every((c) => c.key === key(source)));
    assert.equal(resolve.mock.callCount(), calls.length);
  });
}

for (const source of sources) {
  test(`${source} sends credentials only to the approved DNS scope through save and restart`, async (t) => {
    const { call, calls, stage, settings, status, restart, respond, health } =
      await fixture(t);
    const host = source.toLowerCase() + '-music.example.org';
    const canonical = 'https://' + host + '/';
    const edit = {
      url: 'https://' + host.toUpperCase() + ':443',
      allowHttp: '0',
    };
    const publicPeer = '1.1.1.1',
      privatePeer = '10.5.1.4';
    let peer = publicPeer;
    t.mock.method(os, 'networkInterfaces', () => ({}));
    t.mock.method(dns, 'getServers', () => ['192.168.40.1']);
    const resolve = t.mock.method(
      dns.Resolver.prototype,
      'resolve4',
      async (name: string) => {
        assert.equal(name, host);
        return [peer];
      },
    );
    const transport = t.mock.method(
      https,
      'request',
      (options: https.RequestOptions, done: (response: unknown) => void) => {
        const headers = new Headers(options.headers as Record<string, string>);
        assert.equal(options.hostname, peer);
        assert.equal(options.servername, host);
        assert.equal(headers.get('host'), host);
        assert.equal(Number(options.port), 443);
        assert.equal(options.rejectUnauthorized, true);
        return fixtureRequest(
          new URL(options.path!, canonical),
          headers,
          respond,
          done,
        );
      },
    );
    t.mock.method(http, 'request', () =>
      assert.fail('Unexpected unencrypted request'),
    );
    const form = { ...input(source), ...edit };
    await call(route, { ...form, publicHost: 'example.org' }, 400);
    assert.equal(resolve.mock.callCount(), 0);
    const denied = await call(route, form, 409);
    assert.match(denied.error, /approve the exact domain/);
    assert.equal(transport.mock.callCount(), 0);
    assert.deepEqual(settings(), []);
    const approved = await stage(source, { ...edit, publicHost: host });
    assert.deepEqual(settings(), []);
    // Saving rechecks the original policy, including after a DNS change.
    const before = transport.mock.callCount();
    peer = privatePeer;
    await call('setup/save', approved, 409);
    assert.equal(transport.mock.callCount(), before);
    assert.deepEqual(settings(), []);
    peer = publicPeer;
    await call(
      'setup/save',
      await stage(source, { ...edit, publicHost: host }),
    );
    await restart();
    const saved = (await status()).services.find((s) => s.name === source)!;
    assert.deepEqual(saved.connection, {
      url: canonical,
      publicHost: host,
      allowHttp: false,
      managed: true,
      locked: false,
    });
    assert.ok(saved.verified);
    await health(source, key(source), canonical);
    assert.ok(calls.length > 0 && calls.every((c) => c.key === key(source)));
    assert.equal(transport.mock.callCount(), calls.length);
    // Replacing a public connection at the same URL requires a fresh key.
    // An omitted publicHost always means private DNS.
    peer = privatePeer;
    const replacement = key('replacement');
    const offset = calls.length;
    await call(
      'setup/save',
      await stage(source, { ...edit, key: replacement }),
    );
    await restart();
    const local = (await status()).services.find((s) => s.name === source)!;
    assert.equal(local.connection?.publicHost, undefined);
    await health(source, replacement, canonical);
    assert.ok(calls.slice(offset).every((c) => c.key === replacement));
    assert.equal(settings().length, 1);
  });
}

test('missing Docker DNS explains how to connect Plex without saving its token', async (t) => {
  const { call, calls, settings } = await fixture(t);
  t.mock.method(dns, 'getServers', () => []);
  const result = await call(
    route,
    {
      ...input('Plex'),
      url: 'http://plex',
      allowHttp: '1',
    },
    409,
  );
  assert.match(result.error, /Docker must resolve plex /);
  assert.deepEqual(calls, []);
  assert.deepEqual(settings(), []);
});

test('setup explains Docker DNS and timeout failures without leaking the upstream error or saving a key', async (t) => {
  const { call, remote, settings } = await fixture(t);
  for (const error of [
    new ServiceDnsError(marker),
    new DOMException(marker, 'TimeoutError'),
    new TypeError(marker, { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } }),
  ]) {
    remote.before = async () => {
      throw error;
    };
    const dns = error instanceof ServiceDnsError;
    const result = await call(route, input('Lidarr'), dns ? 409 : 504);
    assert.match(
      result.error,
      dns ? /Docker must resolve/ : /Lidarr timed out/,
    );
    assert.deepEqual(settings(), []);
  }
});

test('direct connection checks require a fresh administrator session and CSRF', async (t) => {
  const { db, call, calls, settings } = await fixture(t);
  const form = input('Lidarr');
  for (const id of [0, 2, 3]) await call(route, form, id ? 403 : 401, id);
  await call(route, form, 403, 1, false);
  db.prepare('UPDATE sessions SET created=?').run(Date.now() - 301000);
  await call(route, form, 403);
  assert.equal(calls.length, 0);
  assert.deepEqual(settings(), []);
});

test('unsafe destinations, implicit HTTP and incomplete settings are rejected before fetching', async (t) => {
  const { call, calls, settings } = await fixture(t);
  const form = input('Lidarr');
  for (const bad of [
    { url: 'http://127.0.0.1:8686/' },
    { url: 'https://203.0.113.10/' },
    { url: 'https://music..example/' },
    { url: 'https://192.168.40.10/?key=bad' },
    { allowHttp: '0' },
    { key: '' },
    { extra: 'field' },
  ])
    await call(route, { ...form, ...bad }, 400);
  assert.equal(calls.length, 0);
  assert.deepEqual(settings(), []);
});

test('rejected or stale edits leave the working client and its saved credential intact', async (t) => {
  const { db, stage, call, status, health, remote, restart, settings } =
    await fixture(t);
  await call('setup/save', await stage('Lidarr'));
  const before = await status();
  await call(
    route,
    { ...input('Lidarr', before.revision), key: key('invalid') },
    502,
  );
  await call(route, { ...input('Lidarr', before.revision), key: '' }, 400);
  await call('setup/save', await stage('Lidarr'), 409, 4);
  const edit = await stage('Lidarr', { key: key('replacement') });
  remote.root = 5;
  await call('setup/save', edit, 409);
  remote.root = 1;
  // Fail after writing the staged file but before committing its new handle.
  const saved = settings();
  const replacement = await stage('Lidarr', { key: key('replacement') });
  db.exec(`CREATE TRIGGER stop_save BEFORE INSERT ON events WHEN NEW.action='configure-Lidarr'
    BEGIN SELECT RAISE(ABORT,'audit unavailable'); END`);
  await call('setup/save', replacement, 503);
  db.exec('DROP TRIGGER stop_save');
  assert.deepEqual(settings(), saved);
  assert.deepEqual(await status(), before);
  await health('Lidarr');
  const stale = await stage('Lidarr', { key: key('replacement') });
  await call('setup/save', await stage('Plex'));
  await call('setup/save', stale, 409);
  await health('Lidarr');
  await restart();
  await health('Lidarr');
});

test(
  'a concurrent save cannot activate a superseded connection',
  { timeout: 5000 },
  async (t) => {
    const { call, stage, remote } = await fixture(t);
    const first = await stage('Plex');
    const second = await stage('Jellyfin');
    const gate = new EventEmitter(),
      started = once(gate, 'started');
    remote.before = async (path) => {
      if (path !== '/identity') return;
      gate.emit('started');
      await once(gate, 'resume');
    };
    const delayed = call('setup/save', first, 409);
    await started;
    try {
      await call('setup/save', second);
    } finally {
      gate.emit('resume');
    }
    await delayed;
    assert.deepEqual(await call('libraries'), ['Jellyfin']);
  },
);

test('Lidarr destination changes and disconnects cannot strand pending, queued or active work', async (t) => {
  const { call, stage, db, health, restart } = await fixture(t);
  const saved = await call('setup/save', await stage('Lidarr'));
  const remove = { source: 'Lidarr', revision: String(saved.revision) };
  db.exec(`
    INSERT INTO album_snapshots VALUES(1,'31018e7c-93de-440b-8235-47287816c4bf','1ee54860-a957-4a2a-9a5f-f30d407ecb9c',1,'Band','Album',7);
    INSERT INTO requests(snapshotId,releaseGroup,owner,created)
      SELECT id,releaseGroup,2,8 FROM album_snapshots;
    INSERT INTO request_context(requestId,scope,revision,type)
      SELECT 1,scope,checked,'Album' FROM connections WHERE source='Lidarr';`);
  const replacement = {
    url: 'http://192.168.40.25:8686/',
    key: key('replacement'),
  };
  await call('setup/save', await stage('Lidarr', replacement), 409);
  await call(disconnect, remove, 409);
  await call('requests/decide', { id: '1', decision: 'approved', reason: '' });
  await call('setup/save', await stage('Lidarr', replacement), 409);
  await call(disconnect, remove, 409);
  db.exec(
    "UPDATE jobs SET state='complete' WHERE requestId=1; UPDATE requests SET processing='waiting' WHERE id=1",
  );
  await call(disconnect, remove, 409);
  await restart();
  await health('Lidarr');
});

test('pinned music sections and Lidarr writers remain operator-controlled', async (t) => {
  const { call, stage, status, calls, health, restart } = await fixture(
    t,
    'locked',
  );
  const initial = await status();
  for (const source of ['Lidarr', 'Plex'] as const) {
    assert.equal(
      initial.services.find((s) => s.name === source)!.connection?.locked,
      true,
    );
    await call(route, input(source), 409);
    await call(disconnect, { source, revision: String(initial.revision) }, 409);
  }
  assert.equal(calls.length, 0);
  assert.equal(
    initial.services.find((s) => s.name === 'Jellyfin')!.connection?.managed,
    false,
  );
  await call('setup/save', {
    ...(await stage('Jellyfin', { key: key('replacement') })),
    activate: 'Jellyfin',
    share: music.Jellyfin,
  });
  await health('Jellyfin', key('replacement'));
  await restart();
  await health('Jellyfin', key('replacement'));
});

test('disconnect requires a current revision, recent administrator and CSRF, and removes the key only after commit', async (t) => {
  const { db, call, stage, status, settings, health } = await fixture(t);
  const source = 'Navidrome';
  const saved = await call('setup/save', await stage(source));
  const request = { source, revision: String(saved.revision) };
  const original = settings();
  assert.equal(original.length, 1);
  for (const id of [0, 2, 3])
    await call(disconnect, request, id ? 403 : 401, id);
  await call(disconnect, request, 403, 1, false);
  db.prepare('UPDATE sessions SET created=? WHERE userId=4').run(
    Date.now() - 301000,
  );
  await call(disconnect, request, 403, 4);
  await call(disconnect, { ...request, revision: '1' }, 409);
  await call(disconnect, { ...request, key: key(source) }, 400);
  db.exec(`CREATE TRIGGER fail_disconnect BEFORE INSERT ON events
    BEGIN SELECT RAISE(ABORT,'audit unavailable'); END`);
  await call(disconnect, request, 503);
  db.exec('DROP TRIGGER fail_disconnect');
  assert.deepEqual(settings(), original);
  assert.deepEqual(await status(), saved);
  await health(source);
  const next: SetupStatus = await call(disconnect, request);
  assert.equal(next.revision, saved.revision + 1);
  const service = next.services.find((row) => row.name === source)!;
  assert.equal(service.active, false);
  assert.equal(service.configured, false);
  assert.equal(service.verified, undefined);
  assert.deepEqual(settings(), []);
});

test('disconnect clears cached shelves, artwork and pending checks, then accepts only a fresh connection', async (t) => {
  const { call, stage, status, restart, health, settings, calls } =
    await fixture(t);
  const source = 'Jellyfin';
  await call('setup/save', await stage('Lidarr'));
  const retained = settings();
  const saved = await call('setup/save', await stage(source));
  const query = { source, query: '', artist: '' };
  const album = (await call('discover', query)).shelves[0].items[0];
  assert.equal(album.title, 'Jellyfin Album');
  const old = await stage(source);
  await call(disconnect, { source, revision: String(saved.revision) });
  const offset = calls.length;
  assert.deepEqual(settings(), retained);
  assert.deepEqual(await call('libraries'), ['Lidarr']);
  const healthAfter: HealthStatus = await call('integrations');
  assert.deepEqual(
    healthAfter.services.map((row) => row.name),
    ['Lidarr'],
  );
  await call('discover', query, 400);
  await call(album.art.slice('/api/v1/'.length), undefined, 404);
  await call('setup/save', old, 409);
  assert.equal(calls.length, offset);
  await restart();
  assert.equal(
    (await status()).services.find((row) => row.name === source)!.configured,
    false,
  );
  await call('setup/save', await stage(source, { key: key('new') }));
  await health(source, key('new'));
  assert.equal((await call('discover', query)).source, source);
  assert.equal(calls.at(-1)?.key, key('new'));
  await health('Lidarr');
});

test('disconnect suppresses the original environment connection across restarts and leaves external files intact', async (t) => {
  const { call, stage, status, externalKey, health, restart, settings } =
    await fixture(t, 'unlocked');
  const source = 'Lidarr';
  const query = { source, query: '', artist: '' };
  assert.equal((await call('discover', query)).source, source);
  const remove = async () => {
    await call(disconnect, {
      source,
      revision: String((await status()).revision),
    });
    assert.deepEqual(settings(), []);
    assert.deepEqual(await call('libraries'), []);
    assert.equal((await call('holds')).configured, false);
    assert.deepEqual((await call('discover', query)).shelves, []);
    await restart();
    assert.equal(externalKey(source), key(source));
    assert.equal(
      (await status()).services.find((row) => row.name === source)!.configured,
      false,
    );
    assert.deepEqual(await call('libraries'), []);
    await call('setup/check', { source }, 409);
  };
  await remove();
  const media = 'Jellyfin';
  await call('setup/save', await stage(media, { key: key('replacement') }));
  await call(disconnect, {
    source: media,
    revision: String((await status()).revision),
  });
  await restart();
  assert.equal(externalKey(media), key(media));
  assert.equal(
    (await status()).services.find((row) => row.name === media)!.configured,
    false,
  );
  await call('setup/save', await stage(source, { key: key('new') }));
  await health(source, key('new'));
  await restart();
  await health(source, key('new'));
  await remove();
});

test('administrator preferences retain branding and cannot reactivate another server on disconnect', async (t) => {
  const { call, status, stage, restart } = await fixture(t);
  await call('setup/save', await stage('Plex'));
  await call('setup/save', {
    ...(await stage('Navidrome')),
    activate: 'Navidrome',
    share: music.Navidrome,
  });
  const value = await call('preferences');
  const next = {
    ...value.preferences,
    title: 'New Music',
    defaultSource: 'Navidrome',
  };
  const fields = Object.fromEntries(
    Object.entries(next).map(([name, v]) => [
      name,
      typeof v === 'boolean' ? String(Number(v)) : String(v),
    ]),
  );
  await call('preferences', fields);
  await restart();
  assert.equal((await call('session')).title, 'New Music');
  assert.deepEqual(await call('libraries'), ['Navidrome']);
  assert.equal(
    (await call('discover', { query: '', source: '', artist: '' })).source,
    'Navidrome',
  );
  await call('setup/disconnect', {
    source: 'Navidrome',
    revision: String((await status()).revision),
  });
  const fallback = (await call('preferences')).preferences;
  assert.equal(fallback.defaultSource, '');
  assert.equal(fallback.revision, next.revision + 2);
  assert.deepEqual(await call('libraries'), []);
  await restart();
  assert.deepEqual(await call('libraries'), []);
  assert.ok(
    (await status()).services.find((s) => s.name === 'Plex')?.connection
      ?.managed,
  );
});
