// Exercise the assembled API without opening a socket or loading integrations.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { digest, migrate, token } from '../server/database.mts';
import { application } from '../server/server.mts';
import type { Read } from '../server/service.mts';
import { previewRead } from './preview-catalog.mts';
import type { Library } from '../server/media.mts';
import type { Card, RequestList } from '../shared/contracts.mts';

const origin = 'https://music.example.test',
  base = 'https://192.168.72.31:8686/';
const privateValue = 'fixture-private-marker';
const [guest, admin, moderator, owner, follower, other] = [0, 1, 2, 3, 4, 5];

async function fixture(t: TestContext, library?: Library, source?: Read) {
  const db = new DatabaseSync(':memory:');
  migrate(db, true);
  db.exec(`INSERT INTO users VALUES
    (1,'test-admin','x','admin',1),(2,'test-moderator','x','moderator',1),
    (3,'test-owner','x','listener',1),(4,'test-follower','x','listener',1),(5,'test-other','x','listener',1);
    UPDATE settings SET adminPending=0,setupComplete=1;
    UPDATE preferences SET cacheImages=1;`);
  const sessions = Array.from({ length: 6 }, () => token());
  for (const id of [admin, moderator, owner, follower, other]) {
    db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(
      digest(sessions[id]),
      id,
      Date.now(),
      Date.now(),
    );
  }
  const app = await application(
    db,
    origin,
    {
      base,
      read:
        source ??
        (async () => {
          throw Error(privateValue);
        }),
    },
    '',
    library ? [library] : [],
  );
  t.after(async () => {
    await app.close();
    db.close();
  });
  async function call(
    user: number,
    route: string,
    payload?: Record<string, string>,
    status = 200,
  ) {
    const raw = sessions[user];
    const reply = await app.inject({
      url: '/api/v1/' + route,
      method: payload ? 'POST' : 'GET',
      payload,
      headers: {
        host: new URL(origin).host,
        origin,
        ...(user
          ? {
              cookie: '__Host-lidseerr=' + raw,
              'x-csrf-token': digest('csrf:' + raw),
            }
          : {}),
      },
    });
    assert.equal(reply.statusCode, status, route);
    assert.equal(reply.headers['cache-control'], 'no-store');
    assert.equal(reply.headers['x-content-type-options'], 'nosniff');
    assert.equal(reply.headers['referrer-policy'], 'no-referrer');
    assert.match(
      String(reply.headers['content-security-policy']),
      /frame-ancestors 'none'/,
    );
    assert(
      !reply.body.includes(raw) && !reply.body.includes(privateValue),
      route,
    );
    return reply;
  }
  return { db, call };
}

function hold(db: DatabaseSync, legacy = false) {
  const card: Card = {
    key: randomUUID(),
    title: 'Deluxe album',
    artist: 'Test artist',
    checked: Date.now(),
    finding: 'missing',
    guidance: 'Check the selected edition.',
    edition: 'deluxe',
    monitored: 'standard',
    expected: 12,
    mapped: 10,
    covered: 8,
  };
  db.prepare('INSERT INTO holds VALUES(?,?,?,?)').run(
    digest(base),
    digest('local'),
    card.key,
    JSON.stringify({
      ...card,
      albumId: 73,
      target: {
        group: 'group',
        release: 'release',
        releaseId: 19,
        ids: [1, 2],
      },
      ...(legacy
        ? {
            requestId: 77,
            stale: true,
            downloadId: privateValue,
            outputPath: '/private/' + privateValue,
            metadata: { token: privateValue },
          }
        : {}),
    }),
  );
  return card;
}

test('import cards return only supported fields, including after restoring older diagnostic records', async (t) => {
  const { db, call } = await fixture(t);
  const card = hold(db, true);
  const operator = (await call(admin, 'holds')).json();
  assert.deepEqual(operator, { configured: true, cards: [card], lidarr: base });
  assert.deepEqual((await call(moderator, 'holds')).json(), {
    configured: true,
    cards: [card],
  });
  await call(owner, 'holds', undefined, 403);
  await call(moderator, 'holds/scan', {}, 403);
  await call(admin, 'holds/scan', {}, 503);
  await call(owner, 'holds/' + card.key, {}, 403);
  await call(guest, 'holds', undefined, 401);
});

