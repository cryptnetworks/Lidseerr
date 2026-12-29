import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { application } from './server.mts';
import {
  artworkSources,
  loadArt,
  randomArtwork,
  fanartIds,
} from './artwork.mts';
import { migrate, token } from './database.mts';

test('public artwork requires explicit, bounded Lidarr selections', () => {
  assert.deepEqual(artworkSources(''), []);
  for (const value of [
    'artist:0',
    'artist:1/../2',
    'https://example.org',
    'album:1?x',
    'artist:1234567890',
    Array.from({ length: 9 }, (_, i) => 'album:' + (i + 1)).join(','),
  ])
    assert.throws(() => artworkSources(value));
});

test('unavailable, oversized and non-JPEG artwork is skipped', async () => {
  assert.deepEqual(
    await loadArt(
      async (path) => {
        if (path === 'missing') throw Error();
        if (path === 'huge') return Buffer.alloc(2000001, 255);
        return Buffer.from('<svg/>');
      },
      ['missing', 'huge', 'other'],
    ),
    [],
  );
});

for (const enabled of [false, true])
  test(
    'public image routes only return cached selections, enabled=' + enabled,
    async (t) => {
      const db = new DatabaseSync(':memory:');
      migrate(db, token());
      const calls: string[] = [];
      const jpeg = Buffer.from([255, 216, 255, 217]);
      const app = await application(
        db,
        'https://example.org',
        {
          base: 'http://127.0.0.1:8686/',
          read: async (path) => {
            calls.push(path);
            return jpeg;
          },
        },
        enabled ? 'artist:7,album:14,artist:7' : '',
      );
      t.after(async () => {
        await app.close();
        db.close();
      });
      const get = (url: string) =>
        app.inject({ url, headers: { host: 'example.org' } });
      assert.deepEqual(
        (await get('/api/v1/backdrops')).json(),
        enabled ? ['/backdrops/0', '/backdrops/1'] : [],
      );
      const res = await get('/backdrops/0');
      if (enabled) {
        assert.deepEqual(res.rawPayload, jpeg);
        assert.equal(res.headers['content-type'], 'image/jpeg');
        assert.equal(res.headers['x-content-type-options'], 'nosniff');
      } else assert.equal(res.statusCode, 404);
      for (const path of ['7', '14', '-1', '00', 'artist:7'])
        assert.equal((await get('/backdrops/' + path)).statusCode, 404);
      assert.deepEqual(
        calls,
        enabled
          ? ['mediacover/artist/7/fanart.jpg', 'mediacover/album/14/cover.jpg']
          : [],
      );
      assert.match(
        (await get('/THIRD_PARTY_NOTICES.md')).body,
        /Copyright \(c\) 2020 sct/,
      );
    },
  );

const artist = (id: number) => ({
  id,
  images: [{ coverType: 'fanart', url: 'https://ignored.invalid' }],
});
test('random selection only accepts unique local IDs with fanart', () => {
  assert.deepEqual(
    fanartIds([
      null,
      artist(1),
      artist(1),
      artist(-1),
      artist(2.5),
      { ...artist(2), id: '../2' },
      { id: 3, images: [{ coverType: 'poster' }] },
      artist(4),
    ]),
    [1, 4],
  );
});
test('one shared shuffle covers every artist before repeating and expires old URLs', async () => {
  let now = 0,
    reads = 0;
  const requested: number[] = [];
  const cache = randomArtwork(
    async (path) => {
      if (path === 'artist') {
        reads++;
        return Array.from({ length: 19 }, (_, i) => artist(i + 1));
      }
      assert.match(path, /^mediacover\/artist\/\d+\/fanart\.jpg$/);
      const id = Number(path.split('/')[2]);
      requested.push(id);
      return Buffer.from([255, 216, 255, id]);
    },
    () => now,
  );
  const [a, b] = await Promise.all([cache.list(), cache.list()]);
  assert.deepEqual(new Set(a), new Set(b));
  assert.equal(a.length, 8);
  assert.equal(requested.length, 8);
  const key = a[0].split('/').pop()!;
  assert.match(key, /^random-[a-f0-9-]{36}$/);
  assert.equal(cache.image('1'), undefined);
  now += 48000;
  await cache.list();
  assert.ok(cache.image(key));
  now += 48000;
  assert.equal((await cache.list()).length, 3);
  assert.equal(cache.image(key), undefined);
  assert.equal(new Set(requested).size, 19);
  assert.equal(reads, 1);
  now += 48000;
  assert.equal((await cache.list()).length, 8);
});
test('random artwork retries unavailable catalogs, skips failed and duplicate images and refreshes hourly', async () => {
  let now = 0,
    reads = 0;
  const cache = randomArtwork(
    async (path) => {
      if (path === 'artist') {
        reads++;
        if (reads === 1) throw Error();
        return reads === 2 ? [artist(1), artist(2), artist(3)] : [];
      }
      if (path.includes('/1/')) throw Error();
      return Buffer.from([255, 216, 255, 217]);
    },
    () => now,
  );
  assert.deepEqual(await cache.list(), []);
  now += 301000;
  assert.equal((await cache.list()).length, 1);
  now += 3600001;
  assert.deepEqual(await cache.list(), []);
  assert.equal(reads, 3);
});

test('random mode serves opaque cached URLs and never accepts client-selected artist IDs', async (t) => {
  const db = new DatabaseSync(':memory:');
  migrate(db, token());
  const calls: string[] = [];
  const jpeg = Buffer.from([255, 216, 255, 217]);
  const app = await application(
    db,
    'https://example.org',
    {
      base: 'http://127.0.0.1:8686/',
      read: async (path) => {
        calls.push(path);
        return path === 'artist' ? [artist(123456)] : jpeg;
      },
    },
    'random',
  );
  t.after(async () => {
    await app.close();
    db.close();
  });
  const get = (url: string) =>
    app.inject({ url, headers: { host: 'example.org' } });
  const result = (await get('/api/v1/backdrops')).json();
  assert.equal(result.automatic, true);
  assert.equal(result.images.length, 1);
  assert.match(result.images[0], /^\/backdrops\/random-[a-f0-9-]{36}$/);
  assert.deepEqual((await get(result.images[0])).rawPayload, jpeg);
  assert.equal((await get('/backdrops/123456')).statusCode, 404);
  assert.deepEqual(calls, ['artist', 'mediacover/artist/123456/fanart.jpg']);
});
