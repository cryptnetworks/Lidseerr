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
import { migrate, transaction } from './database.mts';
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
  const save = (data = config, source: Source = 'Lidarr') =>
    transaction(db, () => saveManaged(db, dir, source, data));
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
