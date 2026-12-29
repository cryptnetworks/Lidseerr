import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import Fastify from 'fastify';
import type { Music } from '../shared/contracts.mts';
import { accounts } from './auth.mts';
import { digest, migrate } from './database.mts';
import { registerDiscover } from './discover.mts';
import { registerMetadata } from './metadata.mts';

const group = '11111111-1111-1111-1111-111111111111';
const artist = '22222222-2222-2222-2222-222222222222';
const selection = { source: 'Lidarr', id: '42', group, artist };
const album: Music = {
  kind: 'album',
  id: '42',
  title: 'Local title',
  artist: 'Local artist',
  mbid: group,
  artistMbid: artist,
};
const enable = { revision: '1', album: 'MusicBrainz', artist: 'MusicBrainz' };
const defaults = {
  artist: 'Lidarr',
  album: 'Lidarr',
  revision: 1,
  tested: null,
  available: false,
};
const details = {
  album: 'First released 2020-03-12 · Album · jazz',
  artist: 'Group · Canada · blues',
};
function successful(url: string) {
  const id = new URL(url).pathname.split('/').pop();
  return Response.json(
    url.includes('/artist/')
      ? {
          id,
          name: 'Remote artist',
          type: 'Group',
          area: { name: 'Canada' },
          genres: [{ name: 'blues' }],
        }
      : {
          id,
          title: 'Remote title',
          'primary-type': 'Album',
          'first-release-date': '2020-03-12',
          genres: [{ name: 'jazz' }, { name: '<script>' }],
          links: ['private'],
          available: true,
        },
  );
}
async function fixture(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  migrate(db, true);
  db.exec(
    "INSERT INTO users VALUES (1,'member','hash','listener',1),(2,'staff','hash','moderator',1),(3,'owner','hash','admin',1)",
  );
  for (const id of [1, 2, 3])
    db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(
      digest('session-' + id),
      id,
      Date.now(),
      Date.now(),
    );
  const app = Fastify();
  t.after(async () => {
    await app.close();
    db.close();
  });
  await app.register(cookie);
  await app.register(rateLimit, { global: false });
  const auth = accounts(app, db, false);
  const discovery = registerDiscover(app, auth, [
    {
      name: 'Lidarr',
      browse: async () => [
        {
          title: 'Albums',
          items: [
            album,
            {
              ...album,
              id: '43',
              mbid: '../invalid',
              artistMbid: '00000000-0000-0000-0000-000000000000',
            },
          ],
        },
      ],
      image: async () => Buffer.alloc(0),
    },
  ]);
  const calls: { url: string; time: number; init?: RequestInit }[] = [];
  const fake: {
    time: number;
    reply: (url: string) => Response | Promise<Response>;
  } = { time: 0, reply: successful };
  registerMetadata(app, db, auth, discovery.resolveAlbum, {
    send: async (input, init) => {
      const url = String(input);
      calls.push({ url, init, time: fake.time });
      return fake.reply(url);
    },
    now: () => fake.time,
    sleep: async (ms) => {
      fake.time += ms;
    },
  });
  async function call(
    path = '',
    payload?: object,
    status = 200,
    user = 3,
    csrf = true,
  ) {
    const session = 'session-' + user;
    const response = await app.inject({
      method: payload ? 'POST' : 'GET',
      url: '/api/v1/' + (path === 'discover' ? path : 'metadata' + path),
      payload,
      headers: {
        cookie: 'lidseerr-dev=' + session,
        'x-csrf-token': csrf ? digest('csrf:' + session) : 'bad',
      },
    });
    assert.equal(response.statusCode, status, response.body);
    assert.ok(!response.body.includes('private'));
    return response.json();
  }
  async function browse() {
    await call('discover', { source: 'Lidarr', artist: '', query: '' }, 200, 1);
  }
  const lookup = () => call('/album', selection, 200, 1);
  return { call, browse, lookup, calls, fake, db, discovery };
}

