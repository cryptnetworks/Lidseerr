import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { application, connection } from './server.mts';
import { migrate, token } from './database.mts';
import { previewRead } from '../tools/preview-catalog.mts';
import type { Read } from './service.mts';
import type { Music } from '../shared/contracts.mts';

const host = '127.0.0.1:5056',
  origin = 'http://' + host;
async function fixture(t: test.TestContext, read: Read = previewRead) {
  const db = new DatabaseSync(':memory:');
  migrate(db, true);
  const app = await application(db, origin, {
    base: 'http://127.0.0.1:8686/',
    read,
  });
  t.after(async () => {
    await app.close();
    db.close();
  });
  let cookie = '',
    csrf = '';
  const post = (
    route: string,
    payload: object,
    remoteAddress = '127.0.0.1',
    proof = csrf,
  ) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/' + route,
      remoteAddress,
      headers: { host, origin, cookie, 'x-csrf-token': proof },
      payload,
    });
  assert.equal((await post('album', {})).statusCode, 401);
  const signup = await post('signup', {
    username: 'listener',
    password: token(),
  });
  cookie = String(signup.headers['set-cookie']).split(';')[0];
  db.exec("UPDATE users SET role='listener'");
  csrf = (
    await app.inject({ url: '/api/v1/session', headers: { host, cookie } })
  ).json().csrf;
  const discover = (query = '', artist = '', address?: string) =>
    post('discover', { source: 'Lidarr', query, artist }, address);
  return { post, discover, db, app, headers: { host, cookie } };
}
const selection = (item: Music) => ({
  source: 'Lidarr',
  id: item.id,
  group: item.mbid ?? '',
  artist: item.artistMbid ?? '',
});

test('a MusicBrainz artist result requires an exact Lidarr release group and credit before a member can request it', async (t) => {
  const [album, namesake] = (await previewRead('album/lookup', {
    term: 'Winter Sky',
  })) as {
    foreignAlbumId: string;
    artist: { foreignArtistId: string };
  }[];
  const group = album.foreignAlbumId,
    artist = album.artist.foreignArtistId;
  const credit = { id: artist, name: 'Soft Focus' };
  const fetches = t.mock.method(globalThis, 'fetch', async (input: string) => {
    const url = new URL(input);
    assert.equal(url.origin, 'https://musicbrainz.org');
    if (url.pathname === '/ws/2/artist')
      return Response.json({ artists: [credit] });
    assert.equal(url.pathname, '/ws/2/release-group');
    if (url.searchParams.has('query'))
      return Response.json({ 'release-groups': [] });
    assert.equal(url.searchParams.get('artist'), artist);
    return Response.json({
      'release-groups': [
        {
          id: group,
          title: 'Different MusicBrainz title',
          'primary-type': 'Album',
          'artist-credit': [{ artist: credit }],
        },
      ],
    });
  });
  let response = 'exact';
  const terms: string[] = [];
  const { db, post } = await fixture(t, async (route, params) => {
    const result = await previewRead(route, params);
    if (route !== 'album/lookup') return result;
    terms.push(params?.term ?? '');
    const [row] = result as (typeof album)[];
    if (response === 'wrong artist')
      return [
        {
          ...row,
          artist: {
            ...row.artist,
            foreignArtistId: namesake.artist.foreignArtistId,
          },
        },
      ];
    if (response === 'duplicate') return [row, row];
    return result;
  });
  db.exec(
    "UPDATE users SET role='admin'; UPDATE metadata_settings SET search=1",
  );
  const { check, revision } = (
    await post('setup/check', { source: 'Lidarr' })
  ).json();
  const saved = await post('setup/save', {
    source: 'Lidarr',
    check,
    revision: String(revision),
    root: '1',
    quality: '1',
    metadata: '1',
    library: '',
  });
  assert.equal(saved.statusCode, 200, saved.body);
  db.exec("UPDATE users SET role='listener'");
  const search = await post('metadata/search', {
    query: credit.name,
    artist: '',
  });
  assert.equal(search.statusCode, 200, search.body);
  const browse = await post('metadata/search', {
    query: '',
    artist: search.json().shelves[0].items[0].id,
  });
  assert.equal(browse.statusCode, 200, browse.body);
  const external = selection(browse.json().shelves[0].items[0]);
  assert.deepEqual(external, { source: 'Lidarr', id: group, group, artist });
  assert.equal(fetches.mock.callCount(), 3);
  const match = (id = group) => post('metadata/match', { group: id, artist });
  assert.equal((await match(namesake.foreignAlbumId)).statusCode, 409);
  assert.deepEqual(terms, []);
  for (const invalid of ['wrong artist', 'duplicate']) {
    response = invalid;
    const rejected = await match();
    assert.equal(rejected.statusCode, 409, rejected.body);
    assert.equal(
      (await post('requests/create', { ...external, follow: '' })).statusCode,
      404,
    );
  }
  response = 'exact';
  const matched = await match();
  assert.equal(matched.statusCode, 200, matched.body);
  assert.equal(matched.json().title, 'Winter Sky');
  const request = { ...selection(matched.json()), follow: '' };
  const created = await post('requests/create', request);
  assert.equal(created.statusCode, 200, created.body);
  assert.equal(created.json().active.decision, 'pending');
  // Two rejected matches, one exact match and a fresh check at request time.
  assert.deepEqual(terms, Array(4).fill('mbid:' + group));
  assert.deepEqual(
    {
      ...db
        .prepare(
          'SELECT releaseGroup,artistMbid,title,lidarrAlbumId FROM album_snapshots',
        )
        .get(),
    },
    {
      releaseGroup: group,
      artistMbid: artist,
      title: 'Winter Sky',
      lidarrAlbumId: 10,
    },
  );
});

