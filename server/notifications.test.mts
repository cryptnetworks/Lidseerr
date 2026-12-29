import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  chmodSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import { accounts } from './auth.mts';
import { digest, migrate, transaction } from './database.mts';
import {
  deliverNotification,
  loadWebhook,
  notifyDecision,
  notifyProgress,
  registerNotifications,
} from './notifications.mts';
import type { Inbox } from '../shared/contracts.mts';

const token = 'A'.repeat(44);
const url = [
  'https://discord.com',
  'api',
  'webhooks',
  '2'.repeat(18),
  token,
].join('/');
const key = 'private-hold-key';
const enable = { enabled: '1', grace: '0' };
const minute = 60000;
const ok = async () => new Response(null, { status: 204 });
const limited = async () => new Response(null, { status: 429 });

function temp(t: TestContext) {
  const path = mkdtempSync(join(tmpdir(), 'lidseerr-notices-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return join(path, 'storage');
}

function fixture(t: TestContext, file = ':memory:') {
  const db = new DatabaseSync(file);
  migrate(db, 'setup');
  if (!db.prepare('SELECT 1 FROM users').get()) {
    db.exec(`INSERT INTO users VALUES(1,'private-owner','hash','listener',1),
      (2,'private-follower','hash','listener',1),(3,'private-staff','hash','moderator',1),
      (4,'private-admin','hash','admin',1),(5,'inactive','hash','listener',0);
      INSERT INTO album_snapshots VALUES(1,'11111111-1111-1111-1111-111111111111',
      '22222222-2222-2222-2222-222222222222',17,'Test artist','Test album',0);
      INSERT INTO requests(id,releaseGroup,snapshotId,owner,created,decision,processing)
      SELECT 1,releaseGroup,id,1,0,'approved','waiting' FROM album_snapshots;
      INSERT INTO followers VALUES(1,2,0),(1,5,0);
      INSERT INTO jobs(kind,requestId,generation,due,state) VALUES('submit',1,1,0,'complete');`);
    for (const id of [1, 2, 3, 4, 5])
      db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(
        digest('login-' + id),
        id,
        Date.now(),
        Date.now(),
      );
  }
  t.after(() => {
    if (db.isOpen) db.close();
  });
  const one = (sql: string) => db.prepare(sql).get()!;
  const hold = (now = 0) =>
    transaction(db, () => notifyProgress(db, 1, 'hold', now, key));
  const finish = (now: number, episode?: string) =>
    transaction(db, () => notifyProgress(db, 1, 'finished', now, episode));
  const approve = () =>
    transaction(db, () => notifyDecision(db, 1, 'approved', 1));
  const deliver = (now: number, send: typeof fetch = ok) =>
    deliverNotification(db, url, send, () => now);
  return { db, one, hold, finish, approve, deliver };
}

async function routes(t: TestContext, db: DatabaseSync, hook?: string) {
  const app = Fastify();
  t.after(async () => {
    await app.close();
  });
  await app.register(cookie);
  await app.register(rateLimit, { global: false });
  const authorize = accounts(app, db, false);
  registerNotifications(app, db, authorize, hook, ok);
  await app.ready();
  async function call(
    id: number,
    action = '',
    payload?: Record<string, string>,
    status = 200,
    csrf = true,
  ) {
    const raw = 'login-' + id;
    const reply = await app.inject({
      method: payload ? 'POST' : 'GET',
      url: '/api/v1/notifications' + (action ? '/' + action : ''),
      headers: {
        cookie: 'lidseerr-dev=' + raw,
        'x-csrf-token': csrf ? digest('csrf:' + raw) : 'wrong',
      },
      payload,
    });
    assert.equal(reply.statusCode, status, reply.body);
    assert.ok(!reply.body.includes(token));
    return reply.json();
  }
  const inbox = (id: number): Promise<Inbox> => call(id);
  return { call, inbox, app };
}

test('notifications commit with the request, deduplicate, and only expose each current member’s notices', async (t) => {
  const { db, approve, finish, one } = fixture(t);
  const { call, inbox } = await routes(t, db);
  assert.throws(() =>
    transaction(db, () => {
      notifyDecision(db, 1, 'declined', 1);
      throw Error('decision failed');
    }),
  );
  assert.equal(one('SELECT count(*) AS n FROM notification_events').n, 0);
  approve();
  approve();
  const owner = await inbox(1),
    follower = await inbox(2);
  assert.equal(owner.unread, 1);
  assert.equal(follower.unread, 1);
  assert.deepEqual(owner.items[0], {
    id: owner.items[0].id,
    title: 'Test album',
    artist: 'Test artist',
    event: 'approved',
    time: 1,
    read: false,
  });
  assert.deepEqual(await inbox(3), { unread: 0, items: [] });
  assert.deepEqual(await inbox(4), { unread: 0, items: [] });
  await call(0, '', undefined, 401);
  await call(5, '', undefined, 401);
  assert.equal(one('SELECT count(*) AS n FROM notification_inbox').n, 2);
  const mine = { id: String(owner.items[0].id) };
  await call(2, 'read', mine, 404);
  await call(1, 'read', mine, 403, false);
  await call(1, 'read', { ...mine, userId: '2' }, 400);
  assert.equal((await call(1, 'read', mine)).unread, 0);
  assert.equal((await inbox(2)).unread, 1);
  db.exec('DELETE FROM followers WHERE userId=2');
  finish(2);
  finish(3, key);
  assert.deepEqual(await inbox(2), { unread: 0, items: [] });
  assert.deepEqual(
    (await inbox(1)).items.map((item) => item.event),
    ['finished', 'approved'],
  );
  assert.equal((await call(1, 'read', { id: 'all' })).unread, 0);
  assert.equal(one('SELECT count(*) AS n FROM discord_delivery').n, 0);
});

test('declines reach the owner and current followers without private audit details', async (t) => {
  const { db } = fixture(t);
  const { inbox } = await routes(t, db);
  transaction(db, () => {
    db.exec("UPDATE requests SET processing=NULL,decision='declined'");
    notifyDecision(db, 1, 'declined', 4);
  });
  for (const id of [1, 2]) {
    const notices = await inbox(id);
    assert.equal(notices.items[0].event, 'declined');
    assert.doesNotMatch(
      JSON.stringify(notices),
      /private|11111111|22222222|group|requestId|userId/,
    );
  }
});

test('webhook accepts only canonical operator-owned HTTPS credentials and never echoes a secret', (t) => {
  const file = temp(t);
  writeFileSync(file, url, { mode: 0o600 });
  assert.equal(loadWebhook(file), url);
  chmodSync(file, 0o644);
  assert.throws(() => loadWebhook(file), /owner-only/);
  chmodSync(file, 0o600);
  symlinkSync(file, file + '.link');
  assert.throws(() => loadWebhook(file + '.link'), /owner-only/);
  for (const bad of [
    url.replace('https:', 'http:'),
    url.replace('.com', '.com.example'),
    url.replace('.com', '.com:443'),
    url.replace('discord.com', 'user@discord.com'),
    url + '?wait=true',
    url + '#secret',
    url.replace('/api/', '/changed/../api/'),
    url.replace(token, 'short'),
    url.replace(token, '%2f' + token),
    url.replace('discord.com', '127.0.0.1'),
    url.replace('discord.com', 'discord.com@localhost'),
  ]) {
    writeFileSync(file, bad);
    assert.throws(() => loadWebhook(file), {
      message: 'Check the owner-only Discord webhook file.',
    });
  }
});

test('private staff alerts default off and require a pinned file plus a recent administrator session', async (t) => {
  const { db, hold, one } = fixture(t);
  const unconfigured = await routes(t, db);
  await unconfigured.call(4, 'settings', enable, 409);
  await unconfigured.app.close();
  const { call } = await routes(t, db, url);
  assert.deepEqual(await call(4, 'settings'), {
    configured: true,
    enabled: false,
    grace: 15,
    queued: 0,
    failed: 0,
    uncertain: 0,
  });
  await call(1, 'settings', undefined, 403);
  await call(3, 'settings', enable, 403);
  await call(4, 'settings', enable, 403, false);
  await call(4, 'settings', { ...enable, url }, 400);
  for (const grace of ['-1', '1.5', '1441', '1e3', ''])
    await call(4, 'settings', { ...enable, grace }, 400);
  db.exec('UPDATE sessions SET created=created-301000 WHERE userId=4');
  await call(4, 'settings', enable, 403);
  db.exec('UPDATE sessions SET created=created+301000 WHERE userId=4');
  hold();
  hold(15 * minute);
  assert.equal(one('SELECT count(*) AS n FROM discord_delivery').n, 0);
  assert.equal((await call(4, 'settings', enable)).enabled, true);
  hold(16 * minute);
  assert.equal(one('SELECT count(*) AS n FROM discord_delivery').n, 0);
  assert.ok(
    !JSON.stringify(db.prepare('SELECT * FROM events').all()).includes(token),
  );
  assert.equal(
    one('SELECT webhook FROM notification_settings').webhook,
    digest(url),
  );
});

test('grace requires another confirmed observation, survives restart and emits one anonymous alert and one verified recovery', async (t) => {
  const file = temp(t);
  const first = fixture(t, file);
  const initial = await routes(t, first.db, url);
  await initial.call(4, 'settings', { ...enable, grace: '5' });
  first.hold(1);
  first.hold(5 * minute);
  assert.equal(await first.deliver(5 * minute + 10), 'idle');
  assert.equal((await initial.inbox(1)).unread, 0);
  await initial.app.close();
  first.db.close();
  const after = fixture(t, file);
  const session = await routes(t, after.db, url);
  const sends: { url: string; options?: RequestInit }[] = [];
  const send: typeof fetch = async (target, options) => {
    assert.equal(after.db.isTransaction, false);
    sends.push({ url: String(target), options });
    return ok();
  };
  after.hold(5 * minute + 1);
  after.hold(6 * minute);
  assert.equal((await session.call(4, 'settings')).queued, 1);
  assert.equal(await after.deliver(6 * minute, send), 'sent');
  after.hold(7 * minute);
  assert.equal(await after.deliver(7 * minute, send), 'idle');
  await session.app.close();
  after.db.close();
  const latest = fixture(t, file);
  const current = await routes(t, latest.db, url);
  latest.hold(8 * minute);
  assert.equal(await latest.deliver(8 * minute, send), 'idle');
  latest.finish(9 * minute, key);
  latest.finish(10 * minute, key);
  latest.hold(11 * minute);
  assert.equal(await latest.deliver(11 * minute, ok), 'sent');
  assert.equal(await latest.deliver(12 * minute, ok), 'idle');
  assert.equal(
    latest.one("SELECT count(*) AS n FROM discord_delivery WHERE state='sent'")
      .n,
    2,
  );
  assert.equal(sends.length, 1);
  const request = sends[0];
  assert.equal(request.url, url);
  assert.equal(request.options?.method, 'POST');
  assert.equal(request.options?.redirect, 'error');
  const payload = JSON.parse(String(request.options?.body));
  assert.deepEqual(payload.allowed_mentions, { parse: [] });
  assert.doesNotMatch(
    JSON.stringify(payload),
    /private|Test album|Test artist|https:|@|11111111|22222222|requestId|userId/,
  );
  for (const id of [1, 2]) {
    const inbox = await current.inbox(id);
    assert.deepEqual(
      inbox.items.map((item) => item.event),
      ['recovered', 'hold'],
    );
    assert.doesNotMatch(
      JSON.stringify(inbox),
      /private|holdKey|requestId|userId/,
    );
  }
  assert.equal(latest.one('SELECT count(*) AS n FROM jobs').n, 1);
});

test('short holds and resolved but undelivered alerts produce no staff traffic', async (t) => {
  for (const long of [false, true]) {
    const { db, hold, finish, deliver, one } = fixture(t);
    const { call, inbox } = await routes(t, db, url);
    await call(4, 'settings', { ...enable, grace: '1' });
    hold();
    if (long) hold(minute);
    finish(long ? minute + 1 : 1, key);
    hold(minute * 2);
    assert.equal(await deliver(minute * 3), 'idle');
    assert.equal(
      one("SELECT count(*) AS n FROM discord_delivery WHERE state='sent'").n,
      0,
    );
    assert.equal((await inbox(1)).items[0].event, 'recovered');
  }
});

test('rate limiting backs off and stops after five attempts independently of a completed Lidarr job', async (t) => {
  const { db, one, hold, deliver } = fixture(t);
  const { call } = await routes(t, db, url);
  await call(4, 'settings', enable);
  const original = db.prepare('SELECT * FROM jobs').all();
  hold();
  let time = 0;
  for (const delay of [5, 10, 20, 40]) {
    assert.equal(await deliver(time, limited), 'queued');
    time += delay * 1000;
    assert.equal(await deliver(time - 1), 'idle');
  }
  assert.equal(await deliver(time, limited), 'failed');
  assert.equal(await deliver(time + 100000), 'idle');
  assert.equal(one('SELECT attempts FROM discord_delivery').attempts, 5);
  assert.equal((await call(4, 'settings')).failed, 1);
  assert.deepEqual(db.prepare('SELECT * FROM jobs').all(), original);
  assert.equal(one('SELECT processing FROM requests').processing, 'waiting');
});

test('explicit Retry-After persists and disabling or replacing a webhook cancels pending delivery', async (t) => {
  for (const rotate of [false, true]) {
    const { db, one, hold, deliver } = fixture(t);
    const { call, app } = await routes(t, db, url);
    await call(4, 'settings', enable);
    hold();
    await deliver(
      0,
      async () =>
        new Response(null, { status: 429, headers: { 'Retry-After': '80' } }),
    );
    assert.equal(one('SELECT due FROM discord_delivery').due, 80000);
    assert.equal(await deliver(79999), 'idle');
    if (rotate) {
      await app.close();
      const replacement = await routes(
        t,
        db,
        url.replace(token, 'B'.repeat(48)),
      );
      assert.equal((await replacement.call(4, 'settings')).enabled, false);
    } else {
      await call(4, 'settings', { enabled: '0', grace: '15' });
      await call(4, 'settings', enable);
    }
    hold(90000);
    assert.equal(await deliver(90000), 'idle');
    assert.equal(one('SELECT state FROM discord_delivery').state, 'cancelled');
  }
});

test('network ambiguity, server failures and interrupted sends are quarantined across restart', async (t) => {
  for (const mode of ['network', 'server', 'interrupted']) {
    const { db, one, hold, deliver } = fixture(t);
    const { app, call } = await routes(t, db, url);
    await call(4, 'settings', enable);
    hold();
    if (mode === 'interrupted')
      db.exec("UPDATE discord_delivery SET state='sending',attempts=1");
    else
      assert.equal(
        await deliver(0, async () => {
          if (mode === 'network') throw Error('private failure ' + url);
          return new Response('private failure ' + url, { status: 503 });
        }),
        'uncertain',
      );
    await app.close();
    const restarted = await routes(t, db, url);
    assert.equal((await restarted.call(4, 'settings')).uncertain, 1);
    assert.equal(await deliver(minute), 'idle');
    assert.equal(one('SELECT attempts FROM discord_delivery').attempts, 1);
    assert.doesNotMatch(
      JSON.stringify(db.prepare('SELECT * FROM discord_delivery').all()),
      /private failure|discord\.com/,
    );
  }
});
