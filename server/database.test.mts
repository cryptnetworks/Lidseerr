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

const removeAdmin = 'DROP TABLE member_policy; DROP TABLE service_health;';
const removeProgress =
  removeAdmin +
  `DROP TABLE notification_inbox; DROP TABLE discord_delivery;
DROP TABLE notification_events; DROP TABLE notification_settings; DROP TABLE request_progress;`;
const removeWorkflow =
  removeProgress +
  `DROP TABLE submission_steps; DROP TABLE request_history;
DROP TABLE request_context; DROP TABLE auto_approval;`;

test('version 1 upgrades preserve accounts and active sessions, and fail atomically on conflict', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db, 'bootstrap');
  db.exec(removeWorkflow);
  db.exec(`
   INSERT INTO users VALUES(1,'single','digest','listener',1);
   INSERT INTO sessions VALUES('digest',1,1,2);
   DELETE FROM invitations;
   DROP TABLE jobs;
   DROP TABLE followers;
   DROP TABLE requests;
   DROP TABLE album_snapshots;
   DROP TABLE settings;
   DROP TABLE connections;
   PRAGMA user_version=1;
   CREATE TABLE jobs(conflict INTEGER);
 `);
  assert.throws(() => migrate(db), /jobs already exists/);
  assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 1);
  assert.equal(
    db.prepare("SELECT name FROM sqlite_master WHERE name='requests'").get(),
    undefined,
  );
  db.exec('DROP TABLE jobs');
  migrate(db);
  migrate(db);
  assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 6);
  assert.equal(
    db
      .prepare(
        'SELECT username FROM sessions JOIN users ON sessions.userId=users.id',
      )
      .get()?.username,
    'single',
  );
  assert.equal(db.prepare('SELECT 1 FROM invitations').get(), undefined);
  assert.equal(db.prepare('SELECT revision FROM settings').get()?.revision, 1);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  db.exec('PRAGMA user_version=999');
  assert.throws(() => migrate(db, 'another'), /Unsupported/);
  db.close();
});

test('v2 settings survive the wizard upgrade and a failed migration rolls back', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db, 'first');
  db.exec(removeWorkflow);
  db.exec(`ALTER TABLE settings DROP COLUMN setupComplete;
 UPDATE settings SET revision=7,weeklyLimit=2;
 PRAGMA user_version=2;`);
  assert.throws(() => migrate(db), /connections already exists/);
  assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 2);
  db.exec('DROP TABLE connections');
  migrate(db);
  assert.deepEqual(
    {
      ...db
        .prepare('SELECT revision,weeklyLimit,setupComplete FROM settings')
        .get(),
    },
    { revision: 7, weeklyLimit: 2, setupComplete: 0 },
  );
  db.close();
});

test('v3 upgrades preserve configuration and never implicitly grant automatic approval', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db, 'bootstrap');
  db.exec(removeWorkflow);
  db.exec(`PRAGMA user_version=3;
 INSERT INTO users VALUES(1,'owner','digest','admin',1);
 INSERT INTO connections VALUES('Lidarr','scope','3.1.6.5079','','Library',42);
 UPDATE settings SET setupComplete=1,weeklyLimit=4;
 CREATE TABLE submission_steps(conflict INTEGER);`);
  assert.throws(() => migrate(db), /submission_steps already exists/);
  assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 3);
  assert.equal(
    db
      .prepare("SELECT 1 FROM sqlite_master WHERE name='request_context'")
      .get(),
    undefined,
  );
  db.exec('DROP TABLE submission_steps');
  migrate(db);
  assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 6);
  assert.equal(db.prepare('SELECT * FROM auto_approval').get(), undefined);
  assert.equal(
    db.prepare('SELECT weeklyLimit FROM settings WHERE setupComplete=1').get()
      ?.weeklyLimit,
    4,
  );
  assert.equal(
    db.prepare('SELECT checked FROM connections').get()?.checked,
    42,
  );
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  db.close();
});

test('v4 upgrades retain submitted work and private holds and roll back on a schema conflict', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db, 'bootstrap');
  db.exec(removeProgress);
  db.exec(`INSERT INTO holds VALUES('scope','fingerprint','key','{}');
  INSERT INTO users VALUES(1,'member','digest','listener',1);
  INSERT INTO album_snapshots VALUES(1,'31018e7c-93de-440b-8235-47287816c4bf','1ee54860-a957-4a2a-9a5f-f30d407ecb9c',1,'Band','Album',7);
  INSERT INTO requests(snapshotId,releaseGroup,owner,created,decision,processing)
  SELECT id,releaseGroup,1,8,'approved','submitted' FROM album_snapshots;
  PRAGMA user_version=4;
  CREATE TABLE notification_inbox(bad INTEGER);`);
  assert.throws(() => migrate(db));
  assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 4);
  assert.equal(
    db
      .prepare("SELECT name FROM sqlite_master WHERE name='request_progress'")
      .get(),
    undefined,
  );
  db.exec('DROP TABLE notification_inbox');
  migrate(db);
  assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 6);
  assert.equal(db.prepare('SELECT key FROM holds').get()?.key, 'key');
  assert.equal(
    db.prepare('SELECT processing FROM requests').get()?.processing,
    'submitted',
  );
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  db.close();
});

test('v5 administration upgrade is atomic and retains access, service settings and jobs', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db, 'bootstrap');
  db.exec(removeAdmin);
  db.exec(`PRAGMA user_version=5;
    INSERT INTO users VALUES(1,'member','digest','listener',1);
    INSERT INTO auto_approval VALUES(1);
    INSERT INTO events VALUES('setup',1,'member','join','success');
    INSERT INTO connections VALUES('Lidarr','scope','3.1.6.5079','','Test',42);
    INSERT INTO jobs(kind,generation,due) VALUES('maintenance',2,10);
    CREATE TABLE service_health(bad TEXT);`);
  assert.throws(() => migrate(db));
  assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 5);
  assert.throws(() => db.prepare('SELECT * FROM member_policy'));
  db.exec('DROP TABLE service_health');
  migrate(db);
  migrate(db);
  assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 6);
  for (const table of [
    'auto_approval',
    'invitations',
    'events',
    'connections',
    'jobs',
  ]) {
    assert.equal(db.prepare('SELECT count(*) AS n FROM ' + table).get()?.n, 1);
  }
  assert.equal(
    db.prepare('SELECT checked FROM connections').get()?.checked,
    42,
  );
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  db.close();
});