test('Discover through approval uses fresh identity and coverage, and a saved read connection leaves delivery paused', async (t) => {
  let changed = false;
  const { db, post, discover, app, headers } = await fixture(
    t,
    async (route, params) => {
      const result = await previewRead(route, params);
      if (
        changed &&
        route === 'album/lookup' &&
        params?.term?.startsWith('mbid:')
      )
        return [{ ...(result as object[])[0], albumType: 'EP' }];
      return result;
    },
  );
  const [partial, imported] = (await discover('Winter Sky')).json().shelves[0]
    .items as Music[];
  const request = { ...selection(partial), follow: '' };
  assert.equal((await post('requests/create', request)).statusCode, 409);
  db.exec("UPDATE users SET role='admin'");
  const { check, revision } = (
    await post('setup/check', { source: 'Lidarr' })
  ).json();
  const saved = await post('setup/save', {
    source: 'Lidarr',
    check,
    revision: String(revision),
    root: '1',
    quality: '1',
    metadata: '1',
    library: '',
  });
  assert.equal(saved.statusCode, 200);
  db.exec("UPDATE users SET role='listener'");
  assert.equal(
    (await post('requests/create', request, undefined, 'invalid')).statusCode,
    403,
  );
  changed = true;
  assert.equal((await post('requests/create', request)).statusCode, 502);
  changed = false;
  assert.equal(
    (await post('requests/create', { ...selection(imported), follow: '' }))
      .statusCode,
    409,
  );
  const created = (await post('requests/create', request)).json();
  assert.equal(created.active.decision, 'pending');
  assert.equal(created.enabled, false);
  const approval = {
    id: String(created.active.id),
    decision: 'approved',
    reason: '',
  };
  assert.equal((await post('requests/decide', approval)).statusCode, 403);
  db.exec("UPDATE users SET role='moderator'");
  assert.equal((await post('requests/decide', approval)).statusCode, 200);
  const deliveries = (
    await app.inject({ url: '/api/v1/requests/delivery', headers })
  ).json();
  assert.equal(deliveries.enabled, false);
  assert.equal(deliveries.items[0].processing, 'queued');
  assert.equal(
    db
      .prepare(
        "SELECT count(*) AS n FROM jobs WHERE kind='submit' AND state='queued'",
      )
      .get()?.n,
    1,
  );
  assert.equal(
    db.prepare('SELECT count(*) AS n FROM submission_steps').get()?.n,
    0,
  );
});

