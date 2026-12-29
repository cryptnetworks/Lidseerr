import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  renameSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import { type ChannelState, providers } from '../shared/channels.mts';
import { accounts } from './auth.mts';
import { digest, migrate, transaction } from './database.mts';
import { notifyDecision, notifyProgress } from './notifications.mts';
import {
  loadPrivate,
  removePrivate,
  savePrivate,
} from './connection-store.mts';
import { RateLimited, type sendChannel } from './channel-adapters.mts';
import { registerChannels, queueChannels } from './channels.mts';

const secret = 'privateExample'.repeat(3);
const original = {
  webhookUrl: [
    'https://discord.com',
    'api',
    'webhooks',
    '2'.repeat(18),
    secret,
  ].join('/'),
};
const draft = {
  provider: 'Discord',
  revision: '0',
  enabled: '1',
  events: '["approved","hold","recovered"]',
  settings: JSON.stringify(original),
};
const target = { provider: 'Discord', revision: '1' };
const retain = { ...draft, ...target, settings: '{}' };
const push = { ...draft, provider: 'Web Push', settings: '{}' };

function temp(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'lidseerr-channel-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
async function fixture(t: TestContext, handler?: typeof sendChannel) {
  const dir = temp(t);
  const folder = join(dir, 'managed-credentials');
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  migrate(db, true);
  db.exec(`INSERT INTO users VALUES(1,'listener','hash','listener',1),(2,'moderator','hash','moderator',1),(3,'administrator','hash','admin',1);
  INSERT INTO album_snapshots VALUES(1,'11111111-1111-1111-1111-111111111111','22222222-2222-2222-2222-222222222222',17,'Test artist','Test album',0);
  INSERT INTO requests(id,releaseGroup,snapshotId,owner,created,decision,processing)
    SELECT 1,releaseGroup,id,1,0,'approved','waiting' FROM album_snapshots;
  UPDATE notification_settings SET grace=0;`);
  for (const id of [1, 2, 3])
    db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(
      digest('login-' + id),
      id,
      Date.now(),
      Date.now(),
    );
  const sent: Parameters<typeof sendChannel>[] = [];
  const worker = async () => {
    const app = Fastify();
    t.after(async () => {
      await app.close();
    });
    await app.register(cookie);
    await app.register(rateLimit, { global: false });
    const { tick } = registerChannels(
      app,
      db,
      accounts(app, db, false),
      dir,
      async (event) => {
        sent.push(['Web Push', {}, event]);
      },
      async (...args) => {
        sent.push(args);
        await handler?.(...args);
      },
    );
    await app.ready();
    async function request(
      action = '',
      payload?: Record<string, string>,
      status = 200,
      id = 3,
      csrf = true,
    ): Promise<ChannelState> {
      const raw = 'login-' + id;
      const reply = await app.inject({
        method: payload ? 'POST' : 'GET',
        url: '/api/v1/channels' + action,
        headers: {
          cookie: 'lidseerr-dev=' + raw,
          'x-csrf-token': csrf ? digest('csrf:' + raw) : 'bad',
        },
        payload,
      });
      assert.equal(reply.statusCode, status, reply.body);
      assert.ok(
        !reply.body.includes(secret) &&
          !reply.body.includes(dir) &&
          !reply.body.includes('credential'),
      );
      return reply.json();
    }
    return { tick, request };
  };
  const one = (sql = 'SELECT * FROM channel_delivery') =>
    db.prepare(sql).get()!;
  const approve = () =>
    transaction(db, () => notifyDecision(db, 1, 'approved', 1));
  const hold = () =>
    transaction(db, () => notifyProgress(db, 1, 'hold', 2, 'private-episode'));
  const finish = () =>
    transaction(db, () =>
      notifyProgress(db, 1, 'finished', 3, 'private-episode'),
    );
  return {
    db,
    dir,
    folder,
    worker,
    sent,
    one,
    approve,
    hold,
    finish,
    ...(await worker()),
  };
}

test('metadata needs admin access, mutations also require fresh sign-in and CSRF', async (t) => {
  const { db, request, sent } = await fixture(t);
  await request('', undefined, 401, 4);
  for (const id of [1, 2]) {
    await request('', undefined, 403, id);
    await request('/save', draft, 403, id);
    await request('/test', target, 403, id);
  }
  const state = await request();
  assert.deepEqual(
    state.channels.map((row) => row.provider),
    providers,
  );
  assert.ok(
    state.channels.every((c) => !c.enabled && !c.configured && !c.revision),
  );
  await request('/save', draft, 403, 3, false);
  db.exec('UPDATE sessions SET created=created-300001');
  await request();
  await request('/save', draft, 403);
  await request('/test', target, 403);
  assert.deepEqual(sent, []);
});

test('rejects unrecognized settings, invalid events and arbitrary test destinations', async (t) => {
  const { request, sent } = await fixture(t);
  for (const change of [
    { provider: 'test' },
    { enabled: 'yes' },
    { events: '[]' },
    { events: '["test"]' },
    { events: '["hold","hold"]' },
    { settings: '[]' },
    { settings: '{}' },
    { settings: '{"webhookUrl":2}' },
    { settings: '{"__proto__":"bad"}' },
    { settings: secret },
    { settings: JSON.stringify({ webhookUrl: 'https://127.0.0.1/' + secret }) },
    { settings: ' '.repeat(8192) + '{}' },
    { provider: 'Web Push' },
    { extra: secret },
  ] as Record<string, string>[])
    await request('/save', { ...draft, ...change }, 400);
  await request('/test', { ...target, settings: draft.settings }, 400);
  await request('/test', { ...target, revision: '0' }, 409);
  assert.deepEqual(sent, []);
});

test('only stored credentials can be tested, including disabled channels, and storage is bound to the provider', async (t) => {
  const { db, dir, folder, request, sent, one } = await fixture(t);
  const state = await request('/save', {
    ...draft,
    enabled: '0',
    events: '[]',
  });
  assert.deepEqual(
    state.channels.find((c) => c.provider === 'Discord'),
    {
      ...target,
      revision: 1,
      configured: true,
      enabled: false,
      events: [],
      queued: 0,
      sent: 0,
      uncertain: 0,
      failed: 0,
    },
  );
  const row = one('SELECT * FROM channels');
  assert.ok(!JSON.stringify(state).includes(String(row.credential)));
  const file = join(folder, readdirSync(folder)[0]);
  assert.equal(statSync(folder).mode & 0o777, 0o700);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.throws(() =>
    loadPrivate(dir, 'channel:Slack', String(row.credential)),
  );
  await request('/save', draft, 409);
  await request('/test', target);
  await request('/save', retain);
  await request('/test', target, 409);
  await request('/test', { ...target, revision: '2' });
  assert.deepEqual(sent, [
    ['Discord', original, 'test'],
    ['Discord', original, 'test'],
  ]);
  for (const table of ['events', 'channels'])
    assert.ok(
      !JSON.stringify(db.prepare('SELECT * FROM ' + table).all()).includes(
        secret,
      ),
    );
  assert.equal(
    one(
      "SELECT count(*) n FROM events WHERE action='channel.test' AND outcome='success' AND key='Discord' AND actor='administrator'",
    ).n,
    2,
  );
});

test('save failure rolls back staged settings and cancellation, replacement deletes only the superseded file', async (t) => {
  const { db, folder, approve, request, one } = await fixture(t);
  await request('/save', draft);
  approve();
  const before = readdirSync(folder);
  const replacement = {
    ...retain,
    settings: JSON.stringify({ webhookUrl: original.webhookUrl + 'b' }),
  };
  db.exec(
    "CREATE TRIGGER test_abort BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT,'private failure');END",
  );
  await request('/save', replacement, 503);
  assert.deepEqual(readdirSync(folder), before);
  assert.equal(one().state, 'queued');
  assert.equal(one('SELECT revision FROM channels').revision, 1);
  db.exec('DROP TRIGGER test_abort');
  await request('/save', replacement);
  assert.equal(one().state, 'cancelled');
  assert.notDeepEqual(readdirSync(folder), before);
  assert.equal(readdirSync(folder).length, 1);
});

test('published subscriptions are deduplicated, tracked independently and cancelled on closure or disable', async (t) => {
  const { db, request, approve, hold, finish, tick, sent } = await fixture(t);
  await request('/save', draft);
  await request('/save', { ...push, events: '["hold","recovered"]' });
  approve();
  approve();
  queueChannels(db, 1, 'approved', 1);
  await tick(1);
  hold();
  hold();
  await request('/save', { ...retain, enabled: '0' });
  finish();
  finish();
  await tick(3);
  await tick(4);
  assert.deepEqual(sent, [
    ['Discord', original, 'approved'],
    ['Web Push', {}, 'recovered'],
  ]);
  const channels = (await request()).channels.filter((c) => c.configured);
  assert.ok(channels.every((c) => c.sent === 1 && c.queued === 0));
  const cancelled = db
    .prepare("SELECT * FROM channel_delivery WHERE state='cancelled'")
    .all();
  assert.equal(cancelled.length, 2);
  await request('/test', { provider: 'Web Push', revision: '1' });
  assert.deepEqual(sent.at(-1), ['Web Push', {}, 'test']);
});

test('only confirmed rate limits retry, using persisted delays and at most five attempts', async (t) => {
  const { request, approve, worker, tick, sent, one } = await fixture(
    t,
    async () => {
      throw new RateLimited('12');
    },
  );
  await request('/save', draft);
  approve();
  await tick(1);
  assert.equal(one().due, 12001);
  const next = await worker();
  await next.tick(12000);
  assert.equal(sent.length, 1);
  for (let n = 0; n < 5; n++) await next.tick(Number(one().due));
  assert.equal(sent.length, 5);
  assert.equal(one().state, 'failed');
  assert.equal(
    (await request()).channels.find((c) => c.provider === 'Discord')?.failed,
    1,
  );
});

test('ambiguous delivery and interrupted dispatch remain quarantined across restarts', async (t) => {
  const { db, request, approve, hold, tick, sent, worker } = await fixture(
    t,
    async () => {
      throw Error(secret);
    },
  );
  await request('/save', draft);
  await request('/test', target, 502);
  approve();
  await tick(1);
  hold();
  db.exec("UPDATE channel_delivery SET state='sending' WHERE state='queued'");
  const restart = await worker();
  await restart.tick(100);
  assert.equal(sent.length, 2);
  assert.equal(
    (await restart.request()).channels.find((c) => c.provider === 'Discord')
      ?.uncertain,
    2,
  );
  assert.ok(
    !JSON.stringify(db.prepare('SELECT * FROM events').all()).includes(secret),
  );
});

test('rotation during delivery prevents late responses from scheduling another attempt', async (t) => {
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { request, approve, tick, sent, one } = await fixture(t, async () => {
    await waiting;
    throw new RateLimited();
  });
  await request('/save', draft);
  approve();
  const delivery = tick(1);
  await tick(1);
  await request('/save', { ...retain, enabled: '0' });
  release();
  await delivery;
  await tick(100000);
  assert.equal(one().state, 'uncertain');
  assert.equal(sent.length, 1);
});

test('revoking a session during a manual test blocks the result', async (t) => {
  const { request, db } = await fixture(t, async () => {
    db.exec('DELETE FROM sessions');
  });
  await request('/save', draft);
  await request('/test', target, 401);
});

test('credential symlink substitution blocks dispatch and still permits disabling', async (t) => {
  const { folder, request, approve, tick, one, sent } = await fixture(t);
  await request('/save', draft);
  approve();
  const file = join(folder, readdirSync(folder)[0]);
  renameSync(file, file + '.moved');
  symlinkSync(file + '.moved', file);
  await request('/test', target, 503);
  await tick(1);
  assert.equal(one().state, 'failed');
  await request('/save', { ...retain, enabled: '0' });
  assert.equal(sent.length, 0);
});

test('private records support isolated rollback and cleanup for other namespaces', (t) => {
  const dir = temp(t);
  const record = savePrivate(dir, 'push:admin', 'test');
  record.committed();
  const replacement = savePrivate(
    dir,
    'push:admin',
    'replacement',
    record.credential,
  );
  replacement.rollback();
  assert.throws(() => loadPrivate(dir, 'push:admin', replacement.credential));
  assert.throws(() => removePrivate(dir, 'push:listener', record.credential));
  const cleanup = removePrivate(dir, 'push:admin', record.credential);
  assert.equal(loadPrivate(dir, 'push:admin', record.credential), 'test');
  cleanup();
  assert.throws(() => loadPrivate(dir, 'push:admin', record.credential));
});
