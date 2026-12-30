// This command accepts no input or production paths. The rollback runner also
// imports the common fixture into a prior image, so v8-only modules load lazily.
import assert from 'node:assert/strict';
import { hash } from 'node:crypto';
import { backup, DatabaseSync } from 'node:sqlite';
import {
  constants,
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import { accounts, hashPassword } from '../server/auth.mts';
import {
  digest,
  firstAdminPending,
  migrate,
  token,
  transaction,
} from '../server/database.mts';
import { enqueue } from '../server/jobs.mts';
import { recoverAdministrator } from '../server/recover.mts';
import { submitNext } from '../server/submission-worker.mts';

const base = 'https://192.168.200.17:8686/';
const scope = digest(base);
const keys = 'managed-credentials';
const file = 'lidseerr.sqlite';
const admin = 'drill-admin';

export async function seed(db: DatabaseSync) {
  const listenerPassword = token();
  for (const [id, name, role, password] of [
    [1, admin, 'admin', token()],
    [2, 'drill-listener', 'listener', listenerPassword],
  ] as const)
    db.prepare('INSERT INTO users VALUES(?,?,?,?,1)').run(
      id,
      name,
      await hashPassword(password),
      role,
    );
  db.prepare('INSERT INTO sessions VALUES(?,1,?,?)').run(
    digest(token()),
    Date.now(),
    Date.now(),
  );
  db.prepare('INSERT INTO invitations(hash,expires,issuer) VALUES(?,?,1)').run(
    digest(token()),
    Date.now() + 3600000,
  );
  db.prepare(
    "INSERT INTO connections VALUES('Lidarr',?,'3.1.6','','Sample',100)",
  ).run(scope);
  db.exec(`
    UPDATE settings SET adminPending=0,setupComplete=1,weeklyLimit=7,rootFolderId=1,qualityProfileId=2,metadataProfileId=3;
    INSERT INTO album_snapshots VALUES
      (1,'11111111-1111-1111-1111-111111111111','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',11,'Artist','First',1),
      (2,'22222222-2222-2222-2222-222222222222','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',12,'Artist','Second',1),
      (3,'33333333-3333-3333-3333-333333333333','aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',13,'Artist','Third',1);
    INSERT INTO requests SELECT id,releaseGroup,id,2,2,'approved',CASE id WHEN 3 THEN 'finished' ELSE 'queued' END FROM album_snapshots;
    INSERT INTO request_context SELECT id,(SELECT scope FROM connections),100,1,0,'','Album' FROM requests;
    INSERT INTO request_history SELECT id,3,'approved','' FROM requests;
    INSERT INTO request_history VALUES(3,6,'finished','');
    INSERT INTO submission_steps VALUES(2,'command',4,5,12,42);
    INSERT INTO notification_events VALUES(1,1,'hold','a',4,5),(2,2,'hold','b',4,5);
    INSERT INTO notification_inbox(userId,eventId) VALUES(2,1),(2,2);
    INSERT INTO holds VALUES('scope','sample','a','{}');
    INSERT INTO events VALUES('request:1',3,'drill-admin','request-approved','success');
  `);
  for (const id of [1, 2, 3]) assert(enqueue(db, 'submit', id, 1, 0));
  db.exec(`UPDATE jobs SET state='leased',lease='sample',attempts=1,expires=1 WHERE requestId=2;
    UPDATE jobs SET state='complete',attempts=1 WHERE requestId=3;`);
  const hook = digest(token());
  db.prepare('UPDATE notification_settings SET webhook=?').run(hook);
  db.prepare(
    "INSERT INTO discord_delivery VALUES(1,?,'queued',0,0),(2,?,'sending',1,0)",
  ).run(hook, hook);
  return listenerPassword;
}

export function verify(db: DatabaseSync, schema: number, recovered = false) {
  const one = (sql: string) => db.prepare(sql).get();
  const count = (rows: string) => one('SELECT count(*) n FROM ' + rows)?.n;
  assert.equal(one('PRAGMA user_version')?.user_version, schema);
  assert.equal(one('PRAGMA integrity_check')?.integrity_check, 'ok');
  assert.equal(one('PRAGMA foreign_key_check'), undefined);
  assert.equal(firstAdminPending(db), false);
  assert.equal(
    count(
      "users WHERE enabled=1 AND ((id=1 AND username='drill-admin' AND role='admin') OR (id=2 AND username='drill-listener' AND role='listener'))",
    ),
    2,
  );
  assert.equal(
    count(
      'settings WHERE setupComplete=1 AND weeklyLimit=7 AND rootFolderId=1 AND qualityProfileId=2 AND metadataProfileId=3',
    ),
    1,
  );
  assert(
    one("SELECT scope FROM connections WHERE source='Lidarr'")?.scope === scope,
  );
  assert.equal(count("request_history WHERE action='approved'"), 3);
  assert.equal(
    count("request_history WHERE requestId=3 AND action='finished'"),
    1,
  );
  assert.equal(count('notification_inbox WHERE userId=2'), 2);
  assert.equal(count("events WHERE action='request-approved'"), 1);
  assert.equal(count('holds'), 1);
  assert.equal(count('submission_steps WHERE requestId=2 AND commandId=42'), 1);
  assert.deepEqual(
    db
      .prepare("SELECT state FROM jobs WHERE kind='submit' ORDER BY requestId")
      .all()
      .map((row) => row.state),
    recovered
      ? ['review', 'review', 'complete']
      : ['queued', 'leased', 'complete'],
  );
  assert.equal(
    db
      .prepare(
        "SELECT count(*) n FROM requests WHERE owner=2 AND decision='approved' AND processing=?",
      )
      .get(recovered ? 'review' : 'queued')?.n,
    2,
  );
  assert.equal(count("requests WHERE id=3 AND processing='finished'"), 1);
  assert.equal(count('sessions'), recovered ? 0 : 1);
  assert.equal(count('invitations'), recovered ? 0 : 1);
  assert.equal(
    count("events WHERE action='administrator-recovery'"),
    recovered ? 1 : 0,
  );
  assert.equal(
    count('notification_settings WHERE webhook IS NULL'),
    recovered ? 1 : 0,
  );
  const queues = ['discord_delivery'];
  if (schema >= 8 && one('SELECT 1 FROM channels')) {
    queues.push('channel_delivery');
    assert.equal(count('channels WHERE enabled=1'), recovered ? 0 : 1);
    assert.equal(count('push_subscriptions WHERE active=1'), recovered ? 0 : 1);
  }
  for (const queue of queues) {
    assert.deepEqual(
      db
        .prepare('SELECT state FROM ' + queue + ' ORDER BY eventId')
        .all()
        .map((row) => row.state),
      recovered ? ['cancelled', 'uncertain'] : ['queued', 'sending'],
    );
  }
  if (recovered) {
    assert.equal(
      count('jobs WHERE lease IS NOT NULL OR expires IS NOT NULL'),
      0,
    );
    assert.equal(count("request_history WHERE action='review'"), 2);
  }
}

export function failedUpgrade(db: DatabaseSync) {
  verify(db, 7);
  // Force the last table creation to fail after other migration DDL has run.
  db.exec('CREATE TABLE managed_connections(conflict INTEGER)');
  assert.throws(() => migrate(db), /managed_connections already exists/);
  assert.equal(
    db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE name IN ('preferences','channels','metadata_settings','disconnected_services')",
      )
      .get(),
    undefined,
  );
  assert.equal(db.isTransaction, false);
  verify(db, 7);
}