test('staff views and prior account reads do not carry into listener requests or notifications', async (t) => {
  const { db, call } = await fixture(t);
  const card = hold(db);
  db.exec(`INSERT INTO album_snapshots VALUES(1,'11111111-1111-1111-1111-111111111111',
    '22222222-2222-2222-2222-222222222222',73,'Test artist','Deluxe album',1);
    INSERT INTO requests SELECT 1,releaseGroup,1,3,1,'approved','review' FROM album_snapshots;
    INSERT INTO request_history VALUES(1,2,'approved','');
    INSERT INTO followers VALUES(1,4,1);
    INSERT INTO notification_events VALUES(1,1,'hold','private-episode',2,3);
    INSERT INTO notification_inbox(userId,eventId) VALUES(3,1),(4,1);`);
  db.prepare("INSERT INTO request_context VALUES(1,?,1,1,0,'','Album')").run(
    digest(base),
  );
  db.prepare(
    "INSERT INTO request_progress VALUES(1,1,1,?,1,'hold','partial',8,12,73,?,?)",
  ).run(Date.now() + 60000, privateValue, card.key);
  assert.deepEqual((await call(moderator, 'holds')).json().cards, [
    { ...card, requestId: 1, stale: true },
  ]);
  const staff: RequestList = (
    await call(moderator, 'requests/delivery')
  ).json();
  assert.equal(staff.items[0].requester, 'test-owner');
  for (const user of [owner, follower]) {
    const mine = await call(user, 'requests');
    const { items }: RequestList = mine.json();
    assert.equal(items[0].relation, user === owner ? 'owner' : 'following');
    assert.equal(items[0].progress?.message, 'Import under review');
    assert.equal(items[0].progress?.expected, undefined);
    assert.equal(items[0].progress?.covered, undefined);
    const inbox = await call(user, 'notifications');
    assert.equal(inbox.json().items.length, 1);
    for (const hidden of [
      base,
      card.key,
      card.guidance,
      'test-owner',
      'test-follower',
      'private-episode',
      '"requester"',
    ]) {
      assert(!mine.body.includes(hidden) && !inbox.body.includes(hidden));
    }
  }
  db.exec('DELETE FROM followers WHERE userId=4');
  for (const route of ['requests', 'notifications']) {
    assert.deepEqual((await call(other, route)).json().items, []);
    assert.deepEqual((await call(follower, route)).json().items, []);
  }
});

test('direct administrative reads enforce the role on each response', async (t) => {
  const { call } = await fixture(t);
  const staff = [
    'holds',
    'requests/review',
    'requests/delivery',
    'integrations',
  ];
  const restricted = [
    'access',
    'channels',
    'events',
    'jobs',
    'metadata',
    'notifications/settings',
    'preferences',
    'requests/policy',
    'setup',
  ];
  for (const path of [...staff, ...restricted]) {
    await call(admin, path);
    await call(moderator, path, undefined, staff.includes(path) ? 200 : 403);
    await call(owner, path, undefined, 403);
    await call(guest, path, undefined, 401);
  }
});

test('shared catalog and cover caches still require an active session after a prior administrator read', async (t) => {
  let browsed = 0,
    loaded = 0;
  const { call, db } = await fixture(t, {
    name: 'Plex',
    async browse() {
      browsed++;
      return [
        {
          title: 'Shared',
          items: [{ id: '9', kind: 'album', title: 'Shared record', art: '9' }],
        },
      ];
    },
    async image() {
      loaded++;
      return Buffer.from([255, 216, 255, 0, 1]);
    },
  });
  const browse = { source: 'Plex', artist: '', query: '' };
  const catalog = await call(admin, 'discover', browse);
  const path = catalog.json().shelves[0].items[0].art.slice('/api/v1/'.length);
  await call(admin, path);
  assert.equal((await call(owner, 'discover', browse)).body, catalog.body);
  await call(owner, path);
  db.exec('DELETE FROM sessions WHERE userId=3');
  for (const user of [guest, owner]) {
    await call(user, 'discover', browse, 401);
    await call(user, path, undefined, 401);
  }
  assert.equal(browsed, 1);
  assert.equal(loaded, 1);
});

