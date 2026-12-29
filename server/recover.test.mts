import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { acquireLock } from './lock.mts';
import { recoverAdministrator } from './recover.mts';
import { migrate, token } from './database.mts';
import { application } from './server.mts';

const replacement = 'synthetic-offline-only-password';
function fixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'lidseerr-offline-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'lidseerr.sqlite');
  writeFileSync(path, '', { mode: 0o600 });
  const db = new DatabaseSync(path);
  migrate(db, token());
  db.exec(`
    DELETE FROM invitations;
    INSERT INTO users VALUES(1,'operator','old','admin',1),(2,'listener','unchanged','listener',1),(3,'inactive','unchanged','admin',0);
    INSERT INTO invitations VALUES(2,'invitation',1,1);
    INSERT INTO sessions VALUES ('staff',1,1,1),('other',2,1,1);
    INSERT INTO album_snapshots VALUES(1,'31018e7c-93de-440b-8235-47287816c4bf','1ee54860-a957-4a2a-9a5f-f30d407ecb9c',1,'Band','Album',7);
    INSERT INTO requests(snapshotId,releaseGroup,owner,created,decision)
      SELECT id,releaseGroup,2,8,'approved' FROM album_snapshots;
    INSERT INTO jobs(kind,requestId,generation,due,state,lease,expires) VALUES
      ('submit',1,1,1,'leased','worker',99),
      ('notify',1,1,1,'queued',NULL,NULL),
      ('maintenance',NULL,1,1,'queued',NULL,NULL);
  `);
  db.close();
  return { dir, path };
}

test('offline recovery refuses active applications, non-admin targets, weak input, and non-terminal credentials', async (t) => {
  const { dir, path } = fixture(t);
  let prompted = false;
  const prompt = async () => {
    prompted = true;
    return replacement;
  };
  const release = acquireLock(path);
  try {
    await assert.rejects(
      recoverAdministrator(path, 'operator', prompt),
      /Stop/,
    );
    assert.throws(() => acquireLock(path), /Stop/);
    const competingServer = spawnSync(process.execPath, ['server/server.mts'], {
      env: { LIDSEERR_DATA: dir, PORT: '0' },
      encoding: 'utf8',
      timeout: 5000,
    });
    assert.equal(competingServer.status, 1);
    assert.match(competingServer.stderr, /Stop the running application/);
  } finally {
    release();
  }
  for (const user of ['listener', 'inactive', 'missing'])
    await assert.rejects(recoverAdministrator(path, user, prompt), /Enabled/);
  assert.equal(prompted, false);
  await assert.rejects(
    recoverAdministrator(path, 'operator', async () => 'short'),
    /characters/,
  );
  const result = spawnSync(
    process.execPath,
    ['server/recover.mts', 'operator'],
    { env: { LIDSEERR_DATA: dir }, input: replacement, encoding: 'utf8' },
  );
  assert.equal(result.status, 1);
  assert.equal(result.stderr.includes(replacement), false);
  const db = new DatabaseSync(path);
  assert.equal(
    db.prepare('SELECT password FROM users WHERE id=1').get()?.password,
    'old',
  );
  assert.equal(db.prepare('SELECT count(*) AS n FROM sessions').get()?.n, 2);
  assert.equal(db.prepare('SELECT count(*) AS n FROM invitations').get()?.n, 1);
  db.close();
});

test('recovery cannot initialize or migrate a database', async (t) => {
  const { path } = fixture(t);
  const db = new DatabaseSync(path);
  db.exec('PRAGMA user_version=2');
  db.close();
  await assert.rejects(
    recoverAdministrator(path, 'operator', async () => replacement),
    /Unsupported/,
  );
  const check = new DatabaseSync(path);
  assert.equal(check.prepare('PRAGMA user_version').get()?.user_version, 2);
  check.close();
  const absent = path + '.missing';
  await assert.rejects(
    recoverAdministrator(absent, 'operator', async () => replacement),
    /ENOENT/,
  );
});

test('recovery revokes every session and invitation, quarantines outstanding work, audits and leaves setup locked', async (t) => {
  const { path } = fixture(t);
  await recoverAdministrator(path, 'operator', async () => {
    assert.throws(() => acquireLock(path), /Stop/);
    return replacement;
  });
  const db = new DatabaseSync(path);
  migrate(db);
  assert.equal(db.prepare('SELECT 1 FROM sessions').get(), undefined);
  assert.equal(db.prepare('SELECT 1 FROM invitations').get(), undefined);
  assert.equal(
    db.prepare('SELECT password FROM users WHERE id=2').get()?.password,
    'unchanged',
  );
  assert.equal(
    db
      .prepare(
        "SELECT count(*) AS n FROM jobs WHERE state='review' AND lease IS NULL AND expires IS NULL",
      )
      .get()?.n,
    2,
  );
  assert.equal(
    db.prepare("SELECT state FROM jobs WHERE kind='maintenance'").get()?.state,
    'queued',
  );
  assert.equal(
    db.prepare('SELECT action FROM events').get()?.action,
    'administrator-recovery',
  );
  assert.ok(
    !JSON.stringify(db.prepare('SELECT * FROM events').all()).includes(
      replacement,
    ),
  );
  const host = '127.0.0.1:5056',
    origin = 'http://' + host;
  const app = await application(db, origin);
  t.after(async () => {
    await app.close();
    db.close();
  });
  assert.deepEqual(
    (await app.inject({ url: '/api/v1/session', headers: { host } })).json(),
    { setup: false },
  );
  assert.equal(
    (
      await app.inject({
        method: 'POST',
        url: '/api/v1/login',
        headers: { host, origin },
        payload: { username: 'operator', password: replacement },
      })
    ).statusCode,
    200,
  );
});

test('an audit failure rolls back all recovery changes and releases the lock', async (t) => {
  const { path } = fixture(t);
  const before = new DatabaseSync(path);
  before.exec(
    "CREATE TRIGGER fail_audit BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END;",
  );
  before.close();
  await assert.rejects(
    recoverAdministrator(path, 'operator', async () => replacement),
    /audit unavailable/,
  );
  const release = acquireLock(path);
  release();
  const db = new DatabaseSync(path);
  assert.equal(
    db.prepare('SELECT password FROM users WHERE id=1').get()?.password,
    'old',
  );
  assert.equal(db.prepare('SELECT count(*) AS n FROM sessions').get()?.n, 2);
  assert.equal(db.prepare('SELECT count(*) AS n FROM invitations').get()?.n, 1);
  assert.equal(
    db.prepare("SELECT state FROM jobs WHERE kind='submit'").get()?.state,
    'leased',
  );
  db.close();
});