export async function resume(
  db: DatabaseSync,
  schema: number,
  password: string,
  listenerPassword?: string,
) {
  verify(db, schema, true);
  for (const id of [1, 2, 3]) assert.equal(enqueue(db, 'submit', id, 1), false);
  let submissions = 0;
  const blocked = async () => {
    submissions++;
    throw Error('Unexpected remote operation');
  };
  for (let poll = 0; poll < 2; poll++) {
    assert.equal(
      await submitNext(
        db,
        () => ({ root: 1, quality: 2, metadata: 3, scope, revision: 100 }),
        blocked,
        blocked,
      ),
      'idle',
    );
  }
  assert.equal(submissions, 0);
  const app = Fastify({ logger: false });
  try {
    await app.register(cookie);
    await app.register(rateLimit, { global: false });
    accounts(app, db, false);
    const login = async (username: string, password: string) => {
      const reply = await app.inject({
        method: 'POST',
        url: '/api/v1/login',
        payload: { username, password },
      });
      assert.equal(reply.statusCode, 200);
    };
    await login(admin, password);
    if (listenerPassword) await login('drill-listener', listenerPassword);
  } finally {
    await app.close();
  }
  return submissions;
}

async function privateSettings(db: DatabaseSync, dir: string) {
  const { saveManaged, savePrivate } =
    await import('../server/connection-store.mts');
  const lidarr = token(),
    channel = JSON.stringify({ accessToken: token() }),
    push = token();
  const staged = transaction(db, () =>
    saveManaged(db, dir, 'Lidarr', {
      url: base,
      key: lidarr,
      allowHttp: false,
    }),
  );
  staged.committed();
  const destination = savePrivate(dir, 'channel:Pushbullet', channel);
  const subscription = savePrivate(dir, 'push:subscription:1', push);
  db.prepare(`INSERT INTO channels VALUES('Pushbullet',1,1,'["hold"]',?)`).run(
    destination.credential,
  );
  db.prepare('INSERT INTO push_subscriptions VALUES(1,?,1)').run(
    subscription.credential,
  );
  db.exec(`INSERT INTO channel_delivery VALUES
    (1,'Pushbullet',1,'queued',0,0),(2,'Pushbullet',1,'sending',1,0);
    UPDATE preferences SET title='Restore drill',pollMinutes=5,defaultSource='Lidarr'`);
  destination.committed();
  subscription.committed();
  return { lidarr, channel, push };
}