function gate() {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { ready, release };
}

test(
  'revocation during a shared read blocks the first caller while a current member can still use the result',
  { timeout: 5000 },
  async (t) => {
    const started = gate(),
      complete = gate(),
      imageStarted = gate(),
      imageComplete = gate();
    const { call, db } = await fixture(t, {
      name: 'Jellyfin',
      async browse() {
        started.release();
        await complete.ready;
        return [
          {
            title: 'Shared',
            items: [
              { kind: 'album', id: '7', title: 'Shared record', art: '7' },
            ],
          },
        ];
      },
      async image() {
        imageStarted.release();
        await imageComplete.ready;
        return Buffer.from([255, 216, 255, 0, 1]);
      },
    });
    const query = { source: 'Jellyfin', artist: '', query: '' };
    const first = call(admin, 'discover', query, 401);
    await started.ready;
    const second = call(owner, 'discover', query);
    db.exec('DELETE FROM sessions WHERE userId=1');
    complete.release();
    const [rejected, permitted] = await Promise.all([first, second]);
    assert(!rejected.body.includes('Shared record'));
    const art = permitted
      .json()
      .shelves[0].items[0].art.slice('/api/v1/'.length);
    const cover = call(moderator, art, undefined, 401);
    await imageStarted.ready;
    db.exec('UPDATE users SET enabled=0 WHERE id=2');
    imageComplete.release();
    assert.match(
      String((await cover).headers['content-type']),
      /application\/json/,
    );
    assert.match(
      String((await call(owner, art)).headers['content-type']),
      /image\/jpeg/,
    );
  },
);

test('idle and absolute session limits are independent around the 30-minute and seven-day cutoffs', async (t) => {
  const { call, db } = await fixture(t);
  await call(owner, 'requests');
  const minute = 60_000,
    week = 7 * 24 * 60 * minute;
  const age = db.prepare(
    'UPDATE sessions SET created=?,active=? WHERE userId=?',
  );
  const now = Date.now();
  age.run(now - week + minute, now - 29 * minute, owner);
  await call(owner, 'requests');
  age.run(now - week, now, owner);
  await call(owner, 'requests', undefined, 401);
  age.run(now - 60 * minute, now - 30 * minute, follower);
  await call(follower, 'requests', undefined, 401);
});

for (const action of ['scan', 'recheck']) {
  test(
    'revocation during an unlinked ' +
      action +
      ' leaves the prior evidence and audit unchanged',
    async (t) => {
      let revokeOn = '',
        revoked = false;
      const { db, call } = await fixture(
        t,
        undefined,
        async (route, params) => {
          const data = await previewRead(route, params);
          if (route === revokeOn) {
            db.prepare('DELETE FROM sessions WHERE userId=?').run(admin);
            revoked = true;
          }
          return data;
        },
      );
      let route = 'holds/scan';
      if (action === 'recheck') {
        const first = (await call(admin, route, {})).json().cards;
        assert.equal(first.length, 1);
        route = 'holds/' + first[0].key;
      }
      const evidence = () => ({
        cards: db.prepare('SELECT key,data FROM holds').all(),
        events: db.prepare('SELECT * FROM events').all(),
      });
      const before = evidence();
      revokeOn = action === 'scan' ? 'queue' : 'manualimport';
      await call(admin, route, {}, 401);
      assert.equal(revoked, true);
      assert.deepEqual(evidence(), before);
    },
  );
}
