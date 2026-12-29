import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import { accounts } from './auth.mts';
import { digest, migrate } from './database.mts';
import { registerRequests } from './requests.mts';

const policy = 'member/policy';
const listener = {
  id: '1',
  role: 'listener',
  enabled: '1',
  automatic: '0',
  limit: 'inherit',
  revision: '0',
};
const trusted = { ...listener, automatic: '1', limit: '1' };
const release = (number: number) => ({
  source: 'Lidarr',
  id: String(number),
  artist: 'c40572bd-f07d-4c76-821a-c1c4160a412b',
  group: '013e2ae3-f47d-4d8b-8af1-393d71907d6' + number,
  follow: '',
});

async function fixture(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  migrate(db, 'setup');
  db.exec(`INSERT INTO users VALUES
    (1,'alex','hash','listener',1),(2,'chris','hash','listener',1),
    (3,'staff','hash','moderator',1),(4,'owner','hash','admin',1)`);
  const signIn = (id: number, age = 0, raw = 'login-' + id) =>
    db
      .prepare('INSERT OR REPLACE INTO sessions VALUES (?,?,?,?)')
      .run(digest(raw), id, Date.now() - age, Date.now());
  for (const id of [1, 2, 3, 4]) signIn(id);
  const app = Fastify();
  t.after(async () => {
    await app.close();
    db.close();
  });
  await app.register(cookie);
  await app.register(rateLimit, { global: false });
  const authorize = accounts(app, db, false);
  const services: Parameters<typeof registerRequests>[3] = {
    enabled: false,
    config: () => ({ scope: 'fixture', revision: 1 }),
    resolve: (item) => ({
      kind: 'album',
      type: 'Album',
      title: 'Example',
      artist: 'Artist',
      id: item.id,
      mbid: item.group,
      artistMbid: item.artist,
    }),
    verify: async () => ({
      state: 'missing',
      profile: 'allowed',
      tracks: [],
      observedAt: Date.now(),
    }),
  };
  registerRequests(app, db, authorize, services);
  await app.ready();
  async function call(
    id: number,
    route: string,
    payload?: Record<string, string>,
    status = 200,
    csrf = true,
  ) {
    const raw = 'login-' + id;
    const response = await app.inject({
      method: payload ? 'POST' : 'GET',
      url: '/api/v1/' + route,
      payload,
      headers: {
        cookie: 'lidseerr-dev=' + raw,
        'x-csrf-token': csrf ? digest('csrf:' + raw) : 'invalid',
      },
    });
    assert.equal(response.statusCode, status, route + ' ' + response.body);
    return response.json();
  }
  return { db, call, signIn, services };
}

test('trusted listeners receive only the explicit grant and rolling limit', async (t) => {
  const { db, call, signIn } = await fixture(t);
  signIn(1, 0, 'second-device');
  await call(4, 'requests/quota', { limit: '0' });
  const access = await call(4, 'access');
  assert.equal(access.limit, 0);
  assert.deepEqual(access.members[0], {
    id: 1,
    username: 'alex',
    role: 'listener',
    enabled: 1,
    limit: 'inherit',
    automatic: false,
    revision: 0,
  });
  await call(4, policy, trusted);
  assert.equal(
    db.prepare('SELECT 1 FROM sessions WHERE userId=1').get(),
    undefined,
  );
  await call(1, 'requests', undefined, 401);
  signIn(1);
  assert.equal((await call(1, 'session')).user.role, 'listener');
  for (const route of [
    'access',
    'requests/review',
    'requests/delivery',
    'requests/policy',
  ])
    await call(1, route, undefined, 403);
  await call(1, policy, { ...listener, id: '2' }, 403);
  const result = await call(1, 'requests/create', release(1));
  assert.equal(result.active.decision, 'approved');
  assert.deepEqual(result.quota, { limit: 1, remaining: 0, automatic: true });
  await call(1, 'requests/create', release(2), 429);
  await call(2, 'requests/create', release(2), 429);
  const follow = await call(2, 'requests/create', {
    ...release(1),
    follow: '1',
  });
  assert.equal(follow.active.relation, 'following');
  db.prepare('UPDATE requests SET created=?').run(
    Date.now() - 7 * 86400000 - 1,
  );
  assert.equal((await call(1, 'requests')).quota.remaining, 1);
  assert.equal(
    (await call(1, 'requests/create', release(2))).active.decision,
    'approved',
  );
});

