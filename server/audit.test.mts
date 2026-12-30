import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import { accounts } from './auth.mts';
import { digest, migrate, transaction } from './database.mts';
import { registerAudit, pruneEvents } from './audit.mts';
import { registerJobs } from './jobs.mts';

const day = 86400000;
const all = { category: '', actor: '', request: '', before: '' };
type Entry = {
  time: number;
  actor: string;
  category: string;
  entity: string;
  action: string;
  outcome: string;
  severity: string;
};

async function fixture(t: TestContext, jobs = false) {
  const db = new DatabaseSync(':memory:');
  migrate(db, true);
  const now = Date.now();
  db.exec(`INSERT INTO users VALUES(1,'Listener','hash','listener',1),
 (2,'Reviewer','hash','moderator',1),(3,'Operator','hash','admin',1);
 INSERT INTO album_snapshots VALUES(1,'11111111-1111-1111-1111-111111111111',
 '22222222-2222-2222-2222-222222222222',1,'private artist','private title',0);
 INSERT INTO requests(id,releaseGroup,snapshotId,owner,created,decision,processing)
 SELECT 41,releaseGroup,1,1,0,'approved','review' FROM album_snapshots;
 INSERT INTO request_history VALUES(41,1,'approved','public reason');
 INSERT INTO holds VALUES('private-scope','private-download','secret-hold-key','{}');
 INSERT INTO request_progress(requestId,attempted,due,failed,state,library,holdKey)
 VALUES(41,1,0,0,'hold','partial','secret-hold-key');`);
  for (const id of [1, 2, 3])
    db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(
      digest('login-' + id),
      id,
      now,
      now,
    );
  const app = Fastify();
  t.after(async () => {
    await app.close();
    db.close();
  });
  await app.register(cookie);
  await app.register(rateLimit, { global: false });
  const auth = accounts(app, db, false);
  registerAudit(app, db, auth);
  const ready = jobs
    ? registerJobs(app, db, (req) => auth(req, 'admin'))
    : undefined;
  const add = (
    actor: string,
    key: string,
    action: string,
    outcome = 'success',
    time = now,
  ) =>
    db
      .prepare('INSERT INTO events VALUES(?,?,?,?,?)')
      .run(key, time, actor, action, outcome);
  async function call(
    id: number,
    payload?: Record<string, string>,
    code = 200,
    csrf = true,
    exportOnly = false,
  ) {
    const raw = 'login-' + id;
    const result = await app.inject({
      method: payload ? 'POST' : 'GET',
      url:
        '/api/v1/events' + (exportOnly ? '/export' : payload ? '/filter' : ''),
      headers: {
        cookie: 'lidseerr-dev=' + raw,
        'x-csrf-token': csrf ? digest('csrf:' + raw) : 'bad',
      },
      payload,
    });
    assert.equal(result.statusCode, code, result.body);
    return result.json();
  }
  const filter = (
    fields: Partial<typeof all> & { query?: string; severity?: string } = {},
  ): Promise<{ items: Entry[]; next: string }> =>
    call(3, { ...all, ...fields });
  return { db, call, filter, add, now, ready };
}

test('both Activity routes enforce administrator sessions and strict filters', async (t) => {
  const { call, db } = await fixture(t);
  for (const id of [0, 1, 2]) {
    const status = id === 0 ? 401 : 403;
    await call(id, undefined, status);
    await call(id, all, status);
  }
  await call(3, all, 403, false);
  const invalid: Record<string, string>[] = [
    { category: 'unsupported' },
    { category: 'constructor' },
    { actor: '../member' },
    { request: '0' },
    { before: '1.5' },
    { before: '9999999999999999' },
    { secret: 'extra' },
    { query: 'x'.repeat(65) },
    { query: 'search\nagain' },
    { severity: 'urgent' },
  ];
  for (const bad of invalid) await call(3, { ...all, ...bad }, 400);
  db.exec('UPDATE users SET enabled=0 WHERE id=3');
  await call(3, all, 401);
});

