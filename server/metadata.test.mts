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
  search: false,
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
async function fixture(
  t: TestContext,
  match?: Parameters<typeof registerMetadata>[5],
) {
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
  registerMetadata(
    app,
    db,
    auth,
    discovery.resolveAlbum,
    {
      send: async (input, init) => {
        const url = String(input);
        calls.push({ url, init, time: fake.time });
        return fake.reply(url);
      },
      now: () => fake.time,
      sleep: async (ms) => {
        fake.time += ms;
      },
    },
    match,
  );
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
  const started = gate(),
    resume = gate();
  fake.reply = async (url) => {
    started.release();
    await resume.promise;
    return successful(url);
  };
  const result = lookup();
  await started.promise;
  await call('/save', { revision: '2', album: 'Lidarr', artist: 'Lidarr' });
  resume.release();
  assert.deepEqual(await result, {});
  assert.equal(calls.length, 1);
});

const enableSearch = {
  revision: '1',
  artist: 'Lidarr',
  album: 'Lidarr',
  search: '1',
};
const term = { query: 'North "and" South & more', artist: '' };
const browseArtist = { artist, query: '' };
const external = { group, artist };
const credit = { artist: { id: artist, name: 'North', aliases: ['private'] } };
const releaseGroup = {
  id: group,
  title: 'Snow',
  'first-release-date': '2023-08-12',
  'primary-type': 'Album',
  'artist-credit': [credit],
  releases: [{ id: 'private' }],
};
function catalog(url: string) {
  return Response.json(
    url.includes('/artist?')
      ? {
          artists: [
            {
              id: artist,
              name: 'North',
              type: 'Group',
              disambiguation: 'Canadian group',
              aliases: ['private'],
            },
          ],
        }
      : { 'release-groups': [releaseGroup] },
  );
}

test('MusicBrainz search has a separate admin opt-in and never accepts a raw ID or URL from a member', async (t) => {
  const { call, calls } = await fixture(t);
  await call('/search', undefined, 401, 0);
  assert.deepEqual(await call('/search', undefined, 200, 1), {
    enabled: false,
  });
  await call('/save', enableSearch, 403, 1);
  await call('/save', { ...enableSearch, search: 'yes' }, 400);
  await call('/save', enable);
  await call('/search', term, 409, 1);
  await call('/match', external, 409, 1);
  assert.equal(
    (await call('/save', { ...enableSearch, revision: '2' })).search,
    true,
  );
  assert.deepEqual(await call('/search', undefined, 200, 1), { enabled: true });
  assert.equal(
    (await call('/save', { ...enable, revision: '3' })).search,
    true,
  );
  await call('/search', term, 401, 0);
  await call('/search', term, 403, 1, false);
  await call('/match', external, 403, 1, false);
  for (const query of [
    '',
    ' ',
    'https://private.org',
    'mbid:' + group,
    'a'.repeat(101),
    'A\rB',
  ]) {
    await call('/search', { query, artist: '' }, 400, 1);
  }
  await call('/search', { ...term, artist }, 400, 1);
  await call('/search', { ...term, url: 'https://private.org' }, 400, 1);
  await call('/search', browseArtist, 409, 1);
  await call('/match', external, 409, 1);
  assert.equal(calls.length, 0);
});