test('listener goes from recent additions or search to the same verified album, with each recheck reading fresh evidence', async (t) => {
  let reads = 0;
  const { discover, post } = await fixture(t, async (path, p) => {
    if (path === 'trackfile') reads++;
    return previewRead(path, p);
  });
  const feed = (await discover()).json();
  assert.ok(
    feed.shelves.some(
      (s: { title: string }) => s.title === 'Recently Added Artists',
    ),
  );
  const artists = (await discover('Soft Focus')).json().shelves[0].items;
  assert.equal(artists.length, 2);
  assert.notEqual(artists[0].mbid, artists[1].mbid);
  assert.notEqual(artists[0].detail, artists[1].detail);
  const fromArtist = (await discover('', artists[0].id)).json().shelves[0];
  assert.equal(fromArtist.title, 'Discography');
  const item: Music = fromArtist.items.find(
    (m: Music) => m.title === 'Winter Sky',
  );
  const direct = (await discover('Winter Sky')).json().shelves[0].items;
  assert.equal(direct.length, 2);
  assert.equal(item.mbid, direct[0].mbid);
  for (const album of [item, direct[0]]) {
    const status = (await post('album', selection(album))).json();
    assert.equal(status.state, 'partial');
    assert.equal(status.edition, 'Deluxe');
    assert.equal(status.covered, 4);
    assert.equal(status.tracks.length, 6);
    assert.equal(status.tracks[4].hasFile, false);
    assert.ok(status.observedAt);
  }
  assert.equal(reads, 2);
  const byName = async (name: string) => {
    const result = (await discover(name)).json();
    return (await post('album', selection(result.shelves[0].items[0]))).json();
  };
  assert.equal((await byName('Long Way')).state, 'imported');
  const ep = await byName('Ocean Drive');
  assert.equal(ep.profile, 'excluded');
  assert.equal(ep.state, 'missing');
  assert.equal((await byName('Mirror Lake')).state, 'unknown');
});

test('selection must bind to the artist, release group, source and session before any new upstream reads', async (t) => {
  let reads = 0;
  const { discover, post, db } = await fixture(t, async (path, p) => {
    reads++;
    return previewRead(path, p);
  });
  for (const invalid of [
    'https://not-needed.invalid',
    'mbid:abc',
    '\tquery',
    'a'.repeat(101),
  ])
    assert.equal((await discover(invalid)).statusCode, 400);
  assert.equal((await discover('', '123')).statusCode, 404);
  assert.equal(reads, 0);
  const [one, two] = (await discover('Winter Sky')).json().shelves[0].items;
  const body = selection(one);
  const before = reads;
  assert.equal(
    (await post('album', body, undefined, 'invalid')).statusCode,
    403,
  );
  for (const change of [
    { id: two.id },
    { group: two.mbid },
    { artist: two.artistMbid },
  ])
    assert.equal((await post('album', { ...body, ...change })).statusCode, 404);
  for (const change of [
    { source: 'Plex' },
    { url: 'http://localhost' },
    { id: '../1' },
  ])
    assert.equal((await post('album', { ...body, ...change })).statusCode, 400);
  db.exec('DELETE FROM sessions');
  assert.equal((await post('album', body)).statusCode, 401);
  assert.equal(reads, before);
});

test('cached searches expire, failed refreshes never serve stale matches and retry recovers', async (t) => {
  let unavailable = false,
    loads = 0;
  const { discover } = await fixture(t, async (route, params) => {
    if (route.endsWith('/lookup')) {
      if (route === 'album/lookup') loads++;
      if (unavailable) throw Error('secret-token');
    }
    return previewRead(route, params);
  });
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const query = () => discover('Rain Check');
  assert.equal((await query()).json().shelves.length, 1);
  assert.equal((await query()).statusCode, 200);
  assert.equal(loads, 1);
  now += 60001;
  unavailable = true;
  const failed = await query();
  assert.equal(failed.statusCode, 502);
  assert.doesNotMatch(failed.body, /secret-token|Rain Check/);
  const local = (await discover('Winter Sky')).json();
  assert.ok(local.lookupUnavailable && local.limited);
  unavailable = false;
  assert.ok(!(await discover('Winter Sky')).json().limited);
  assert.equal((await query()).json().shelves.length, 1);
  assert.equal(loads, 5);
  assert.deepEqual((await discover('Unmatched')).json().shelves, []);
});