test('defaults stay local and only recently authenticated admins may opt in or test', async (t) => {
  const { call, calls, db, browse, lookup } = await fixture(t);
  assert.deepEqual(await call(), defaults);
  await browse();
  assert.deepEqual(await lookup(), {});
  await call('/test', { revision: '1' }, 400);
  for (const id of [0, 1, 2]) {
    const denied = id ? 403 : 401;
    await call('', undefined, denied, id);
    await call('/save', enable, denied, id);
    await call('/test', { revision: '1' }, denied, id);
  }
  await call('/save', enable, 403, 3, false);
  await call('/album', selection, 403, 1, false);
  await call('/save', { ...enable, artist: 'https://example.org' }, 400);
  await call('/save', { ...enable, token: 'example' }, 400);
  await call('/save', { ...enable, revision: '0' }, 409);
  db.exec('UPDATE sessions SET created=created-301000 WHERE userId=3');
  await call('/save', enable, 403);
  await call('/test', { revision: '1' }, 403);
  assert.deepEqual(await call(), defaults);
  assert.equal(calls.length, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM events').get()?.n, 0);
});

test('only validated Discover selections reach fixed endpoints, with a shared throttle, deduplication and TTL', async (t) => {
  const { call, browse, lookup, calls, fake, discovery } = await fixture(t);
  await call('/save', enable);
  await call('/album', selection, 404);
  await browse();
  await call('/album', { ...selection, group: artist }, 404);
  await call('/album', { ...selection, source: 'Jellyfin' }, 400);
  await call('/album', { ...selection, url: 'https://example.org' }, 400);
  assert.deepEqual(
    await call('/album', {
      ...selection,
      id: '43',
      group: '../invalid',
      artist: '00000000-0000-0000-0000-000000000000',
    }),
    {},
  );
  assert.equal(calls.length, 0);
  assert.deepEqual(await Promise.all([lookup(), lookup()]), [details, details]);
  assert.deepEqual(await lookup(), details);
  assert.deepEqual(
    calls.map((c) => c.url),
    ['release-group/' + group, 'artist/' + artist].map(
      (s) => 'https://musicbrainz.org/ws/2/' + s + '?inc=genres&fmt=json',
    ),
  );
  assert.deepEqual(
    calls.map((c) => c.time),
    [0, 1000],
  );
  for (const { init } of calls) {
    assert.equal(init?.method, 'GET');
    assert.equal(init?.redirect, 'error');
    assert.equal(init?.credentials, 'omit');
    assert.ok(init?.signal);
    const headers = new Headers(init.headers);
    assert.deepEqual([...headers.keys()], ['accept', 'user-agent']);
    assert.match(headers.get('user-agent')!, /^Lidseerr\//);
  }
  fake.time += 3_600_000;
  assert.deepEqual(await lookup(), details);
  assert.equal(calls.length, 4);
  assert.deepEqual(discovery.resolveAlbum(selection), album);
});

test('independent provider switches invalidate cached results and prevent opt-out leaks', async (t) => {
  const { call, browse, lookup, calls } = await fixture(t);
  await browse();
  await call('/save', { ...enable, artist: 'Lidarr' });
  assert.deepEqual(await lookup(), { album: details.album });
  await call('/save', enable, 409);
  await call('/save', { ...enable, revision: '2', album: 'Lidarr' });
  assert.deepEqual(await lookup(), { artist: details.artist });
  await call('/save', { revision: '3', artist: 'Lidarr', album: 'Lidarr' });
  assert.deepEqual(await lookup(), {});
  assert.equal(calls.length, 2);
});

test('testing requires the saved revision, uses a public sample and audits success and failure', async (t) => {
  const { call, calls, fake, db } = await fixture(t);
  await call('/save', enable);
  await call('/test', { revision: '1' }, 409);
  await call('/test', { revision: '2' }, 403, 3, false);
  assert.equal(calls.length, 0);
  const tested = await call('/test', { revision: '2' });
  assert.equal(tested.available, true);
  assert.ok(tested.tested > 0);
  assert.ok(
    calls[0].url.includes('/artist/89ad4ac3-39f7-470e-963a-56509c546377?'),
  );
  fake.reply = () => {
    throw Error('private');
  };
  assert.equal((await call('/test', { revision: '2' })).available, false);
  assert.equal(calls.length, 2);
  assert.deepEqual(
    db
      .prepare('SELECT actor,action,outcome FROM events ORDER BY rowid')
      .all()
      .map((row) => ({ ...row })),
    [
      { actor: 'owner', action: 'metadata.save', outcome: 'success' },
      { actor: 'owner', action: 'metadata.test', outcome: 'success' },
      { actor: 'owner', action: 'metadata.test', outcome: 'failed' },
    ],
  );
});

test('mismatched, oversized, redirected, malformed and timed-out responses never replace Lidarr evidence', async (t) => {
  const { call, browse, lookup, fake, discovery } = await fixture(t);
  await call('/save', enable);
  await browse();
  for (const failure of [
    () =>
      Response.json({
        id: artist,
        title: 'private',
        'first-release-date': '2020',
      }),
    () =>
      Response.json({
        id: group,
        title: 'Title',
        'primary-type': 'Album',
        extra: 'A'.repeat(65536),
      }),
    () => Response.redirect('https://example.org/private'),
    () => new Response('private'),
    () => {
      throw new DOMException('private', 'TimeoutError');
    },
  ]) {
    fake.reply = (url) =>
      url.includes('/artist/') ? successful(url) : failure();
    assert.deepEqual(await lookup(), { artist: details.artist });
  }
  fake.reply = successful;
  assert.deepEqual(await lookup(), details);
  assert.deepEqual(discovery.resolveAlbum(selection), album);
});

test('opting out while a lookup is underway discards its result and prevents the queued lookup', async (t) => {
  const { call, browse, lookup, calls, fake } = await fixture(t);
  await call('/save', enable);
  await browse();
  let signal!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => {
    signal = resolve;
  });
  const resume = new Promise<void>((resolve) => {
    release = resolve;
  });
  fake.reply = async (url) => {
    signal();
    await resume;
    return successful(url);
  };
  const result = lookup();
  await started;
  await call('/save', { revision: '2', album: 'Lidarr', artist: 'Lidarr' });
  release();
  assert.deepEqual(await result, {});
  assert.equal(calls.length, 1);
});
