import { removeParity } from '../tools/schema-fixture.mts';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Source } from '../shared/contracts.mts';
import { runtimeIntegrations } from './credentials.mts';
import { connection } from './server.mts';
import { mediaScope } from './media.mts';
import { digest, migrate, transaction } from './database.mts';
import {
  loadManaged,
  removeManaged,
  saveManaged,
  validateConnection,
} from './connection-store.mts';

const key = 'synthetic-key-only';
const config = {
  url: 'https://192.168.4.10:8686/music/',
  allowHttp: false,
  key,
};
const next = {
  url: 'http://10.2.3.4:8686/',
  allowHttp: true,
  key: 'new-synthetic-key',
};
const storageError = /private credential storage/;

function fixture(t: TestContext) {
  const base = mkdtempSync(join(tmpdir(), 'managed-store-'));
  const dir = join(base, 'data');
  const folder = join(dir, 'managed-credentials');
  const operator = join(base, 'operator-key');
  mkdirSync(dir, { mode: 0o700 });
  writeFileSync(operator, 'operator-only', { mode: 0o600 });
  const dbPath = join(dir, 'db.sqlite');
  const db = new DatabaseSync(dbPath);
  migrate(db, true);
  const files = () => readdirSync(folder).map((f) => join(folder, f));
  const save = (
    data: Parameters<typeof saveManaged>[3] = config,
    source: Source = 'Lidarr',
  ) => transaction(db, () => saveManaged(db, dir, source, data));
  const load = (source: Source = 'Lidarr') => loadManaged(db, dir, source);
  t.after(() => {
    if (db.isOpen) db.close();
    try {
      assert.equal(readFileSync(operator, 'utf8'), 'operator-only');
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
  return { db, dir, base, dbPath, folder, operator, files, save, load };
}

test('canonicalizes only private literal IPv4 with a safe prefix and explicit plain HTTP opt-in', () => {
  for (const address of [
    '10.0.0.1',
    '172.16.0.10',
    '172.31.255.254',
    '192.168.255.1',
  ]) {
    const host = 'https://' + address;
    assert.equal(validateConnection(host, key, false), host + '/');
    assert.equal(
      validateConnection(host + ':443/media/music_01-A', key, false),
      host + '/media/music_01-A/',
    );
    assert.equal(
      validateConnection(host + ':65535/base/', key, false),
      host + ':65535/base/',
    );
    assert.equal(
      validateConnection('http://' + address + ':80', key, true),
      'http://' + address + '/',
    );
    assert.throws(() => validateConnection('http://' + address, key, false));
  }
  for (const address of [
    'example.net',
    'localhost',
    '127.0.0.1',
    '127.1',
    '0.0.0.0',
    '169.254.169.254',
    '100.64.1.2',
    '172.15.1.1',
    '172.32.0.1',
    '192.169.1.1',
    '8.8.8.8',
    '[::1]',
    '[::ffff:10.0.0.1]',
    '010.0.0.1',
    '10.00.0.1',
    '10.1',
    '10.0.0.256',
    '0xa000001',
    '167772161',
    '10.0.0.1.',
    '10.0.0.1.example.net',
    'user:password@10.0.0.1',
    '@10.0.0.1',
    '10.0.0.1@10.0.0.2',
    '%31%30.0.0.1',
  ])
    assert.throws(() => validateConnection('https://' + address, key, true));
});

test('only Lidarr accepts the exact Docker alias, with HTTP consent and explicit stored port', (t) => {
  const { save, load } = fixture(t);
  for (const [input, expected] of [
    ['http://lidarr', 'http://lidarr:8686/'],
    ['https://Lidarr', 'https://lidarr:8686/'],
    ['https://lidarr/music', 'https://lidarr:8686/music/'],
    ['http://lidarr:80/', 'http://lidarr:80/'],
    ['https://lidarr:443/music', 'https://lidarr:443/music/'],
    ['https://lidarr:65535/base-1/a_b/', 'https://lidarr:65535/base-1/a_b/'],
  ]) {
    const http = input.startsWith('http:');
    assert.equal(validateConnection(input, key, http, 'Lidarr'), expected);
    save({ url: input, key, allowHttp: http }).committed();
    assert.deepEqual(load(), { url: expected, key, allowHttp: http });
    assert.throws(() => validateConnection(input, key, http));
    if (http)
      assert.throws(() => validateConnection(input, key, false, 'Lidarr'));
    for (const source of ['Plex', 'Jellyfin', 'Navidrome'] as const) {
      assert.throws(() => validateConnection(input, key, http, source));
      assert.throws(
        () => save({ url: input, key, allowHttp: http }, source),
        storageError,
      );
    }
  }
  for (const host of [
    'localhost',
    'plex',
    'lidarr.',
    'lidarr..local',
    'lidarr-',
    'lidarr.' + key.toUpperCase() + '.net',
    '%6cidarr',
    'lidarr@10.0.0.2',
    'user@lidarr',
    'lidarr:',
    'lidarr:0',
    'lidarr:08686',
    'lidarr:65536',
    'lidarr/?',
    'lidarr/#',
    'lidarr//music',
    'lidarr/a/..',
    'lidarr/%2f',
    'lidarr/a\\b',
    'lidarr\t',
    'lidarr\n',
    'lidarr/private-' + key,
  ])
    assert.throws(() =>
      validateConnection('https://' + host, key, true, 'Lidarr'),
    );
  assert.throws(() =>
    validateConnection('https://lidarr', '8686', false, 'Lidarr'),
  );
});

test('operator media aliases use the same scoped addresses and HTTP approval as managed settings', (t) => {
  const { db, dir, operator } = fixture(t);
  for (const [name, host, plain, tls] of [
    ['Plex', 'plex', 32400, 32400],
    ['Jellyfin', 'jellyfin', 8096, 8920],
    ['Navidrome', 'navidrome', 4533, 4533],
  ] as const) {
    const prefix = name.toUpperCase();
    const runtime = (address: string, allow = false) =>
      runtimeIntegrations(
        db,
        {
          [prefix + '_URL']: address,
          [prefix + '_KEY_FILE']: operator,
          [prefix + '_ALLOW_PRIVATE_HTTP']: allow ? '1' : '0',
        },
        () => assert.fail('Unexpected Lidarr connection'),
        dir,
      );
    assert.throws(() => runtime('http://' + host));
    for (const other of [
      'lidarr',
      'plex',
      'jellyfin',
      'navidrome',
      host + '.localhost',
      host + '.',
      host + ':0',
      host + ':65536',
      'user@' + host,
      host + '/..',
    ]) {
      if (other === host) continue;
      assert.throws(() => runtime('https://' + other));
      assert.throws(() =>
        validateConnection('https://' + other, key, false, name),
      );
    }
    for (const [scheme, port, web] of [
      ['http', plain, 80],
      ['https', tls, 443],
    ] as const) {
      const short = scheme + '://' + host;
      const http = scheme === 'http';
      const expected = short + ':' + port + '/music/';
      const provisioned = runtime(short + '/music', http);
      const { scope } = provisioned.candidates[0];
      assert.equal(provisioned.settings!.describe(name).url, expected);
      assert.equal(
        validateConnection(short + '/music', key, http, name),
        expected,
      );
      assert.equal(scope, mediaScope(name, expected));
      assert.equal(
        scope,
        provisioned.settings!.stage(name, expected, key, http).scope,
      );
      const explicit = short + ':' + web + '/music/';
      const alternate = runtime(explicit, http);
      assert.equal(alternate.settings!.describe(name).url, explicit);
      assert.equal(alternate.candidates[0].scope, mediaScope(name, explicit));
      assert.notEqual(alternate.candidates[0].scope, scope);
    }
  }
});

test('custom names and FQDNs use canonical ports and exact public HTTPS approval', () => {
  for (const [source, port] of [
    ['Lidarr', 8686],
    ['Plex', 32400],
    ['Jellyfin', 8920],
    ['Navidrome', 4533],
  ] as const) {
    const approve = (url: string, host = '', http = false) =>
      validateConnection(url, key, http, source, host);
    const host = 'music-1.example.org';
    const url = 'https://' + host;
    assert.equal(approve('https://Media-1'), 'https://media-1:' + port + '/');
    assert.equal(approve('https://Media-1:443'), 'https://media-1:443/');
    assert.equal(
      approve('http://Media-1.local:80/root', '', true),
      'http://media-1.local/root/',
    );
    assert.equal(approve('https://Music-1.EXAMPLE.org:443', host), url + '/');
    assert.equal(approve(url + ':9443/Path', host), url + ':9443/Path/');
    assert.equal(approve(url + '/Path'), url + '/Path/');
    for (const invalid of [
      'example.org',
      'other.' + host,
      '*.example.org',
      host + '.',
      host.toUpperCase(),
      host + ':443',
      host + '/path',
      url,
      ' ' + host,
    ])
      assert.throws(() => approve(url, invalid));
    for (const ineligible of [
      'music-1',
      'music.home.arpa',
      'music.lan',
      'music.internal',
      '10.2.3.4',
      '8.8.8.8',
    ])
      assert.throws(() => approve('https://' + ineligible, ineligible));
    assert.throws(() => approve('http://' + host, host, true));
    assert.throws(() => approve(url, host, true));
    assert.throws(() => approve(url + '.evil', host));
    assert.throws(() => approve('https://' + host + '@evil.org', host));
  }
});

test('public HTTPS operator variables scope each service independently from private DNS', (t) => {
  const { db, dir, operator } = fixture(t);
  for (const source of ['Lidarr', 'Plex', 'Jellyfin', 'Navidrome'] as const) {
    const prefix = source.toUpperCase();
    const host = source.toLowerCase() + '.example.org';
    const url = 'https://' + host + '/music/';
    const runtime = (approval?: string) =>
      runtimeIntegrations(
        db,
        {
          [prefix + '_URL']: url,
          [prefix + '_KEY_FILE']: operator,
          [prefix + '_PUBLIC_HTTPS_HOST']: approval,
        },
        connection,
        dir,
      );
    assert.throws(() => runtime('another.example.org'));
    const external = runtime(host);
    const internal = runtime();
    assert.equal(external.settings!.describe(source).publicHost, host);
    assert.equal(internal.settings!.describe(source).publicHost, undefined);
    const approved = external.settings!.stage(source, url, key, false, host);
    const local = external.settings!.stage(source, url, key, false);
    assert.notEqual(approved.scope, local.scope);
    if (source === 'Lidarr') {
      assert.equal(external.integration?.publicHost, host);
      assert.equal(external.integration?.write, undefined);
      assert.equal(external.settings!.publish(url, host), true);
      assert.equal(external.settings!.publish(url), false);
      assert.equal(internal.settings!.publish(url, host), false);
      assert.equal(local.scope, digest(url));
    } else {
      assert.equal(external.candidates[0].scope, approved.scope);
      assert.equal(internal.candidates[0].scope, local.scope);
    }
  }
});

test('Lidarr writing requires the same public or private policy as the saved credential', (t) => {
  const { db, dir, save } = fixture(t);
  const host = 'music.example.org';
  const url = 'https://' + host + '/lidarr/';
  const runtime = (publicHost = '', approved = url) =>
    runtimeIntegrations(
      db,
      {
        LIDARR_SUBMISSION_URL: approved,
        LIDARR_PUBLIC_HTTPS_HOST: publicHost,
      },
      connection,
      dir,
    );
  save({ ...config, url, publicHost: host }).committed();
  assert.throws(() => runtime(), /DNS approval/);
  assert.throws(() => runtime('other.example.org'), /DNS approval/);
  assert.throws(() => runtime(host, 'https://' + host + '/elsewhere'));
  assert.equal(typeof runtime(host).integration?.write, 'function');
  save({ ...config, url, key: next.key }).committed();
  assert.throws(() => runtime(host), /DNS approval/);
  assert.equal(typeof runtime().integration?.write, 'function');
});

test('a staged Docker connection binds its key and scope to the exact saved port across restarts', (t) => {
  const { db, dir, dbPath, operator } = fixture(t);
  const env = {
    LIDARR_URL: 'http://lidarr/music',
    ALLOW_PRIVATE_HTTP: '1',
    LIDARR_KEY_FILE: operator,
  };
  const calls: [string, string, boolean][] = [];
  const connect = (base: string, credential: string, http: boolean) => {
    calls.push([base, credential, http]);
    return async () => undefined;
  };
  const runtime = runtimeIntegrations(db, env, connect, dir);
  const settings = runtime.settings!;
  const initial = 'http://lidarr:8686/music/';
  const target = 'http://lidarr:80/music/';
  assert.equal(runtime.integration?.base, initial);
  assert.equal(settings.publish(initial), true);
  assert.equal(settings.publish(target), false);
  for (const source of ['Plex', 'Jellyfin', 'Navidrome'] as const)
    assert.throws(() => settings.stage(source, target, key, true));
  assert.throws(() => settings.stage('Lidarr', target, key, false));
  const staged = settings.stage('Lidarr', target.slice(0, -1), key, true);
  assert.equal(staged.scope, digest(target));
  transaction(db, staged.persist).committed();
  staged.activate();
  assert.equal(settings.describe('Lidarr').url, target);
  db.close();
  const reopened = new DatabaseSync(dbPath);
  try {
    const restart = runtimeIntegrations(reopened, env, connect, dir);
    assert.equal(restart.integration?.base, target);
    assert.equal(restart.integration?.write, undefined);
    assert.equal(restart.settings?.publish(target), false);
    reopened
      .prepare('UPDATE managed_connections SET url=? WHERE source=?')
      .run(initial, 'Lidarr');
    assert.throws(
      () => runtimeIntegrations(reopened, env, connect, dir),
      storageError,
    );
    assert.deepEqual(calls, [
      [initial, 'operator-only', true],
      [target, key, true],
      [target, key, true],
    ]);
  } finally {
    reopened.close();
  }
});

test('rejects ambiguous URLs and invalid or embedded secrets with a fixed diagnostic', () => {
  const host = 'https://10.0.0.1';
  const invalid = (url: string, value = key) =>
    assert.throws(() => validateConnection(url, value, true), {
      message:
        'Enter a private IPv4 server URL and a separate API key. HTTP requires explicit approval.',
    });
  for (const suffix of [
    ':',
    ':0',
    ':001',
    ':-1',
    ':65536',
    '/a//b',
    '//',
    '/a/..',
    '/./b',
    '/%2e%2e',
    '/%2f',
    '/a\\b',
    '?key=' + key,
    '?',
    '#',
    '#section',
    '\t',
    '\n',
    '/internal path',
    '/private-' + key + '/',
    '/' + key,
    '/' + 'x'.repeat(2048),
  ])
    invalid(host + suffix);
  for (const url of [
    ' ' + host,
    host + ' ',
    'ftp://10.0.0.1',
    'HTTPS://10.0.0.1',
    'https:10.0.0.1',
    'https:///10.0.0.1',
  ])
    invalid(url);
  for (const value of [
    '',
    ' ',
    'a b',
    'a\n',
    '\0',
    'é',
    '\x7f',
    'a'.repeat(4097),
  ])
    invalid(host, value);
  assert.equal(validateConnection(host, '!', false), host + '/');
  assert.equal(validateConnection(host, 'x'.repeat(4096), false), host + '/');
  assert.throws(() =>
    validateConnection('http://10.0.0.1', key, 'false' as unknown as boolean),
  );
});

test('the v8 migration keeps the original private credential path and defaults to no public consent', (t) => {
  const { db, folder, files, load } = fixture(t);
  db.exec(
    removeParity +
      `
    ALTER TABLE managed_connections DROP COLUMN publicHost;
    ALTER TABLE metadata_settings DROP COLUMN search;
    PRAGMA user_version=8;
  `,
  );
  // Construct the v8 file independently of the current persistence code.
  const credential = 'a'.repeat(64);
  const url = 'http://lidarr:8686/';
  const hash = digest(JSON.stringify(['Lidarr', url, 1, credential]));
  const original = join(folder, 'Lidarr-' + hash + '.key');
  mkdirSync(folder, { mode: 0o700 });
  writeFileSync(original, key, { mode: 0o600 });
  db.prepare('INSERT INTO managed_connections VALUES(?,?,?,?)').run(
    'Lidarr',
    url,
    1,
    credential,
  );
  migrate(db);
  assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 10);
  assert.equal(
    db.prepare('SELECT publicHost FROM managed_connections').get()?.publicHost,
    '',
  );
  assert.equal(
    db.prepare('SELECT search FROM metadata_settings').get()?.search,
    0,
  );
  assert.deepEqual(load(), { url, key, allowHttp: true });
  assert.deepEqual(files(), [original]);
});

test('changing public consent in SQLite cannot repurpose a saved key for a different network', (t) => {
  const { db, dir, save, load, files } = fixture(t);
  const host = 'music.example.org';
  const url = 'https://' + host + '/';
  for (const publicHost of ['', host]) {
    const saved = { ...config, url, ...(publicHost && { publicHost }) };
    save(saved).committed();
    assert.deepEqual(load(), saved);
    const previous = files();
    db.exec('BEGIN IMMEDIATE');
    db.prepare('UPDATE managed_connections SET publicHost=?').run(
      publicHost ? '' : host,
    );
    assert.throws(() => load(), storageError);
    assert.throws(() => saveManaged(db, dir, 'Lidarr', next), storageError);
    db.exec('ROLLBACK');
    assert.deepEqual(files(), previous);
    assert.deepEqual(load(), saved);
  }
});

test('managed handles are unique, private, persistent, and keep credentials out of SQLite', (t) => {
  const { load, db, dir, dbPath, folder, save, files } = fixture(t);
  assert.equal(load(), undefined);
  assert.equal(existsSync(folder), false);
  assert.throws(() => saveManaged(db, dir, 'Lidarr', config), storageError);
  assert.equal(existsSync(folder), false);
  for (const source of ['Lidarr', 'Plex', 'Jellyfin', 'Navidrome'] as const) {
    save({ ...config, url: config.url.slice(0, -1) }, source).committed();
    assert.deepEqual(load(source), config);
  }
  assert.equal(lstatSync(folder).mode & 0o777, 0o700);
  assert.equal(files().length, 4);
  for (const file of files()) {
    assert.equal(lstatSync(file).mode & 0o777, 0o600);
    assert.equal(readFileSync(file, 'utf8'), key);
    assert.ok(!file.includes(key));
  }
  const rows = db.prepare('SELECT * FROM managed_connections').all();
  assert.equal(new Set(rows.map((row) => row.credential)).size, 4);
  for (const row of rows)
    assert.match(String(row.credential), /^[0-9a-f]{64}$/);
  for (const file of [dbPath, dbPath + '-wal'])
    if (existsSync(file)) assert.equal(readFileSync(file).includes(key), false);
  db.close();
  const reopened = new DatabaseSync(dbPath);
  try {
    assert.deepEqual(loadManaged(reopened, dir, 'Plex'), config);
  } finally {
    reopened.close();
  }
});

test('rollback and deferred commit failures preserve the previous file, successful replacement removes only that file', (t) => {
  const { db, dir, save, load, files } = fixture(t);
  const original = save();
  original.committed();
  original.rollback();
  const [first] = files();
  db.exec('BEGIN IMMEDIATE');
  const aborted = saveManaged(db, dir, 'Lidarr', next);
  assert.equal(files().length, 2);
  assert.deepEqual(load(), next);
  db.exec('ROLLBACK');
  aborted.rollback();
  aborted.committed();
  assert.deepEqual(load(), config);
  assert.deepEqual(files(), [first]);
  db.exec(
    'CREATE TABLE deferred_failure(member INTEGER REFERENCES users(id) DEFERRABLE INITIALLY DEFERRED)',
  );
  let staged: ReturnType<typeof saveManaged> | undefined;
  assert.throws(
    () =>
      transaction(db, () => {
        staged = saveManaged(db, dir, 'Lidarr', next);
        db.exec('INSERT INTO deferred_failure VALUES(999)');
      }),
    /FOREIGN KEY/,
  );
  staged!.rollback();
  assert.deepEqual(files(), [first]);
  const committed = save(next);
  assert.ok(existsSync(first));
  committed.committed();
  committed.committed();
  committed.rollback();
  assert.equal(existsSync(first), false);
  assert.equal(files().length, 1);
  assert.deepEqual(load(), next);
});

test('removing a connection keeps its key until commit, without touching other services', (t) => {
  const { db, dir, folder, files, save, load } = fixture(t);
  const remove = () => removeManaged(db, dir, 'Lidarr');
  assert.throws(remove, storageError);
  transaction(db, remove)();
  assert.equal(existsSync(folder), false);
  save().committed();
  const [original] = files();
  save(next, 'Plex').committed();
  db.exec('BEGIN IMMEDIATE');
  const aborted = remove();
  assert.equal(load(), undefined);
  aborted();
  assert.ok(existsSync(original));
  db.exec('ROLLBACK');
  aborted();
  assert.deepEqual(load(), config);
  const committed = transaction(db, remove);
  assert.ok(existsSync(original));
  assert.equal(load(), undefined);
  save(next).committed();
  committed();
  committed();
  assert.equal(existsSync(original), false);
  assert.equal(files().length, 2);
  assert.deepEqual(load('Plex'), next);
  assert.deepEqual(load(), next);
});

test('removal cleanup skips substituted files and never follows an operator symlink', (t) => {
  const { db, dir, operator, save, files } = fixture(t);
  save().committed();
  const [original] = files();
  const committed = transaction(db, () => removeManaged(db, dir, 'Lidarr'));
  unlinkSync(original);
  symlinkSync(operator, original);
  assert.doesNotThrow(committed);
  assert.ok(lstatSync(original).isSymbolicLink());
});

test('SQL errors roll back only the newly staged file and redact paths, key values and database details', (t) => {
  const { db, save, load, files } = fixture(t);
  save().committed();
  const initial = files();
  db.exec(
    "CREATE TRIGGER refuse_save BEFORE UPDATE ON managed_connections BEGIN SELECT RAISE(ABORT,'private database details'); END",
  );
  assert.throws(() => save(next), {
    message:
      'The connection could not be saved. Check the private credential storage.',
  });
  assert.deepEqual(files(), initial);
  assert.deepEqual(load(), config);
});

test('a managed credential is bound to source, destination, policy and random handle', (t) => {
  const { db, save, load } = fixture(t);
  save().committed();
  for (const change of [
    "url='https://10.2.3.4/'",
    'allowHttp=1',
    'credential=lower(hex(randomblob(32)))',
    "source='Jellyfin'",
  ]) {
    db.exec('BEGIN IMMEDIATE; UPDATE managed_connections SET ' + change);
    assert.throws(
      () => load(change.startsWith('source') ? 'Jellyfin' : 'Lidarr'),
      storageError,
    );
    db.exec('ROLLBACK');
  }
  assert.throws(() => load('../operator' as Source), storageError);
  assert.deepEqual(load(), config);
});

test('unsafe directories are rejected without creating files in the target', (t) => {
  const { db, base, dir, folder, save } = fixture(t);
  const elsewhere = join(base, 'outside');
  mkdirSync(elsewhere, { mode: 0o700 });
  symlinkSync(elsewhere, folder);
  assert.throws(() => save(), storageError);
  assert.deepEqual(readdirSync(elsewhere), []);
  unlinkSync(folder);
  mkdirSync(folder, { mode: 0o700 });
  chmodSync(folder, 0o755);
  assert.throws(() => save(), storageError);
  chmodSync(folder, 0o700);
  chmodSync(dir, 0o777);
  assert.throws(() => save(), storageError);
  chmodSync(dir, 0o700);
  const alias = join(base, 'alias');
  symlinkSync(dir, alias);
  for (const path of ['.', alias])
    assert.throws(
      () => transaction(db, () => saveManaged(db, path, 'Lidarr', config)),
      storageError,
    );
  assert.deepEqual(readdirSync(folder), []);
});

test('invalid, missing, linked or non-private files cannot be loaded or replaced', (t) => {
  const { operator, save, load, files } = fixture(t);
  save().committed();
  const [file] = files();
  const blocked = () => {
    assert.throws(() => load(), {
      message:
        'The saved connection is unavailable. Check the private credential storage.',
    });
    assert.throws(() => save(next), storageError);
  };
  chmodSync(file, 0o644);
  blocked();
  chmodSync(file, 0o600);
  for (const payload of [
    '',
    'invalid\n',
    'x'.repeat(4097),
    Buffer.from([0xc1]),
  ]) {
    writeFileSync(file, payload);
    blocked();
  }
  unlinkSync(file);
  blocked();
  symlinkSync(operator, file);
  blocked();
  unlinkSync(file);
  linkSync(operator, file);
  blocked();
  unlinkSync(file);
  mkdirSync(file);
  blocked();
});

test('post-commit cleanup cannot follow a replaced credential directory or unlink a replacement file', (t) => {
  const { folder, operator, save, load, files } = fixture(t);
  save().committed();
  const [first] = files();
  const rotation = save(next);
  unlinkSync(first);
  symlinkSync(operator, first);
  assert.doesNotThrow(() => rotation.committed());
  assert.ok(lstatSync(first).isSymbolicLink());
  assert.deepEqual(load(), next);
  const another = save();
  const original = folder + '-backup';
  renameSync(folder, original);
  symlinkSync(original, folder);
  const count = readdirSync(original).length;
  assert.doesNotThrow(() => another.committed());
  assert.equal(readdirSync(original).length, count);
  assert.throws(() => load(), storageError);
});