test('coalesces identical searches and rejects a fifth simultaneous lookup', async (t) => {
  let release!: () => void, ready!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    ready = resolve;
  });
  let calls = 0;
  const { discover } = await fixture(t, async (route, params) => {
    if (route === 'artist/lookup') {
      if (++calls === 4) ready();
      await gate;
    }
    return previewRead(route, params);
  });
  const pending = Promise.all(
    ['A', 'A', 'B', 'C', 'D'].map(async (query) => discover(query)),
  );
  await started;
  try {
    assert.equal((await discover('E')).statusCode, 429);
  } finally {
    release();
  }
  assert.equal(calls, 4);
  assert.ok((await pending).every((r) => r.statusCode === 200));
});

test('account lookup budget applies across IPs and the 64-entry cache evicts old queries', async (t) => {
  let first = 0;
  const { discover, db } = await fixture(t, async (route, params) => {
    if (route === 'album/lookup' && params?.term === 'query0') first++;
    return previewRead(route, params);
  });
  for (let i = 0; i < 30; i++)
    assert.equal((await discover('query' + i)).statusCode, 200);
  assert.equal((await discover('other', '', '192.0.2.4')).statusCode, 429);
  // Separate accounts can fill the shared cache inside one TTL.
  for (const start of [30, 50]) {
    db.prepare(
      'INSERT INTO users(username,password,role) SELECT ?,password,role FROM users WHERE id=1',
    ).run('listener' + start);
    db.exec('UPDATE sessions SET userId=(SELECT max(id) FROM users)');
    for (let i = start; i < start + 20; i++)
      assert.equal((await discover('query' + i)).statusCode, 200);
  }
  assert.equal((await discover('query0')).statusCode, 200);
  assert.equal(first, 2);
});

test('Lidarr lookup transport confines routes and artwork to the approved origin', async (t) => {
  const key = token();
  let calls = 0;
  const server = createServer((req, res) => {
    calls++;
    assert.equal(req.method, 'GET');
    assert.equal(req.headers['x-api-key'], key);
    assert.ok(!req.url?.includes(key));
    if (req.url?.startsWith('/api/v1/mediacover/')) {
      res.writeHead(302, { Location: '/private' });
      res.end();
      return;
    }
    assert.equal(req.url, '/api/v1/artist/lookup?term=A+%26+B');
    res.end('[]');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const read = connection('http://127.0.0.1:' + addr.port + '/', key);
  assert.deepEqual(await read('artist/lookup', { term: 'A & B' }), []);
  await assert.rejects(read('album/lookup', { term: 'A', url: 'other' }));
  await assert.rejects(read('album', { foreignAlbumId: '../7' }));
  await assert.rejects(read('artist/lookup', { term: 'mbid:bad' }));
  await assert.rejects(read('mediacover/album/4/cover.jpg'));
  assert.equal(calls, 2);
});

test('album art is bound to an observed local ID and validates image bytes before returning them', async (t) => {
  const image = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  const calls: string[] = [];
  const { app, discover, headers } = await fixture(t, async (route, p) => {
    if (route.startsWith('mediacover/')) {
      calls.push(route);
      return route.includes('/10/')
        ? image
        : Buffer.from('<html>private content</html>');
    }
    if (route === 'album/lookup') {
      const data = (await previewRead(route, p)) as object[];
      return data.map((item) => ({
        ...item,
        images: [{ coverType: 'cover', url: 'https://private.invalid/secret' }],
      }));
    }
    return previewRead(route, p);
  });
  const get = (url: string) => app.inject({ url, headers });
  assert.equal((await get('/api/v1/art/Lidarr-album-10')).statusCode, 404);
  const response = await discover('Winter Sky');
  assert.doesNotMatch(response.body, /private|secret/);
  const [one, two] = response.json().shelves[0].items;
  const good = await get(one.art);
  assert.equal(good.headers['content-type'], 'image/jpeg');
  assert.equal(good.headers['cache-control'], 'no-store');
  assert.deepEqual(good.rawPayload, image);
  const invalid = await get(two.art);
  assert.equal(invalid.statusCode, 404);
  assert.doesNotMatch(invalid.body, /private/);
  assert.deepEqual(calls, [
    'mediacover/album/10/cover.jpg',
    'mediacover/album/18/cover.jpg',
  ]);
});

test('metadata lookup transport sets a finite deadline and rejects oversized responses', async (t) => {
  const signals: AbortSignal[] = [];
  const timeout = t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    assert.equal(ms, 10000);
    const signal = AbortSignal.abort(
      new DOMException('Timed out', 'TimeoutError'),
    );
    signals.push(signal);
    return signal;
  });
  const read = connection('http://127.0.0.1:8686/', token());
  await assert.rejects(read('artist/lookup', { term: 'Soft Focus' }), {
    name: 'TimeoutError',
  });
  assert.equal(signals.length, 1);
  timeout.mock.restore();
  t.mock.method(
    globalThis,
    'fetch',
    async () => new Response(new Uint8Array(4_000_001)),
  );
  await assert.rejects(
    read('album/lookup', { term: 'Soft Focus' }),
    /size limit/,
  );
});