export async function prepareSnapshot(
  root: string,
  archive: string,
  vault: string,
) {
  const original = join(root, 'original');
  const snapshot = join(archive, 'current.sqlite');
  mkdirSync(original, { mode: 0o700 });
  mkdirSync(vault, { mode: 0o700 });
  const source = new DatabaseSync(join(original, file));
  let listenerPassword: string,
    credentials: Awaited<ReturnType<typeof privateSettings>>;
  try {
    migrate(source, true);
    listenerPassword = await seed(source);
    credentials = await privateSettings(source, original);
    verify(source, 11);
    // All writers are stopped. SQLite's backup API includes committed WAL pages.
    await backup(source, snapshot);
    cpSync(join(original, keys), join(vault, keys), {
      recursive: true,
      errorOnExist: true,
      force: false,
    });
  } finally {
    source.close();
  }
  rmSync(original, { recursive: true });
  const bytes = readFileSync(snapshot);
  for (const secret of Object.values(credentials))
    assert(!bytes.includes(secret));
  assert(!bytes.includes(JSON.parse(credentials.channel).accessToken));
  // Test-only fingerprints travel with the private files, outside SQLite.
  writeFileSync(
    join(vault, 'checks.json'),
    JSON.stringify({
      snapshot: hash('sha256', bytes),
      lidarr: digest(credentials.lidarr),
      channel: digest(credentials.channel),
      push: digest(credentials.push),
    }),
    { flag: 'wx', mode: 0o600 },
  );
  return listenerPassword;
}

