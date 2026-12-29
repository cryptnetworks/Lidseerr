import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import { accounts, ApiError } from './auth.mts';
import { digest, migrate } from './database.mts';
import { registerRequests } from './requests.mts';
import type {
  AlbumStatus,
  Music,
  RequestList,
  RequestPolicy,
} from '../shared/contracts.mts';

const selection = {
  source: 'Lidarr',
  id: '17',
  artist: 'c40572bd-f07d-4c76-821a-c1c4160a412b',
  group: '013e2ae3-f47d-4d8b-8af1-393d71907d66',
};
const create = { ...selection, follow: '' };
const second = {
  ...create,
  id: '18',
  group: 'c44e91a7-b512-4190-9fee-cb83598790b7',
};
const approve = { id: '1', decision: 'approved', reason: '' };
const decline = {
  id: '1',
  decision: 'declined',
  reason: '  Outside the library scope.  ',
};
const grant = { userId: '1', enabled: '1' };
function evidence(): AlbumStatus {
  return {
    state: 'missing',
    observedAt: Date.now(),
    tracks: [],
    profile: 'allowed',
  };
}

async function fixture(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  migrate(db, true);
  db.exec(`INSERT INTO users VALUES
    (1,'requester-one','hash','listener',1),(2,'follower-two','hash','listener',1),
    (3,'reviewer-three','hash','moderator',1),(4,'admin-four','hash','admin',1)`);
  function login(id: number, age = 0) {
    db.prepare('INSERT OR REPLACE INTO sessions VALUES(?,?,?,?)').run(
      digest('login-' + id),
      id,
      Date.now() - age,
      Date.now(),
    );
  }
  for (const id of [1, 2, 3, 4]) login(id);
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
    config: () => ({ scope: 'private-destination', revision: 1 }),
    resolve(input): Music {
      assert.deepEqual(
        Object.keys(input).sort(),
        Object.keys(selection).sort(),
      );
      if (
        input.source !== 'Lidarr' ||
        input.artist !== selection.artist ||
        ![create, second].some(
          (row) =>
            row.id === input.id && row.group === input.group.toLowerCase(),
        )
      )
        throw new ApiError(404, 'Unknown release.');
      return {
        id: input.id,
        kind: 'album',
        artist: 'Test band',
        mbid: input.group,
        artistMbid: input.artist,
        title: 'Test album',
        type: input.id === '17' ? 'Album' : 'EP',
        localId: input.id,
      };
    },
    verify: async () => evidence(),
  };
  registerRequests(app, db, authorize, services);
  await app.ready();
  async function send(
    id: number,
    action: string,
    payload?: Record<string, string>,
    code: number | number[] = 200,
    csrf = true,
  ) {
    const raw = 'login-' + id;
    const reply = await app.inject({
      method: payload ? 'POST' : 'GET',
      url: '/api/v1/requests' + (action ? '/' + action : ''),
      headers: {
        cookie: 'lidseerr-dev=' + raw,
        'x-csrf-token': csrf ? digest('csrf:' + raw) : 'wrong',
      },
      payload,
    });
    if (Array.isArray(code)) {
      assert.ok(code.includes(reply.statusCode), reply.body);
      return reply.statusCode;
    }
    assert.equal(reply.statusCode, code, action + ' ' + reply.body);
    return reply.json();
  }
  async function list(id: number, action = ''): Promise<RequestList> {
    return send(id, action);
  }
  const one = (sql: string) => db.prepare(sql).get()!;
  return { db, services, send, list, login, one };
}