test('explicit unlimited, zero and inherited limits stay distinct and count prior requests', async (t) => {
  const { call, signIn } = await fixture(t);
  await call(4, 'requests/quota', { limit: '0' });
  await call(4, policy, { ...listener, limit: 'unlimited' });
  signIn(1);
  assert.equal((await call(4, 'access')).members[0].limit, null);
  const first = await call(1, 'requests/create', release(1));
  assert.deepEqual(first.quota, {
    limit: null,
    remaining: null,
    automatic: false,
  });
  await call(1, 'requests/withdraw', { id: '1' });
  await call(4, policy, { ...listener, revision: '1', limit: '0' });
  await call(1, 'requests', undefined, 401);
  signIn(1);
  await call(4, 'requests/quota', { limit: '2' });
  await call(1, 'requests/create', release(2), 429);
  await call(4, policy, { ...listener, revision: '2' });
  signIn(1);
  assert.deepEqual((await call(1, 'requests')).quota, {
    limit: 2,
    remaining: 1,
    automatic: false,
  });
  await call(4, 'requests/quota', { limit: '' });
  assert.equal((await call(1, 'requests')).quota.limit, null);
  await call(4, policy, { ...listener, revision: '3', limit: '1000' });
  const records = await call(4, 'access');
  assert.equal(records.members[0].limit, 1000);
  assert.equal(records.members[1].limit, 'inherit');
});

test('policy requires recent admin and CSRF, exact fields, current revision and non-self target', async (t) => {
  const { db, call, signIn } = await fixture(t);
  await call(3, policy, trusted, 403);
  await call(4, policy, trusted, 403, false);
  signIn(4, 301000);
  await call(4, policy, trusted, 403);
  signIn(4);
  for (const id of ['0', '01', '4', '7', '9007199254740992'])
    await call(4, policy, { ...trusted, id }, 403);
  for (const limit of ['', '-1', '1001', '01', '1.5', '1e2', ' 1', 'null'])
    await call(4, policy, { ...trusted, limit }, 400);
  await call(4, policy, { ...trusted, role: 'trusted' }, 403);
  await call(4, policy, { ...trusted, enabled: 'true' }, 403);
  await call(4, policy, { ...trusted, automatic: 'yes' }, 400);
  await call(4, policy, { ...trusted, staff: '1' }, 400);
  await call(4, policy, { ...trusted, enabled: '0' }, 400);
  assert.equal(db.prepare('SELECT 1 FROM member_policy').get(), undefined);
  await call(4, 'requests/auto', { userId: '1', enabled: '1' });
  await call(4, policy, trusted, 409);
  await call(4, 'member', { id: '1', enabled: '1', role: 'moderator' });
  await call(4, policy, { ...trusted, revision: '1' }, 409);
  const member = (await call(4, 'access')).members[0];
  assert.equal(member.automatic, true);
  assert.equal(member.role, 'moderator');
  assert.equal(member.revision, 2);
});

test('changing a member during verification blocks the in-flight request without charging them', async (t) => {
  const { db, call, services } = await fixture(t);
  const verify = services.verify;
  services.verify = async (item) => {
    await call(4, policy, { ...listener, limit: '0' });
    return verify(item);
  };
  await call(1, 'requests/create', release(1), 401);
  assert.equal(db.prepare('SELECT 1 FROM requests').get(), undefined);
});