test('activity search and severity use projected codes and expose only sanitized preset and request IDs', async (t) => {
  const { add, filter } = await fixture(t);
  add('Operator', 'preset:9', 'request-preset');
  add('Operator', 'preset:VENDOR_TOKEN', 'request-preset');
  add('Operator', 'request:41', 'request-options');
  add('@worker', 'secret-id', 'scan-Jellyfin', 'failed');
  add('Operator', 'secret-id', 'configure-Plex', 'busy');
  add('Operator', 'secret-id', 'unknown-action', 'failed');
  add('Operator', 'private-token', 'rotate-Plex', 'private-token');
  const presets = await filter({
    query: 'REQUEST PRESET',
    category: 'configuration',
  });
  assert.deepEqual(
    presets.items.map((row) => row.entity),
    ['Preset', 'Preset #9'],
  );
  assert.deepEqual(
    (await filter({ category: 'requests', request: '41' })).items.map(
      (row) => row.entity,
    ),
    ['Request #41'],
  );
  const errors = await filter({ severity: 'error', query: 'failed' });
  assert.deepEqual(
    errors.items.map((row) => [row.category, row.action, row.severity]),
    [['operations', 'scan-Jellyfin', 'error']],
  );
  assert.deepEqual(
    (await filter({ severity: 'warning' })).items.map((row) => row.outcome),
    ['busy'],
  );
  for (const query of ['secret', 'private', 'token', 'unknown-action'])
    assert.equal((await filter({ query })).items.length, 0);
});

test('administrator diagnostics are bounded and omit identity, references, filter values and unknown fields', async (t) => {
  const { add, call } = await fixture(t);
  for (let i = 0; i < 251; i++)
    add('Operator', 'request:41', 'request-options');
  add('Operator', 'credential', 'PRIVATE_ACCESS_TOKEN', 'failed');
  await call(2, all, 403, true, true);
  await call(3, all, 403, false, true);
  const result = await call(3, { ...all, actor: 'Operator' }, 200, true, true);
  assert.equal(result.truncated, true);
  assert.equal(result.events.length, 250);
  assert.deepEqual(Object.keys(result.events[0]).sort(), [
    'action',
    'category',
    'outcome',
    'severity',
    'time',
  ]);
  assert.equal(result.events[0].action, 'other');
  assert.equal(result.events[0].outcome, 'redacted');
  assert.doesNotMatch(
    JSON.stringify(result),
    /operator|private|token|credential|request:41|#41|actor|entity/i,
  );
  const subset = await call(3, { ...all, severity: 'error' }, 200, true, true);
  assert.deepEqual(subset, { events: [], truncated: false });
});