test('concurrent submissions deduplicate the release group and expose only the caller’s relationship', async (t) => {
  const { send, list, services, one } = await fixture(t);
  await send(4, 'quota', { limit: '1' });
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  services.verify = async () => {
    if (++calls === 2) release();
    await gate;
    return evidence();
  };
  const results = await Promise.all([
    send(1, 'create', create),
    send(2, 'create', { ...create, group: create.group.toUpperCase() }),
  ]);
  assert.equal(calls, 2);
  assert.deepEqual(results.map((r) => r.active.relation).sort(), [
    'following',
    'owner',
  ]);
  assert.equal(one('SELECT count(*) AS n FROM requests').n, 1);
  assert.equal(one('SELECT count(*) AS n FROM album_snapshots').n, 1);
  const owner = Number(one('SELECT owner FROM requests').owner);
  const follower = owner === 1 ? 2 : 1;
  for (const id of [owner, follower]) {
    const repeated = await send(id, 'create', create);
    assert.deepEqual(repeated, results[id - 1]);
    assert.equal(repeated.quota.remaining, id === owner ? 0 : 1);
    const mine = await list(id);
    assert.equal(mine.items.length, 1);
    assert.equal(mine.items[0].canWithdraw, false);
    assert.doesNotMatch(
      JSON.stringify([mine, repeated]),
      /requester-one|follower-two|private-destination|requester"|hash/,
    );
  }
  assert.equal(calls, 2);
  assert.equal(one('SELECT count(*) AS n FROM followers').n, 1);
  assert.equal(one('SELECT count(*) AS n FROM jobs').n, 0);
  assert.deepEqual((await list(3)).items, []);
  assert.equal(
    (await list(3, 'review')).items[0].requester,
    owner === 1 ? 'requester-one' : 'follower-two',
  );
  const outsider = await send(3, 'status', selection);
  assert.deepEqual(outsider.active, {
    id: 1,
    decision: 'pending',
    relation: 'other',
  });
});

test('new requests use the current EP and partial album preferences after verification', async (t) => {
  const { db, services, send, one } = await fixture(t);
  const initial = await send(1, 'status', selection);
  assert.equal(initial.allowEP, true);
  assert.equal(initial.allowPartial, true);
  services.verify = async () => {
    db.exec('UPDATE preferences SET allowEP=0');
    return evidence();
  };
  await send(1, 'create', second, 409);
  assert.equal((await send(1, 'status', selection)).allowEP, false);
  services.verify = async () => {
    db.exec('UPDATE preferences SET allowEP=1,allowPartial=0');
    return { ...evidence(), state: 'partial' };
  };
  await send(1, 'create', create, 409);
  assert.equal(one('SELECT count(*) AS n FROM requests').n, 0);
  assert.equal(one('SELECT count(*) AS n FROM album_snapshots').n, 0);
  assert.equal(one('SELECT count(*) AS n FROM jobs').n, 0);
  services.verify = async () => evidence();
  const saved = await send(1, 'create', create);
  assert.equal(saved.active.relation, 'owner');
  assert.equal(saved.allowPartial, false);
});

test('disabling new partial and EP requests still allows free follows', async (t) => {
  const { db, services, send } = await fixture(t);
  await send(4, 'quota', { limit: '1' });
  services.verify = async () => ({ ...evidence(), state: 'partial' });
  await send(1, 'create', second);
  db.exec('UPDATE preferences SET allowEP=0,allowPartial=0');
  services.verify = async () =>
    assert.fail('Follows must not trigger verification.');
  const follow = await send(2, 'create', { ...second, follow: '1' });
  assert.equal(follow.active.relation, 'following');
  assert.equal(follow.quota.remaining, 1);
  assert.equal(follow.allowEP, false);
  assert.equal(follow.allowPartial, false);
});

test('follow, unfollow and withdrawal respect ownership, stale follow targets and the rolling seven-day limit', async (t) => {
  const { db, send, list, services } = await fixture(t);
  await send(4, 'quota', { limit: '1' });
  await send(1, 'create', create);
  await send(2, 'create', { ...create, follow: '2' }, 409);
  await send(2, 'create', { ...second, follow: '1' }, 409);
  await send(2, 'withdraw', { id: '1' }, 409);
  await send(2, 'create', { ...create, follow: '1' });
  await send(1, 'unfollow', { id: '1' }, 409);
  await send(1, 'withdraw', { id: '1' }, 409);
  await send(2, 'unfollow', { id: '1' });
  assert.deepEqual((await list(2)).items, []);
  assert.equal((await list(1)).items[0].canWithdraw, true);
  await send(1, 'withdraw', { id: '1' });
  assert.deepEqual(
    (await list(1)).items[0].history.map((e) => e.action),
    ['created', 'withdrawn'],
  );
  await send(2, 'create', { ...create, follow: '1' }, 409);
  assert.equal((await list(2)).quota.remaining, 1);
  await send(1, 'create', second, 429);
  db.prepare('UPDATE requests SET created=?').run(Date.now() - 7 * 86400000);
  assert.equal((await list(1)).quota.remaining, 1);
  services.verify = async () => ({ ...evidence(), state: 'partial' });
  await send(1, 'create', second);
  assert.equal((await list(1)).items[0].type, 'EP');
  await send(4, 'quota', { limit: '0' });
  const follow = await send(2, 'create', { ...second, follow: '2' });
  assert.equal(follow.active.relation, 'following');
  assert.equal(follow.quota.remaining, 0);
  await send(2, 'create', create, 429);
});

