import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { digest, migrate } from './database.mts';

test('initialize from standalone data, preserve source and never overwrite a shared database', (t) => {
  const temp = mkdtempSync(join(tmpdir(), 'lidseerr-db-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const source = join(temp, 'holds.sqlite');
  const old = new DatabaseSync(source);
  old.exec(`CREATE TABLE holds(scope TEXT, fingerprint TEXT, key TEXT UNIQUE, data TEXT, PRIMARY KEY(scope,fingerprint));
 CREATE TABLE events(key TEXT, time INTEGER, actor TEXT, action TEXT, outcome TEXT);
 INSERT INTO holds VALUES('scope','download','one','{}');
 INSERT INTO events VALUES('one',1,'local-admin','scan','complete');`);
  old.close();
  const run = (...args: string[]) =>
    spawnSync(process.execPath, ['server/database.mts', ...args], {
      env: { ...process.env, LIDSEERR_DATA: temp },
    });
  assert.equal(run(source).status, 0);
  const code = readFileSync(join(temp, 'setup-code'), 'utf8').trim();
  assert.equal(run(source).status, 1);
  const db = new DatabaseSync(join(temp, 'lidseerr.sqlite'));
  assert.equal(
    db.prepare('SELECT hash FROM invitations').get()?.hash,
    digest(code),
  );
  assert.equal(db.prepare('SELECT key FROM holds').get()?.key, 'one');
  assert.equal(
    db.prepare('SELECT actor FROM events').get()?.actor,
    'local-admin',
  );
  db.close();
  const unchanged = new DatabaseSync(source, { readOnly: true });
  assert.equal(unchanged.prepare('PRAGMA user_version').get()?.user_version, 0);
  unchanged.close();
  assert.equal(run('--renew').status, 0);
  assert.notEqual(readFileSync(join(temp, 'setup-code'), 'utf8').trim(), code);
});
test('transaction rollback leaves the database unchanged on schema conflict', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE sessions(id INTEGER)');
  assert.throws(() => migrate(db, 'setup'));
  assert.equal(
    db.prepare("SELECT 1 FROM sqlite_master WHERE name='users'").get(),
    undefined,
  );
  assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 0);
  db.close();
});