test('hide requested and available use scoped evidence on home shelves, preserving searches', async (t) => {
  const { db, discover, post } = await fixture(t);
  db.exec("UPDATE users SET role='admin'");
  const { check, revision } = (
    await post('setup/check', { source: 'Lidarr' })
  ).json();
  assert.equal(
    (
      await post('setup/save', {
        source: 'Lidarr',
        check,
        revision: String(revision),
        root: '1',
        metadata: '1',
        quality: '1',
        library: '',
      })
    ).statusCode,
    200,
  );
  const home = async () =>
    (await discover())
      .json()
      .shelves.flatMap((s: { items: Music[] }) => s.items)
      .filter((m: Music) => m.kind === 'album') as Music[];
  const groups = async () => (await home()).map((m) => m.mbid);
  const albums = await home();
  const partial = albums.find((m) => m.title === 'Winter Sky')!;
  const complete = albums.find((m) => m.title === 'The Long Way Home')!;
  assert.equal(
    (await post('album', selection(complete))).json().state,
    'imported',
  );
  assert.equal(
    (await post('requests/create', { ...selection(partial), follow: '' }))
      .statusCode,
    200,
  );
  assert.deepEqual(
    await groups(),
    albums.map((m) => m.mbid),
  );
  db.exec('UPDATE preferences SET hideRequested=1,hideAvailable=1');
  const filtered = await groups();
  assert.ok(
    !filtered.includes(complete.mbid) && !filtered.includes(partial.mbid),
  );
  assert.ok(filtered.length > 0);
  assert.equal(
    (await discover('Winter Sky')).json().shelves[0].items.length,
    2,
  );
  db.exec("UPDATE request_context SET scope='other'");
  assert.ok((await groups()).includes(partial.mbid));
});
test('private thumbnail caching keeps authorization, respects settings and can be cleared', async (t) => {
  let loads = 0;
  const { db, app, headers, post, discover } = await fixture(
    t,
    async (path, params) => {
      if (path === 'artist' && !params)
        return [
          { id: 9, artistName: 'Example', images: [{ coverType: 'poster' }] },
        ];
      loads++;
      return Buffer.from([255, 216, 255, 0, 1, 2]);
    },
  );
  db.exec("UPDATE users SET role='admin';UPDATE preferences SET cacheImages=1");
  const url = (await discover()).json().shelves[0].items[0].art;
  const read = () => app.inject({ url, headers });
  assert.equal((await read()).statusCode, 200);
  assert.equal((await read()).statusCode, 200);
  assert.equal(loads, 1);
  assert.equal((await app.inject({ url, headers: { host } })).statusCode, 401);
  const result = await post('preferences/cache', {});
  assert.equal(result.json().images, 0);
  assert.equal((await read()).statusCode, 200);
  assert.equal(loads, 2);
});