export async function cleanRestore(
  root: string,
  archive: string,
  vault: string,
  listenerPassword?: string,
) {
  const { loadManaged, loadPrivate } =
    await import('../server/connection-store.mts');
  const clean = join(root, 'clean');
  const snapshot = join(archive, 'current.sqlite');
  const restored = join(clean, file);
  mkdirSync(clean, { mode: 0o700 });
  const expected = JSON.parse(readFileSync(join(vault, 'checks.json'), 'utf8'));
  const bytes = readFileSync(snapshot);
  assert(hash('sha256', bytes) === expected.snapshot);
  copyFileSync(snapshot, restored, constants.COPYFILE_EXCL);
  const probe = new DatabaseSync(restored);
  try {
    verify(probe, 11);
    assert.throws(
      () => loadManaged(probe, clean, 'Lidarr'),
      /private credential storage/,
    );
  } finally {
    probe.close();
  }
  cpSync(join(vault, keys), join(clean, keys), {
    recursive: true,
    errorOnExist: true,
    force: false,
  });
  const password = token();
  await recoverAdministrator(restored, admin, async () => password);
  const db = new DatabaseSync(restored);
  try {
    migrate(db);
    assert(digest(loadManaged(db, clean, 'Lidarr')!.key) === expected.lidarr);
    const channel = db
      .prepare(
        "SELECT credential FROM channels WHERE provider='Pushbullet' AND enabled=0",
      )
      .get();
    const subscription = db
      .prepare(
        'SELECT credential FROM push_subscriptions WHERE userId=1 AND active=0',
      )
      .get();
    assert(
      digest(
        loadPrivate(clean, 'channel:Pushbullet', String(channel?.credential)),
      ) === expected.channel,
    );
    assert(
      digest(
        loadPrivate(
          clean,
          'push:subscription:1',
          String(subscription?.credential),
        ),
      ) === expected.push,
    );
    assert(
      db
        .prepare(
          "SELECT 1 FROM preferences WHERE title='Restore drill' AND pollMinutes=5 AND defaultSource='Lidarr'",
        )
        .get(),
    );
    const submissions = await resume(db, 11, password, listenerPassword);
    assert(readFileSync(snapshot).equals(bytes));
    assert.equal(statSync(snapshot).mode & 0o077, 0);
    return submissions;
  } finally {
    db.close();
  }
}

async function localUpgrade(root: string) {
  const snapshot = join(root, 'previous.sqlite');
  const fixture = new DatabaseSync(join(root, 'fixture.sqlite'));
  try {
    migrate(fixture, true);
    // Local regression fixture only. The two-image drill uses the v7 build.
    fixture.exec((await import('./schema-fixture.mts')).removeParity);
    fixture.exec(`DROP TABLE metadata_settings; DROP TRIGGER revoke_push;
      DROP TABLE push_subscriptions; DROP TABLE push_key; DROP TABLE channel_delivery;
      DROP TABLE channels; DROP TABLE preferences; DROP TABLE disconnected_services;
      DROP TABLE managed_connections; PRAGMA user_version=7;`);
    await seed(fixture);
    await backup(fixture, snapshot);
  } finally {
    fixture.close();
  }
  for (const step of ['failed', 'rollback', 'upgrade']) {
    const path = join(root, step + '.sqlite');
    copyFileSync(snapshot, path, constants.COPYFILE_EXCL);
    const db = new DatabaseSync(path);
    try {
      verify(db, 7);
      if (step === 'failed') failedUpgrade(db);
      else if (step === 'upgrade') {
        migrate(db);
        verify(db, 11);
      }
    } finally {
      db.close();
    }
  }
}

if (import.meta.main) {
  process.umask(0o077);
  let phase = 'arguments';
  try {
    assert.equal(process.argv.length, 2);
    phase = 'temporary_storage';
    const root = mkdtempSync(join(tmpdir(), 'lidseerr-restore-'));
    let submissions: number;
    try {
      phase = 'restore';
      const vault = join(root, 'vault');
      const listener = await prepareSnapshot(root, root, vault);
      submissions = await cleanRestore(root, root, vault, listener);
      phase = 'upgrade';
      await localUpgrade(root);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
    console.log(
      JSON.stringify({
        event: 'restore_drill_passed',
        platform: process.platform,
        arch: process.arch,
        schema: 11,
        submissions,
      }),
    );
  } catch {
    console.error(JSON.stringify({ event: 'restore_drill_failed', phase }));
    process.exitCode = 1;
  }
}