test('two different requests cannot spend the same final allowance', async (t) => {
  const { send, services, one } = await fixture(t);
  await send(4, 'quota', { limit: '1' });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let calls = 0;
  services.verify = async () => {
    if (++calls === 2) release();
    await gate;
    return evidence();
  };
  const pair = await Promise.all(
    [create, second].map((input) => send(1, 'create', input, [200, 429])),
  );
  assert.deepEqual(pair.sort(), [200, 429]);
  assert.equal(one('SELECT count(*) AS n FROM requests').n, 1);
});

test('server-owned selection and fresh evidence reject spoofed claims, unavailable, imported and excluded albums', async (t) => {
  const { send, services, one } = await fixture(t);
  await send(0, 'create', create, 401);
  await send(1, 'create', create, 403, false);
  await send(1, 'create', { ...create, owner: '4' }, 400);
  await send(1, 'create', { ...create, decision: 'approved' }, 400);
  await send(1, 'create', selection, 400);
  await send(1, 'create', { ...create, artist: 'forged' }, 404);
  await send(1, 'create', { ...create, source: 'Plex' }, 404);
  for (const invalid of [
    { state: 'imported' },
    { state: 'unknown' },
    { profile: 'excluded' },
    { profile: 'unknown' },
    { profile: 'unsupported' },
    { observedAt: undefined },
    { observedAt: 1 },
  ] as Partial<AlbumStatus>[]) {
    services.verify = async () => ({ ...evidence(), ...invalid });
    await send(1, 'create', create, 409);
  }
  services.config = () => undefined;
  assert.equal((await send(1, 'status', selection)).configured, false);
  await send(1, 'create', create, 409);
  const resolve = services.resolve;
  services.resolve = (input) => ({ ...resolve(input), type: 'Single' });
  await send(1, 'create', create, 400);
  assert.equal(one('SELECT count(*) AS n FROM requests').n, 0);
});

test('session, configuration and quota are rechecked after asynchronous eligibility checks', async (t) => {
  const { db, services, send, one } = await fixture(t);
  services.verify = async () => {
    assert.equal(db.isTransaction, false);
    services.config = () => ({ scope: 'private-destination', revision: 2 });
    return evidence();
  };
  await send(1, 'create', create, 409);
  services.verify = async () => {
    await send(4, 'quota', { limit: '0' });
    return evidence();
  };
  await send(1, 'create', create, 429);
  services.verify = async () => {
    await send(4, 'auto', grant);
    return evidence();
  };
  await send(1, 'create', create, 401);
  assert.equal(one('SELECT count(*) AS n FROM requests').n, 0);
});

test('only staff may decide, decline requires a plain public reason, and history retains the charge without identities', async (t) => {
  const { send, list, one } = await fixture(t);
  await send(4, 'quota', { limit: '1' });
  await send(1, 'create', create);
  await send(2, 'create', { ...create, follow: '1' });
  await send(1, 'review', undefined, 403);
  await send(1, 'delivery', undefined, 403);
  assert.deepEqual((await list(3, 'delivery')).items, []);
  await send(1, 'decide', approve, 403);
  await send(3, 'decide', { ...approve, decision: 'withdrawn' }, 400);
  for (const reason of [
    ' ',
    '<a>',
    'https://example.net',
    '/private/music',
    'token: example',
    'private\npath',
    'x'.repeat(241),
  ]) {
    await send(3, 'decide', { ...decline, reason }, 400);
  }
  await send(3, 'decide', decline);
  await send(4, 'decide', approve, 409);
  await send(1, 'withdraw', { id: '1' }, 409);
  await send(1, 'create', second, 429);
  const mine = await list(2);
  assert.deepEqual(
    mine.items[0].history.map(({ action, reason }) => [action, reason]),
    [
      ['created', ''],
      ['declined', 'Outside the library scope.'],
    ],
  );
  assert.doesNotMatch(
    JSON.stringify(mine),
    /requester-one|reviewer-three|private-destination/,
  );
  assert.equal((await list(3, 'review')).items.length, 0);
  assert.equal(
    one("SELECT actor FROM events WHERE action='request-declined'").actor,
    'reviewer-three',
  );
  assert.equal(one('SELECT count(*) AS n FROM jobs').n, 0);
  assert.equal((await send(2, 'create', create)).active.id, 2);
});