test('safe entity projections correlate request-linked checks without exposing hold keys or reasons', async (t) => {
  const { add, filter, call, now } = await fixture(t);
  add('Operator', 'request:41', 'request-approved');
  add('Operator', 'request:41', 'progress-check', 'requested');
  add('Operator', 'secret-hold-key', 'recheck', 'missing');
  add('Operator', 'request:41', 'progress-check', 'unavailable');
  add('Operator', 'user:1', 'member-quota', 'unlimited');
  add('Operator', 'setup', 'rotate-Plex', 'failed');
  add('Operator', '1', 'grant-listener');
  add('Operator', 'setup', 'test-Jellyfin', 'busy');
  add('Operator', 'setup', 'configure-Lidarr');
  add('Operator', 'secret-hold-key', 'detect', 'path');
  add('@worker', 'request:41', 'progress-check', 'hold');
  const result = await filter({
    category: 'imports',
    actor: 'oPeRaTor',
    request: '41',
  });
  assert.equal(result.items.length, 4);
  assert.deepEqual(
    result.items.map((e) => e.outcome),
    ['path', 'unavailable', 'missing', 'requested'],
  );
  assert.equal(new Set(result.items.map((e) => e.entity)).size, 1);
  for (const row of result.items) {
    assert.match(row.entity, /^Request #41 · Hold [a-f0-9]{10}$/);
    assert.equal(row.time, now);
    assert.equal(row.actor, 'Operator');
  }
  assert.equal((await filter({ request: '42' })).items.length, 0);
  assert.deepEqual(
    (await filter({ category: 'operations' })).items.map((e) => e.actor),
    ['@worker'],
  );
  assert.deepEqual(
    (await filter({ category: 'requests' })).items.map((e) => e.action),
    ['request-approved'],
  );
  assert.deepEqual(
    (await filter({ category: 'configuration' })).items.map((e) => e.action),
    ['configure-Lidarr', 'test-Jellyfin', 'rotate-Plex'],
  );
  assert.deepEqual(
    (await filter({ category: 'access' })).items.map((e) => e.entity),
    ['Account · Listener', 'Account · Listener'],
  );
  assert.doesNotMatch(
    JSON.stringify(await filter()),
    /secret|private|public reason|user:1|11111111/,
  );
  const legacy = await call(3);
  assert.ok(Array.isArray(legacy));
  assert.deepEqual(Object.keys(legacy[0]).sort(), [
    'action',
    'actor',
    'outcome',
    'time',
  ]);
});

test('raw legacy data and unexpected fields never reach administrators', async (t) => {
  const { add, filter, call } = await fixture(t);
  add(
    'credential-abc123',
    '/private/path',
    'SECRET_API_KEY',
    'http://example.test/failure',
  );
  add('https://example.test', '/private/path', 'recheck', '403 private error');
  add(
    'Operator',
    'request:41?token=secret',
    'request-declined',
    'raw exception',
  );
  add('Operator', 'user:1', 'member-quota', '123456789');
  add('local-operator', '3', 'administrator-recovery');
  for (const result of [await filter(), await call(3)])
    assert.doesNotMatch(
      JSON.stringify(result),
      /secret|credential|private|exception|token|example|123456789/i,
    );
  const rows = (await filter()).items;
  assert.equal(rows[0].actor, 'local-operator');
  assert.equal(rows[4].action, 'other');
  assert.equal(rows[4].actor, 'Unknown');
  assert.equal(rows[3].outcome, 'redacted');
  assert.equal((await filter({ actor: 'credential-abc123' })).items.length, 0);
});

test('bounded cursor pagination separates same-time events and concurrent inserts', async (t) => {
  const { add, filter, call } = await fixture(t);
  for (let id = 1; id <= 53; id++)
    add('Operator', 'request:' + id, 'request-created');
  const first = await filter();
  assert.equal(first.items.length, 25);
  add('Operator', 'request:54', 'request-created');
  const second = await filter({ before: first.next });
  const third = await filter({ before: second.next });
  assert.equal(second.items.length, 25);
  assert.equal(third.items.length, 3);
  assert.equal(third.next, '');
  assert.deepEqual(
    [...first.items, ...second.items, ...third.items].map((e) => e.entity),
    Array.from({ length: 53 }, (_, i) => 'Request #' + (53 - i)),
  );
  assert.equal((await call(3)).length, 50);
});

test('30 and 90 day cutoffs are enforced before pruning and never remove request history', async (t) => {
  const { db, add, filter, now } = await fixture(t);
  add('@worker', 'request:41', 'progress-check', 'checking', now - 31 * day);
  add('worker', 'secret-hold-key', 'detect', 'missing', now - 31 * day);
  add('Operator', 'secret-hold-key', 'recheck', 'imported', now - 31 * day);
  add('@worker', 'request:41', 'album-submission', 'submitted', now - 31 * day);
  add('Operator', 'request:41', 'request-declined', 'success', now - 91 * day);
  assert.equal((await filter()).items.length, 2);
  add('@worker', 'request:41', 'progress-check', 'hold', now - 30 * day);
  add('Operator', 'request:41', 'request-approved', 'success', now - 90 * day);
  transaction(db, () => pruneEvents(db, now));
  assert.deepEqual(
    db
      .prepare('SELECT action FROM events ORDER BY rowid')
      .all()
      .map((row) => row.action),
    ['recheck', 'album-submission', 'progress-check', 'request-approved'],
  );
  assert.equal(
    db.prepare('SELECT reason FROM request_history').get()?.reason,
    'public reason',
  );
  assert.equal(db.prepare('SELECT count(*) AS n FROM holds').get()?.n, 1);
});

test('hourly housekeeping retains human worker accounts and expires automated observations', async (t) => {
  const { db, add, filter, now, ready } = await fixture(t, true);
  db.exec("INSERT INTO users VALUES(4,'worker','hash','admin',1)");
  add('worker', 'secret-hold-key', 'recheck', 'imported', now - 31 * day);
  add('@worker', 'secret-hold-key', 'recheck', 'imported', now - 31 * day);
  add('Operator', 'request:41', 'request-approved', 'success', now - 91 * day);
  const result = await filter();
  assert.equal(ready?.(), true);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].actor, 'worker');
  assert.equal(result.items[0].category, 'imports');
  assert.equal(db.prepare('SELECT count(*) AS n FROM events').get()?.n, 1);
});
