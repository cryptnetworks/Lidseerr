import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { digest, migrate, transaction } from './database.mts';
import { claim, enqueue, runOne } from './jobs.mts';
import { application } from './server.mts';

function fixture(path = ':memory:') {
  const db = new DatabaseSync(path);
  migrate(db, true);
  db.exec(`
    INSERT INTO users VALUES(1,'operator','hash','admin',1),(2,'listener','hash','listener',1);
    DELETE FROM invitations;
    INSERT INTO album_snapshots VALUES(1,'31018e7c-93de-440b-8235-47287816c4bf','1ee54860-a957-4a2a-9a5f-f30d407ecb9c',1,'Private artist','Private title',7);
    INSERT INTO requests(snapshotId,releaseGroup,owner,created,decision)
      SELECT id,releaseGroup,2,8,'approved' FROM album_snapshots;
  `);
  return db;
}

async function controls(t: TestContext) {
  const db = fixture();
  const host = '127.0.0.1:5056';
  const now = Date.now();
  for (const [id, key, created] of [
    [1, 'owner', now],
    [1, 'stale', now - 310000],
    [2, 'listener', now],
  ] as const)
    db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(
      digest(key),
      id,
      created,
      now,
    );
  const app = await application(db, 'http://' + host);
  t.after(async () => {
    await app.close();
    db.close();
  });
  async function call(
    path: string,
    payload?: Record<string, string>,
    status = 200,
    key = 'owner',
    csrf = true,
  ) {
    const response = await app.inject({
      method: payload ? 'POST' : 'GET',
      url: '/api/v1/' + path,
      payload,
      headers: {
        host,
        origin: 'http://' + host,
        cookie: 'lidseerr-dev=' + key,
        'x-csrf-token': csrf ? digest('csrf:' + key) : 'wrong',
      },
    });
    assert.equal(response.statusCode, status, response.body);
    return response.json();
  }
  return { db, call };
}

test('maintenance controls enforce recent admin access, revisions and safe cancellation of only manual queued housekeeping', async (t) => {
  const { call, db } = await controls(t);
  await call('jobs/status', undefined, 403, 'listener');
  const first = await call('jobs/status');
  assert.equal(first.state, 'idle');
  assert.ok(first.last && first.next > first.last);
  assert.equal(first.minutes, 60);
  const body = {
    action: 'schedule',
    revision: String(first.revision),
    minutes: '15',
  };
  await call('jobs/control', body, 403, 'listener');
  await call('jobs/control', body, 403, 'stale');
  await call('jobs/control', body, 403, 'owner', false);
  await call('jobs/control', { ...body, minutes: '1' }, 400);
  await call('jobs/control', { ...body, action: 'submit' }, 400);
  const shorter = await call('jobs/control', body);
  assert.equal(shorter.minutes, 15);
  assert.ok(shorter.next <= Date.now() + 15 * 60000);
  await call('jobs/control', body, 409);
  const run = { ...body, action: 'run', revision: String(shorter.revision) };
  const queued = await call('jobs/control', run);
  assert.equal(queued.state, 'queued');
  assert.equal(queued.canCancel, true);
  await call('jobs/control', run, 409);
  enqueue(db, 'submit', 1, 1, Date.now() + 86400000);
  const canceled = await call('jobs/control', {
    ...body,
    action: 'cancel',
    revision: String(queued.revision),
  });
  assert.equal(canceled.canCancel, false);
  assert.equal(canceled.state, 'idle');
  assert.equal(
    db.prepare("SELECT state FROM jobs WHERE kind='submit'").get()?.state,
    'queued',
  );
  const rerun = await call('jobs/control', {
    ...run,
    revision: String(canceled.revision),
  });
  assert.ok(claim(db, 'maintenance'));
  await call(
    'jobs/control',
    { ...body, action: 'cancel', revision: String(rerun.revision) },
    409,
  );
  const locked = await call('jobs/status');
  assert.equal(locked.canCancel, false);
  assert.equal(locked.state, 'running');
  assert.deepEqual(
    db
      .prepare(
        "SELECT action FROM events WHERE action LIKE 'maintenance-%' ORDER BY rowid",
      )
      .all()
      .map((row) => row.action),
    [
      'maintenance-schedule',
      'maintenance-run',
      'maintenance-cancel',
      'maintenance-run',
    ],
  );
});

test('About is local and only a recent administrator can check the fixed public release endpoint with explicit confirmation', async (t) => {
  const calls: string[] = [];
  let options: RequestInit | undefined;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push(String(url));
    options = init;
    return Response.json({
      tag_name: 'v99999.10.7',
      draft: false,
      prerelease: false,
      html_url: 'https://untrusted.invalid/PRIVATE_TOKEN',
    });
  });
  const { call } = await controls(t);
  await call('installation', undefined, 403, 'listener');
  const about = await call('installation');
  assert.equal(about.users, 2);
  assert.equal(about.requests, 1);
  assert.equal(about.pending, 0);
  assert.equal(about.completed, 0);
  assert.equal(about.ready, true);
  assert.doesNotMatch(JSON.stringify(about), /PRIVATE|operator|listener/i);
  const confirmation = { confirm: 'api.github.com' };
  await call('installation/check', confirmation, 403, 'stale');
  await call('installation/check', { confirm: 'other.invalid' }, 400);
  assert.equal(calls.length, 0);
  const result = await call('installation/check', confirmation);
  assert.deepEqual(result.update, { tag: 'v99999.10.7', newer: true });
  assert.doesNotMatch(JSON.stringify(result), /private|untrusted/i);
  assert.deepEqual(calls, [
    'https://api.github.com/repos/cryptnetworks/Lidseerr/releases/latest',
  ]);
  assert.equal(options?.redirect, 'error');
  assert.equal(options?.credentials, 'omit');
  assert.deepEqual(Object.keys(options?.headers ?? {}).sort(), [
    'Accept',
    'User-Agent',
  ]);
});

test('release checks reject oversized, prerelease and unsafe tags without recording remote details', async (t) => {
  const responses = [
    Response.json({
      tag_name: 'v99.9.0',
      draft: false,
      prerelease: false,
      body: 'x'.repeat(262144),
    }),
    Response.json({ tag_name: 'v99.9.0', draft: false, prerelease: true }),
    Response.json({
      tag_name: 'v99.9.0?token=PRIVATE',
      draft: false,
      prerelease: false,
    }),
  ];
  t.mock.method(globalThis, 'fetch', async () => responses.shift());
  const { call, db } = await controls(t);
  for (let i = 0; i < 3; i++)
    assert.doesNotMatch(
      JSON.stringify(
        await call('installation/check', { confirm: 'api.github.com' }, 502),
      ),
      /PRIVATE|token|99\.9/i,
    );
  assert.equal(
    db
      .prepare(
        "SELECT count(*) AS n FROM events WHERE action='release-check' AND outcome='failed'",
      )
      .get()?.n,
    3,
  );
  assert.doesNotMatch(
    JSON.stringify(db.prepare('SELECT * FROM events').all()),
    /PRIVATE|token|99\.9/i,
  );
});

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