test('disabling revokes auto-approval and quarantines open leases without restoration on re-enable', async (t) => {
  const { db, call, signIn } = await fixture(t);
  await call(4, policy, { ...trusted, limit: '3' });
  signIn(1);
  for (const n of [1, 2, 3]) await call(1, 'requests/create', release(n));
  db.exec(`UPDATE jobs SET state='leased', lease='expired', expires=1 WHERE requestId=1;
    UPDATE jobs SET state='leased',lease='live',expires=9000000000000 WHERE requestId=2;
    INSERT INTO request_progress(requestId,attempted,due,failed,state,library)
    VALUES (1,1,2,0,'checking','unknown');`);
  await call(4, policy, {
    ...listener,
    enabled: '0',
    limit: '3',
    revision: '1',
  });
  await call(1, 'requests', undefined, 401);
  await call(4, 'requests/auto', { userId: '1', enabled: '1' }, 403);
  await call(4, policy, { ...trusted, limit: '3', revision: '2' }, 400);
  await call(4, policy, { ...listener, limit: '3', revision: '2' });
  signIn(1);
  const data = await call(1, 'requests');
  assert.deepEqual(data.quota, { limit: 3, remaining: 0, automatic: false });
  for (const item of data.items) {
    assert.equal(item.processing, 'review');
    assert.equal(item.progress.state, 'review');
    assert.equal(item.history.at(-1).action, 'review');
  }
  assert.equal(
    db
      .prepare(
        "SELECT count(*) n FROM jobs WHERE state='review' AND lease IS NULL AND expires IS NULL",
      )
      .get()?.n,
    3,
  );
  assert.equal(
    db
      .prepare(
        "SELECT count(*) n FROM events WHERE action='request-review' AND actor='owner'",
      )
      .get()?.n,
    3,
  );
});

test('demoting an approver revokes invitations and suspends only their queued manual approvals', async (t) => {
  const { db, call, signIn } = await fixture(t);
  await call(4, 'member', { id: '3', role: 'admin', enabled: '1' });
  signIn(3);
  await call(3, 'invite', {});
  for (const id of [1, 2]) {
    await call(id, 'requests/create', release(id));
    await call(id + 2, 'requests/decide', {
      id: String(id),
      decision: 'approved',
      reason: '',
    });
  }
  await call(4, policy, { ...listener, id: '3', revision: '1' });
  assert.equal(
    db.prepare('SELECT 1 FROM invitations WHERE issuer=3').get(),
    undefined,
  );
  assert.deepEqual(
    db
      .prepare('SELECT processing FROM requests ORDER BY id')
      .all()
      .map((row) => row.processing),
    ['review', 'queued'],
  );
  await call(3, 'access', undefined, 401);
  await call(4, 'member', { id: '4', role: 'listener', enabled: '0' }, 403);
});

test('audit failure rolls back grants, limits, sessions and job changes atomically', async (t) => {
  const { db, call, signIn } = await fixture(t);
  await call(4, policy, trusted);
  signIn(1);
  await call(1, 'requests/create', release(1));
  db.exec(`CREATE TRIGGER reject_event BEFORE INSERT ON events WHEN NEW.action='request-review'
    BEGIN SELECT RAISE(ABORT,'test rollback'); END`);
  await call(4, policy, { ...listener, role: 'moderator', revision: '1' }, 500);
  assert.equal((await call(1, 'session')).user.role, 'listener');
  assert.deepEqual((await call(1, 'requests')).quota, {
    limit: 1,
    remaining: 0,
    automatic: true,
  });
  assert.equal(db.prepare('SELECT state FROM jobs').get()?.state, 'queued');
  assert.equal((await call(4, 'access')).members[0].revision, 1);
  db.exec('DROP TRIGGER reject_event');
  await call(4, 'requests/auto', { userId: '1', enabled: '0' });
  await call(4, 'requests/auto', { userId: '1', enabled: '1' });
  assert.equal(db.prepare('SELECT state FROM jobs').get()?.state, 'review');
});