test('search, artist browse and enrichment tests share a per-instance queue with bounded, sanitized results', async (t) => {
  const { call, calls, fake, db, discovery } = await fixture(t);
  await call('/save', enableSearch);
  assert.equal((await call('/test', { revision: '2' })).available, true);
  fake.reply = catalog;
  const search = () => call('/search', term, 200, 1);
  const [first, second] = await Promise.all([search(), search()]);
  assert.deepEqual(first, second);
  assert.deepEqual(first.shelves, [
    {
      title: 'Artists',
      items: [
        {
          kind: 'artist',
          id: artist,
          mbid: artist,
          title: 'North',
          type: 'Group',
          detail: 'Canadian group',
        },
      ],
    },
    {
      title: 'Albums',
      items: [
        {
          kind: 'album',
          id: group,
          mbid: group,
          title: 'Snow',
          artist: 'North',
          artistId: artist,
          artistMbid: artist,
          type: 'Album',
          detail: '',
          year: 2023,
        },
      ],
    },
  ]);
  await search();
  const feed = await call('/search', browseArtist, 200, 1);
  assert.equal(feed.shelves[0].title, 'Albums and EPs');
  assert.deepEqual(feed.shelves[0].items, first.shelves[1].items);
  assert.deepEqual(
    calls.map((c) => c.time),
    [0, 1000, 2000, 3000],
  );
  const [, musicians, albums, browse] = calls.map((c) => new URL(c.url));
  assert.equal(musicians.pathname, '/ws/2/artist');
  assert.equal(
    musicians.searchParams.get('query'),
    String.raw`artist:"North \"and\" South & more"`,
  );
  assert.equal(albums.pathname, '/ws/2/release-group');
  assert.equal(
    albums.searchParams.get('query'),
    String.raw`releasegroup:"North \"and\" South & more" AND (primarytype:album OR primarytype:ep)`,
  );
  assert.equal(browse.searchParams.get('artist'), artist);
  assert.equal(browse.searchParams.get('type'), 'album|ep');
  assert.equal(browse.searchParams.get('inc'), 'artist-credits');
  assert.equal(browse.searchParams.has('query'), false);
  for (const { url, init } of calls) {
    assert.equal(new URL(url).origin, 'https://musicbrainz.org');
    assert.equal(init?.method, 'GET');
    assert.equal(init?.redirect, 'error');
    assert.equal(init?.credentials, 'omit');
    assert.deepEqual(
      [...new Headers(init?.headers).keys()],
      ['accept', 'user-agent'],
    );
  }
  assert.throws(
    () => discovery.resolveAlbum({ ...selection, id: group }),
    /current search/,
  );
  await call('/match', external, 409, 1);
  assert.ok(
    !JSON.stringify(db.prepare('SELECT * FROM events').all()).includes('North'),
  );
  fake.time += 60000;
  await search();
  assert.equal(calls.length, 6);
});

test('only the same member can match recent exact group and artist pairs through Lidarr', async (t) => {
  const matches: (typeof external)[] = [];
  const { call, fake } = await fixture(t, async (g, a, valid) => {
    assert.ok(valid());
    matches.push({ group: g, artist: a });
    return album;
  });
  fake.reply = catalog;
  await call('/save', enableSearch);
  await call('/search', term, 200, 1);
  await call('/match', external, 409, 2);
  await call('/search', browseArtist, 409, 2);
  await call('/match', { ...external, artist: group }, 409, 1);
  await call('/match', { ...external, group: '' }, 409, 1);
  await call('/match', { ...external, title: 'Override' }, 400, 1);
  assert.deepEqual(await call('/match', external, 200, 1), album);
  fake.time += 600000;
  await call('/match', external, 409, 1);
  await call('/search', browseArtist, 409, 1);
  await call('/search', term, 200, 1);
  await call('/save', { ...enableSearch, revision: '2' });
  await call('/match', external, 409, 1);
  assert.deepEqual(matches, [external]);
});

test('duplicate, invalid, mixed-credit and wrong-artist release groups cannot authorize a match', async (t) => {
  const { call, fake } = await fixture(t, async () =>
    assert.fail('Unexpected match'),
  );
  const other = '33333333-3333-3333-3333-333333333333';
  const wrong = {
    ...releaseGroup,
    id: other,
    'artist-credit': [{ artist: { id: other, name: 'Another' } }],
  };
  fake.reply = (url) =>
    url.includes('/artist?')
      ? catalog(url)
      : Response.json({
          'release-groups': [
            releaseGroup,
            { ...releaseGroup, 'artist-credit': wrong['artist-credit'] },
            { ...releaseGroup, id: '../bad' },
            { ...releaseGroup, id: '00000000-0000-0000-0000-000000000000' },
            {
              ...releaseGroup,
              id: other,
              'artist-credit': [credit, ...wrong['artist-credit']],
            },
          ],
        });
  await call('/save', enableSearch);
  assert.deepEqual(
    (await call('/search', term, 200, 1)).shelves.map(
      (s: { title: string }) => s.title,
    ),
    ['Artists'],
  );
  fake.reply = () => Response.json({ 'release-groups': [wrong] });
  assert.deepEqual((await call('/search', browseArtist, 200, 1)).shelves, []);
  await call('/match', external, 409, 1);
  await call('/match', { group: other, artist }, 409, 1);
});