test('racing decisions yield one terminal decision, one public outcome and at most one job', async (t) => {
  const { send, list, one } = await fixture(t);
  await send(1, 'create', create);
  const results = await Promise.all([
    send(3, 'decide', approve, [200, 409]),
    send(4, 'decide', decline, [200, 409]),
  ]);
  const approved = results[0] === 200;
  assert.deepEqual(results.sort(), [200, 409]);
  await send(3, 'decide', approve, 409);
  await send(1, 'withdraw', { id: '1' }, 409);
  const item = (await list(1)).items[0];
  assert.equal(item.decision, approved ? 'approved' : 'declined');
  assert.equal(item.history.length, 2);
  assert.equal(item.processing, approved ? 'queued' : null);
  assert.equal(one('SELECT count(*) AS n FROM jobs').n, approved ? 1 : 0);
});

test('manual approval requires an enabled owner, staff membership and the same destination and revision', async (t) => {
  const { send, services, db, one } = await fixture(t);
  await send(1, 'create', create);
  db.exec("UPDATE users SET role='listener' WHERE id=3");
  await send(3, 'decide', approve, 403);
  db.exec('UPDATE users SET enabled=0 WHERE id=1');
  await send(4, 'decide', approve, 409);
  db.exec('UPDATE users SET enabled=1 WHERE id=1');
  const config = services.config;
  services.config = () => undefined;
  await send(4, 'decide', approve, 409);
  services.config = () => ({ scope: 'other', revision: 1 });
  await send(4, 'decide', approve, 409);
  services.config = () => ({ scope: 'private-destination', revision: 2 });
  await send(4, 'decide', approve, 409);
  services.config = config;
  assert.equal(one('SELECT count(*) AS n FROM jobs').n, 0);
  await send(4, 'decide', { ...approve, reason: 'Ready to submit.' });
  await send(4, 'decide', approve, 409);
  assert.deepEqual(
    { ...one('SELECT approvedBy,automatic,reason FROM request_context') },
    {
      approvedBy: 4,
      automatic: 0,
      reason: 'Ready to submit.',
    },
  );
  assert.deepEqual(
    { ...one('SELECT operationKey,state FROM jobs') },
    { operationKey: 'submit:1:1', state: 'queued' },
  );
  assert.equal(
    one("SELECT actor FROM events WHERE action='request-approved'").actor,
    'admin-four',
  );
});

test('policy requires recent administrator access, grants revoke sessions, and automatic approval never bypasses quota', async (t) => {
  const { send, list, login, db, one } = await fixture(t);
  await send(1, 'policy', undefined, 403);
  await send(3, 'policy', undefined, 403);
  await send(3, 'quota', { limit: '42' }, 403);
  await send(3, 'auto', grant, 403);
  login(4, 301000);
  await send(4, 'quota', { limit: '42' }, 403);
  await send(4, 'auto', grant, 403);
  login(4);
  const initial: RequestPolicy = await send(4, 'policy');
  assert.equal(initial.limit, null);
  assert.ok(initial.members.every((member) => !member.automatic));
  for (const limit of ['-1', '1001', ' 1', '0.1', '2e2'])
    await send(4, 'quota', { limit }, 400);
  await send(4, 'auto', { ...grant, enabled: 'yes' }, 400);
  db.exec('UPDATE users SET enabled=0 WHERE id=2');
  await send(4, 'auto', { ...grant, userId: '2' }, 403);
  assert.equal((await send(4, 'quota', { limit: '1000' })).limit, 1000);
  assert.equal((await send(4, 'quota', { limit: '' })).limit, null);
  await send(4, 'quota', { limit: '1' });
  const policy: RequestPolicy = await send(4, 'auto', grant);
  assert.deepEqual(
    policy.members.filter((m) => m.automatic).map((m) => m.id),
    [1],
  );
  await send(1, '', undefined, 401);
  login(1);
  const status = await send(1, 'create', create);
  assert.deepEqual(status.active, {
    id: 1,
    relation: 'owner',
    decision: 'approved',
  });
  assert.deepEqual(status.quota, { limit: 1, remaining: 0, automatic: true });
  assert.equal(status.enabled, false);
  assert.deepEqual(await send(1, 'create', create), status);
  await send(1, 'create', second, 429);
  assert.equal((await list(3, 'review')).items.length, 0);
  assert.equal(one('SELECT count(*) AS n FROM jobs').n, 1);
  assert.deepEqual(
    { ...one('SELECT approvedBy,automatic FROM request_context') },
    { approvedBy: 1, automatic: 1 },
  );
  assert.equal(
    one("SELECT actor FROM events WHERE action='request-auto-approved'").actor,
    'requester-one',
  );
  await send(4, 'auto', { ...grant, enabled: '0' });
  await send(1, '', undefined, 401);
  login(1);
  assert.equal((await list(1)).quota.automatic, false);
  await send(4, 'auto', { ...grant, userId: '4' });
  await send(4, 'policy', undefined, 401);
});

