import assert from 'node:assert/strict';
import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import type { Music } from '../shared/contracts.mts';
import { accounts } from './auth.mts';
import { digest, migrate } from './database.mts';
import { registerCatalogArt } from './catalog-art.mts';
import { registerDiscover } from './discover.mts';
import { preferences } from './preferences.mts';

const artist = 'aaaaaaaa-1111-1111-1111-111111111111';
const group = 'bbbbbbbb-2222-2222-2222-222222222222';
const album: Music = {
  kind: 'album',
  title: 'Fixture',
  id: '8',
  mbid: group,
  artistMbid: artist,
  genres: ['Jazz'],
};
const musician: Music = {
  kind: 'artist',
  title: 'Fixture artist',
  id: '6',
  mbid: artist,
};
// One neutral grayscale pixel with one quantization table and a pair of
// single-symbol Huffman tables (DC difference zero and end-of-block).
function jpeg(width = 1) {
  const table = (id: number) => [id, 1, ...Array(15).fill(0), 0];
  return Buffer.from([
    0xff,
    0xd8,
    0xff,
    0xdb,
    0,
    67,
    0,
    ...Array(64).fill(1),
    0xff,
    0xc0,
    0,
    11,
    8,
    0,
    1,
    width >> 8,
    width & 255,
    1,
    1,
    0x11,
    0,
    0xff,
    0xc4,
    0,
    38,
    ...table(0),
    ...table(0x10),
    0xff,
    0xda,
    0,
    8,
    1,
    1,
    0,
    0,
    63,
    0,
    0x3f,
    0xff,
    0xd9,
  ]);
}
async function fixture(t: TestContext, enabled = true) {
  const db = new DatabaseSync(':memory:');
  migrate(db, true);
  db.exec("INSERT INTO users VALUES(1,'listener','hash','listener',1)");
  db.prepare('INSERT INTO sessions VALUES(?,1,?,?)').run(
    digest('session'),
    Date.now(),
    Date.now(),
  );
  const dir = mkdtempSync(join(tmpdir(), 'lidseerr-covers-'));
  const base = join(dir, 'catalog-art');
  const file = join(base, 'album', group + '.jpg');
  for (const kind of ['album', 'artist'])
    mkdirSync(join(base, kind), { recursive: true, mode: 0o700 });
  writeFileSync(file, jpeg(), { mode: 0o600 });
  writeFileSync(join(base, 'artist', artist + '.jpg'), jpeg(), { mode: 0o600 });
  const app = Fastify();
  t.after(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await app.register(cookie);
  await app.register(rateLimit, { global: false });
  const user = accounts(app, db, false);
  const options = { cache: true };
  const art = registerCatalogArt(
    app,
    db,
    user,
    enabled ? dir : undefined,
    () => options.cache,
  );
  const get = (url: string, signedIn = true) =>
    app.inject({
      url,
      headers: { cookie: signedIn ? 'lidseerr-dev=session' : '' },
    });
  return { db, dir, base, file, get, art, options, app, user };
}

test('Discover includes local fallback references, clears only requested caches and revokes old links on disconnect', async (t) => {
  const { app, db, get, user, art } = await fixture(t);
  const discovery = registerDiscover(
    app,
    user,
    [
      {
        name: 'Lidarr',
        browse: async () => [
          { title: 'Test', items: [{ ...album, art: 'upstream' }, musician] },
        ],
        image: async () => {
          throw Error('No provider image');
        },
      },
    ],
    undefined,
    undefined,
    {
      db,
      catalogArt: art,
      scope: () => undefined,
      options: () => preferences(db),
    },
  );
  const result = await app.inject({
    method: 'POST',
    url: '/api/v1/discover',
    headers: {
      cookie: 'lidseerr-dev=session',
      'x-csrf-token': digest('csrf:session'),
    },
    payload: { source: 'Lidarr', query: '', artist: '' },
  });
  assert.equal(result.statusCode, 200, result.body);
  const [release, artist] = result.json().shelves[0].items;
  assert.equal((await get(release.art)).statusCode, 404);
  assert.equal(artist.art, undefined);
  for (const row of [release, artist])
    assert.deepEqual((await get(row.fallbackArt)).rawPayload, jpeg());
  assert.deepEqual(discovery.statistics(), {
    images: 2,
    feeds: 1,
    sources: ['Lidarr'],
  });
  discovery.clearCache('images');
  assert.deepEqual(discovery.statistics(), {
    images: 0,
    feeds: 1,
    sources: ['Lidarr'],
  });
  await get(release.fallbackArt);
  discovery.clearCache('feeds');
  assert.equal(discovery.statistics().images, 1);
  discovery.removeLibrary('Lidarr');
  assert.equal((await get(release.fallbackArt)).statusCode, 404);
});

test('artwork requires explicit managed storage and trusted artist and album identities', async (t) => {
  const { art, get } = await fixture(t, false);
  assert.equal(art.fallback(album), undefined);
  assert.equal(
    (await get('/api/v1/catalog-art/' + group + '.jpg')).statusCode,
    404,
  );
});
test('cached artwork obeys current membership and block rules, including artist and genre blocks on a group', async (t) => {
  const { art, get, db } = await fixture(t);
  const link = art.fallback({ ...album, mbid: group.toUpperCase() })!;
  assert.ok(link.startsWith('/api/v1/catalog-art/'));
  assert.ok(!link.includes(group));
  assert.equal((await get(link, false)).statusCode, 401);
  const result = await get(link);
  assert.equal(result.statusCode, 200);
  assert.deepEqual(result.rawPayload, jpeg());
  assert.equal(result.headers['content-type'], 'image/jpeg');
  assert.equal(result.headers['cache-control'], 'no-store');
  assert.equal(result.headers['cross-origin-resource-policy'], 'same-origin');
  assert.equal(result.headers['x-content-type-options'], 'nosniff');
  assert.equal(art.size(), 1);
  for (const [kind, target] of [
    ['group', group],
    ['artist', artist],
    ['tag', 'jazz'],
  ]) {
    db.prepare(
      "INSERT INTO music_blocks(kind,target,label,reason,created) VALUES(?,?,'blocked','fixture',1)",
    ).run(kind, target);
    assert.equal((await get(link)).statusCode, 404);
    db.exec('DELETE FROM music_blocks');
    assert.equal((await get(link)).statusCode, 200);
  }
  db.exec('UPDATE users SET enabled=0');
  assert.equal((await get(link)).statusCode, 401);
});
test('malformed, oversized, missing and linked files cannot be served even after caching', async (t) => {
  const { art, base, dir, file, get } = await fixture(t);
  for (const mbid of [
    '',
    '../album/' + group,
    group + '?secret=true',
    'https://example.org/' + group,
  ])
    assert.equal(art.fallback({ ...album, mbid }), undefined);
  assert.equal(art.fallback({ ...album, artistMbid: undefined }), undefined);
  const link = art.fallback(album)!;
  assert.equal((await get(link)).statusCode, 200);
  const outside = join(dir, 'outside.jpg');
  renameSync(file, outside);
  assert.equal((await get(link)).statusCode, 404);
  symlinkSync(outside, file);
  assert.equal(art.fallback(album), undefined);
  assert.equal((await get(link)).statusCode, 404);
  unlinkSync(file);
  linkSync(outside, file);
  assert.equal((await get(link)).statusCode, 404);
  unlinkSync(file);
  for (const bytes of [
    jpeg(5000),
    jpeg().subarray(0, -2),
    Buffer.alloc(2000001),
    Buffer.from('<svg><script>alert("secret")</script></svg>'),
    Buffer.concat([jpeg(), Buffer.from('private')]),
  ]) {
    writeFileSync(file, bytes, { mode: 0o600 });
    assert.equal((await get(link)).statusCode, 404);
  }
  writeFileSync(file, jpeg());
  chmodSync(file, 0o666);
  assert.equal((await get(link)).statusCode, 404);
  chmodSync(file, 0o600);
  assert.equal((await get(link)).statusCode, 200);
  renameSync(join(base, 'album'), join(dir, 'outside'));
  symlinkSync(join(dir, 'outside'), join(base, 'album'));
  assert.equal((await get(link)).statusCode, 404);
  renameSync(base, join(dir, 'linked'));
  symlinkSync(join(dir, 'linked'), base);
  assert.equal(art.fallback(musician), undefined);
});
test('cache eviction leaves references intact, revocation invalidates them and storage stays bounded', async (t) => {
  const { art, base, get, options } = await fixture(t);
  const original = art.fallback(musician)!;
  assert.equal((await get(original)).statusCode, 200);
  for (let i = 0; i < 17; i++) {
    const mbid = artist.slice(0, -2) + String(i).padStart(2, '0');
    writeFileSync(join(base, 'artist', mbid + '.jpg'), jpeg(), { mode: 0o600 });
    assert.equal(
      (await get(art.fallback({ ...musician, mbid })!)).statusCode,
      200,
    );
  }
  assert.equal(art.size(), 16);
  art.clear();
  assert.equal(art.size(), 0);
  options.cache = false;
  assert.equal((await get(original)).statusCode, 200);
  assert.equal(art.size(), 0);
  art.revoke();
  const fresh = art.fallback(musician)!;
  assert.notEqual(fresh, original);
  assert.equal((await get(original)).statusCode, 404);
  assert.equal((await get(fresh)).statusCode, 200);
});
