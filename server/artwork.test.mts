import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { application } from './server.mts';
import { artworkSources, loadArt } from './artwork.mts';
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