test('upstream search failures never become negative results or expose upstream details', async (t) => {
  const { call, fake } = await fixture(t);
  await call('/save', enableSearch);
  for (const failure of [
    () => new Response('private'),
    () => Response.json({ artists: [], extra: 'X'.repeat(524288) }),
    () => Response.redirect('https://example.org/private'),
    () => Response.json({ artists: Array(26).fill({}) }),
    () => Response.json({ artists: null }),
    () => {
      throw new DOMException('private', 'TimeoutError');
    },
  ]) {
    fake.reply = (url) => (url.includes('/artist?') ? failure() : catalog(url));
    await call('/search', term, 502, 1);
  }
  fake.reply = catalog;
  await call('/search', term, 200, 1);
});

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

for (const revoke of ['disable search', 'revoke member access']) {
  test(
    revoke +
      ' during MusicBrainz search discards results and prevents queued lookups',
    async (t) => {
      const { call, calls, fake, db } = await fixture(t);
      await call('/save', enableSearch);
      const started = gate(),
        resume = gate();
      fake.reply = async (url) => {
        started.release();
        await resume.promise;
        return catalog(url);
      };
      const revokeMember = revoke === 'revoke member access';
      const pending = call('/search', term, revokeMember ? 401 : 409, 1);
      await started.promise;
      if (revokeMember) db.exec('DELETE FROM sessions WHERE userId=1');
      else await call('/save', { ...enableSearch, revision: '2', search: '0' });
      resume.release();
      await pending;
      assert.equal(calls.length, 1);
    },
  );
}

test('member search rate limits apply to cached results independently of other members', async (t) => {
  const { call, calls, fake } = await fixture(t);
  await call('/save', enableSearch);
  fake.reply = catalog;
  for (let i = 0; i < 12; i++) await call('/search', term, 200, 1);
  await call('/search', term, 429, 1);
  await call('/search', term, 200, 2);
  assert.equal(calls.length, 2);
});

test('mismatched Lidarr results and late matches after a settings change cannot be used', async (t) => {
  const started = gate(),
    resume = gate();
  let first = true;
  const { call, fake } = await fixture(t, async (_group, _artist, valid) => {
    if (first) {
      first = false;
      return { ...album, artistMbid: group };
    }
    started.release();
    await resume.promise;
    assert.equal(valid(), false);
    return album;
  });
  await call('/save', enableSearch);
  fake.reply = catalog;
  await call('/search', term, 200, 1);
  await call('/match', external, 409, 1);
  const pending = call('/match', external, 409, 1);
  await started.promise;
  await call('/save', { ...enableSearch, revision: '2', search: '0' });
  resume.release();
  await pending;
});

test('bounded MusicBrainz pagination presents joint credits without authorizing a single-credit match', async (t) => {
  const { call, calls, fake } = await fixture(t, async () =>
    assert.fail('Joint credit cannot be submitted'),
  );
  await call('/save', enableSearch);
  const joint = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  fake.reply = (url) =>
    url.includes('offset=100')
      ? Response.json({
          'release-group-count': 101,
          'release-groups': [
            {
              ...releaseGroup,
              id: joint,
              'artist-credit': [
                credit,
                {
                  artist: {
                    id: 'aaaa0000-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
                    name: 'South',
                  },
                },
              ],
            },
          ],
        })
      : catalog(url);
  await call('/search', term, 200, 1);
  const page = await call('/search', { ...browseArtist, page: '1' }, 200, 1);
  const album = page.shelves[0].items[0];
  assert.equal(album.artist, 'North & South');
  assert.equal(album.artistMbid, undefined);
  assert.ok(calls.at(-1)?.url.includes('offset=100'));
  await call('/match', { artist, group: joint }, 409, 1);
  await call('/search', { ...browseArtist, page: '20' }, 400, 1);
});
