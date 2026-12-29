import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { digest, migrate, token, transaction } from './database.mts';
import { claim, enqueue, runOne } from './jobs.mts';
import { application } from './server.mts';

function fixture(path = ':memory:') {
  const db = new DatabaseSync(path);
  migrate(db, token());
  db.exec(`
    INSERT INTO users VALUES(1,'operator','hash','admin',1),(2,'listener','hash','listener',1);
    DELETE FROM invitations;
    INSERT INTO album_snapshots VALUES(1,'31018e7c-93de-440b-8235-47287816c4bf','1ee54860-a957-4a2a-9a5f-f30d407ecb9c',1,'Private artist','Private title',7);
    INSERT INTO requests(snapshotId,releaseGroup,owner,created,decision)
      SELECT id,releaseGroup,2,8,'approved' FROM album_snapshots;
  `);
  return db;
}

test('operation keys survive a restart and separate decisions from delivery retries', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'lidseerr-jobs-'));
  const path = join(folder, 'jobs.sqlite');
  const db = fixture(path);
  transaction(db, () => {
    for (const kind of ['submit', 'reconcile', 'notify'] as const) {
      assert.ok(enqueue(db, kind, 1, 1, 0));
      assert.equal(enqueue(db, kind, 1, 1, 0), false);
    }
  });
  assert.ok(claim(db, 'submit', 0));
  const abandoned = claim(db, 'reconcile', 0)!;
  db.close();
  const reopened = new DatabaseSync(path);
  t.after(() => {
    reopened.close();
    rmSync(folder, { recursive: true, force: true });
  });
  migrate(reopened);
  assert.equal(claim(reopened, 'reconcile', 59999), undefined);
  assert.equal(claim(reopened, 'reconcile', 60000), undefined);
  assert.equal(claim(reopened, 'reconcile', 60999), undefined);
  const recovered = claim(reopened, 'reconcile', 61000)!;
  assert.equal(recovered.attempts, 2);
  assert.notEqual(recovered.lease, abandoned.lease);
  assert.equal(claim(reopened, 'submit', 61000), undefined);
  assert.equal(
    reopened.prepare("SELECT state FROM jobs WHERE kind='submit'").get()?.state,
    'review',
  );
  assert.equal(enqueue(reopened, 'submit', 1, 1), false);
  assert.equal(
    await runOne(
      reopened,
      'notify',
      async () => {},
      () => 61000,
    ),
    'complete',
  );
  assert.equal(enqueue(reopened, 'notify', 1, 1), false);
  assert.ok(enqueue(reopened, 'notify', 1, 2));
});

test('five failures back off then stop, without persisting or logging raw errors', async (t) => {
  const db = fixture();
  t.after(() => db.close());
  const logs: string[] = [];
  let now = 0;
  const fail = () =>
    runOne(
      db,
      'notify',
      async () => {
        throw new Error(
          'Private artist /data/private Authorization: token https://example.invalid/key',
        );
      },
      () => now,
      (line) => logs.push(line),
    );
  enqueue(db, 'notify', 1, 1, now);
  for (const delay of [1000, 2000, 4000, 8000]) {
    assert.equal(await fail(), 'queued');
    now += delay - 1;
    assert.equal(await fail(), 'idle');
    now++;
  }
  assert.equal(await fail(), 'failed');
  now += 999999;
  assert.equal(await fail(), 'idle');
  assert.equal(logs.length, 5);
  assert.deepEqual(JSON.parse(logs[4]), {
    event: 'job_error',
    kind: 'notify',
    attempt: 5,
    outcome: 'failed',
  });
  assert.doesNotMatch(
    logs.join('') + JSON.stringify(db.prepare('SELECT * FROM jobs').all()),
    /Private|data|token|https|Authorization/i,
  );
});

test('an expired handler cannot acknowledge a replacement lease', async (t) => {
  const db = fixture();
  t.after(() => db.close());
  enqueue(db, 'reconcile', 1, 1, 0);
  let now = 0;
  const result = await runOne(
    db,
    'reconcile',
    async () => {
      now = 60000;
      claim(db, 'reconcile', now);
      now += 1000;
      assert.ok(claim(db, 'reconcile', now));
    },
    () => now,
  );
  assert.equal(result, 'lost');
  assert.equal(db.prepare('SELECT state FROM jobs').get()?.state, 'leased');
});

test('readiness is minimal and backlog counts are restricted to administrators', async (t) => {
  const db = fixture();
  const host = '127.0.0.1:5056';
  const now = Date.now();
  db.prepare(
    "INSERT INTO sessions VALUES(?,1,?,?),(?,2,?,?),('expired',1,1,1)",
  ).run(
    digest('admin-session'),
    now,
    now,
    digest('listener-session'),
    now,
    now,
  );
  enqueue(db, 'reconcile', 1, 1, now);
  const app = await application(db, 'http://' + host);
  t.after(async () => {
    await app.close();
    db.close();
  });
  const get = (url: string, key = '') =>
    app.inject({ url, headers: { host, cookie: 'lidseerr-dev=' + key } });
  assert.deepEqual((await get('/ready')).json(), { ready: true });
  assert.equal(
    db.prepare("SELECT 1 FROM sessions WHERE hash='expired'").get(),
    undefined,
  );
  assert.equal((await get('/api/v1/jobs')).statusCode, 401);
  assert.equal((await get('/api/v1/jobs', 'listener-session')).statusCode, 403);
  assert.deepEqual((await get('/api/v1/jobs', 'admin-session')).json(), {
    ready: true,
    queued: 1,
    leased: 0,
    failed: 0,
    review: 0,
  });
});

test('rollback never leaves a job detached from its source event', (t) => {
  const db = fixture();
  t.after(() => db.close());
  assert.throws(
    () =>
      transaction(db, () => {
        db.exec(
          "INSERT INTO events VALUES('1',1,'operator','decision','approved')",
        );
        enqueue(db, 'submit', 1, 1);
        enqueue(db, 'notify', 999, 1);
      }),
    /FOREIGN KEY/,
  );
  assert.equal(db.prepare('SELECT count(*) AS n FROM jobs').get()?.n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM events').get()?.n, 0);
});

test('a succession of crashed workers consumes a bounded retry budget', (t) => {
  const db = fixture();
  t.after(() => db.close());
  enqueue(db, 'reconcile', 1, 1, 0);
  let now = 0;
  for (let attempt = 1; attempt <= 5; attempt++) {
    assert.equal(claim(db, 'reconcile', now)?.attempts, attempt);
    now += 60000;
    assert.equal(claim(db, 'reconcile', now), undefined);
    now += 8000;
  }
  assert.equal(claim(db, 'reconcile', now), undefined);
  assert.equal(db.prepare('SELECT state FROM jobs').get()?.state, 'failed');
});