test('failed audits or enqueue conflicts roll back the full workflow', async (t) => {
  const { send, db, one, login } = await fixture(t);
  await send(4, 'auto', grant);
  login(1);
  db.exec(`CREATE TRIGGER break_audit BEFORE INSERT ON events WHEN NEW.action='request-auto-approved'
    BEGIN SELECT RAISE(ABORT,'audit failed'); END`);
  await send(1, 'create', create, 500);
  for (const table of [
    'requests',
    'request_context',
    'album_snapshots',
    'request_history',
    'jobs',
  ])
    assert.equal(one('SELECT count(*) AS n FROM ' + table).n, 0);
  assert.equal(
    one("SELECT count(*) AS n FROM events WHERE action='request-created'").n,
    0,
  );
  db.exec('DROP TRIGGER break_audit');
  await send(2, 'create', create);
  db.exec(
    "INSERT INTO jobs(kind,requestId,generation,due) VALUES('submit',1,1,0)",
  );
  await send(3, 'decide', approve, 409);
  assert.equal(one('SELECT decision FROM requests').decision, 'pending');
  assert.equal(one('SELECT approvedBy FROM request_context').approvedBy, null);
  assert.equal(one('SELECT count(*) AS n FROM request_history').n, 1);
  assert.equal(
    one("SELECT count(*) AS n FROM events WHERE action='request-approved'").n,
    0,
  );
});

test('creation limits are per account and checked before upstream verification', async (t) => {
  const { services, send } = await fixture(t);
  let checks = 0;
  services.verify = async () => {
    checks++;
    return { ...evidence(), state: 'unknown' };
  };
  for (let i = 0; i < 12; i++) await send(1, 'create', create, 409);
  await send(1, 'create', create, 429);
  assert.equal(checks, 12);
  await send(2, 'create', create, 409);
  assert.equal(checks, 13);
});

test('an approved request stays unique until finished and a fresh request requires new evidence', async (t) => {
  const { db, services, send, list, one } = await fixture(t);
  // Administrative roles do not implicitly carry an auto-approval grant.
  const pending = await send(4, 'create', create);
  assert.equal(pending.active.decision, 'pending');
  await send(3, 'decide', approve);
  db.exec("UPDATE requests SET processing='review' WHERE id=1");
  const [held] = (await list(3, 'delivery')).items;
  assert.equal(held.processing, 'review');
  assert.equal(held.requester, 'admin-four');
  const follow = await send(2, 'create', create);
  assert.deepEqual(follow.active, {
    id: 1,
    relation: 'following',
    decision: 'approved',
  });
  assert.equal((await list(2)).items[0].processing, 'review');
  db.exec("UPDATE requests SET processing='finished' WHERE id=1");
  assert.equal((await send(4, 'status', selection)).active, undefined);
  services.verify = async () => ({ ...evidence(), state: 'imported' });
  await send(2, 'create', create, 409);
  services.verify = async () => evidence();
  const repeat = await send(2, 'create', create);
  assert.equal(repeat.active.id, 2);
  assert.equal(repeat.active.decision, 'pending');
  const items = (await list(2)).items;
  assert.deepEqual(
    items.map((item) => item.processing),
    [null, 'finished'],
  );
  assert.equal(one('SELECT count(*) AS n FROM jobs').n, 1);
});
