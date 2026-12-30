import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { migrate, token } from './database.mts';
import { application } from './server.mts';
import { mediaLibrary, mediaCandidates, type Library } from './media.mts';
import { lidarrCatalog } from './discover.mts';

const folder = 'a'.repeat(32);
const jpeg = Buffer.from([255, 216, 255, 217]);
for (const name of ['Plex', 'Jellyfin', 'Navidrome'] as const) {
  test(
    name +
      ' scopes listing, search, artist and cover reads to its configured server',
    async (t) => {
      const key = token(),
        requests: string[] = [];
      const server = createServer(async (req, res) => {
        const u = new URL(req.url!, 'http://127.0.0.1');
        const path = u.pathname;
        requests.push(path);
        const invalid = () => res.writeHead(400).end();
        if (!path.startsWith('/music/') || req.url!.includes(key))
          return invalid();
        if (name === 'Navidrome') {
          let raw = '';
          for await (const part of req) raw += part;
          const form = new URLSearchParams(raw);
          if (
            req.method !== 'POST' ||
            form.get('apiKey') !== key ||
            form.has('p') ||
            form.get('v') !== '1.16.1'
          )
            return invalid();
          const entry = {
            id: '8',
            name: 'Moon',
            artist: 'Sky',
            artistId: '4',
            coverArt: 'al-8',
          };
          const ok = (data: object) =>
            res.end(
              JSON.stringify({
                'subsonic-response': { status: 'ok', ...data },
              }),
            );
          if (path.endsWith('/getAlbumList2') && form.get('type') === 'newest')
            return ok({ albumList2: { album: [entry] } });
          if (path.endsWith('/search3') && form.get('query') === 'Sky & Moon')
            return ok({
              searchResult3: {
                album: [entry],
                artist: [{ id: '4', name: 'Sky' }],
              },
            });
          if (path.endsWith('/getArtist') && form.get('id') === '4')
            return ok({ artist: { album: [entry] } });
          if (path.endsWith('/getCoverArt') && form.get('id') === 'al-8')
            return res.end(jpeg);
          return invalid();
        }
        if (req.method !== 'GET') return invalid();
        if (name === 'Plex') {
          if (req.headers['x-plex-token'] !== key) return invalid();
          if (path === '/music/library/metadata/8/thumb') return res.end(jpeg);
          if (
            ![
              '/music/library/sections/2/all',
              '/music/library/metadata/4/children',
            ].includes(path)
          )
            return invalid();
          if (
            u.searchParams.has('title') &&
            u.searchParams.get('title') !== 'Sky & Moon'
          )
            return invalid();
          return res.end(
            JSON.stringify({
              MediaContainer: {
                Metadata: [
                  u.searchParams.get('type') === '8'
                    ? { type: 'artist', ratingKey: '4', title: 'Sky' }
                    : {
                        ratingKey: '8',
                        type: 'album',
                        title: 'Moon',
                        parentTitle: 'Sky',
                        parentRatingKey: '4',
                        thumb: 'https://ignored.invalid',
                      },
                ],
              },
            }),
          );
        }
        if (!req.headers.authorization?.includes('Token="' + key + '"'))
          return invalid();
        if (path === '/music/Items/8/Images/Primary') return res.end(jpeg);
        if (u.searchParams.get('ParentId') !== folder) return invalid();
        if (
          u.searchParams.has('AlbumArtistIds') &&
          u.searchParams.get('AlbumArtistIds') !== '4'
        )
          return invalid();
        if (
          path === '/music/Artists/AlbumArtists' &&
          u.searchParams.get('SearchTerm') === 'Sky & Moon'
        )
          return res.end(JSON.stringify({ Items: [{ Name: 'Sky', Id: '4' }] }));
        if (
          path === '/music/Items' &&
          u.searchParams.get('IncludeItemTypes') === 'MusicAlbum'
        )
          return res.end(
            JSON.stringify({
              Items: [
                {
                  Name: 'Moon',
                  Id: '8',
                  AlbumArtist: 'Sky',
                  AlbumArtists: [{ Id: '4' }],
                },
              ],
            }),
          );
        return invalid();
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      t.after(() => {
        server.closeAllConnections();
        server.close();
      });
      const addr = server.address();
      assert(addr && typeof addr !== 'string');
      const library = mediaLibrary(
        name,
        'http://127.0.0.1:' + addr.port + '/music',
        key,
        name === 'Plex' ? '2' : folder,
      );
      const recent = await library.browse('', '');
      assert.equal(recent[0].items[0].title, 'Moon');
      assert.equal(recent[1].items[0].title, 'Sky');
      assert.equal(
        (await library.browse('Sky & Moon', ''))[1].items[0].id,
        '4',
      );
      assert.equal((await library.browse('', '4'))[0].items[0].artist, 'Sky');
      assert.deepEqual(await library.image(recent[0].items[0].art!), jpeg);
      const count = requests.length;
      await assert.rejects(library.image('../config'));
      await assert.rejects(library.browse('', '../config'));
      assert.equal(requests.length, count);
    },
  );
}

test('media destinations require scoped credentials and explicit HTTP opt-in per source', () => {
  for (const base of [
    'http://192.168.1.4/',
    'http://plex.home.arpa/',
    'https://example..org/',
    'https://localhost/',
    'https://0x0a000001/',
    'https://jellyfin/',
    'https://10.0.0.1/?key=bad',
    'https://u:p@10.0.0.1/',
    'http://169.254.169.254/',
  ])
    assert.throws(() => mediaLibrary('Plex', base, 'test', '1'));
  assert.throws(() =>
    mediaLibrary(
      'Plex',
      'https://example.org/',
      'test',
      '1',
      false,
      undefined,
      'other.example.org',
    ),
  );
  assert.throws(() => mediaLibrary('Jellyfin', 'https://10.0.0.1/', 'test'));
  assert.throws(() => mediaCandidates({ PLEX_URL: 'https://10.0.0.1/' }));
  assert.deepEqual(mediaCandidates({}), []);
});

test('Lidarr catalog and shuffle share one read, suppress private fields and scope discographies', async () => {
  const calls: string[] = [];
  const title = 'Starlight';
  const release = {
    id: 3,
    title,
    artistId: 4,
    foreignAlbumId: 'BACDC531-AC2F-4123-89BF-6E7AEE422CAA',
    releaseDate: '2023-03-10',
    images: [{ coverType: 'cover' }],
  };
  const { artworkRead, library } = lidarrCatalog(async (path, params) => {
    calls.push(path);
    if (path === 'artist')
      return [4, 5].map((id) => ({
        id,
        artistName: 'Sky',
        path: 'secret',
        disambiguation: String(id),
        lastAlbum: release,
        images: [{ coverType: 'fanart', url: 'private' }],
      }));
    assert.deepEqual(params, { artistId: '4' });
    return [release, { ...release, artistId: 5 }];
  });
  const [feed] = await Promise.all([
    library.browse('', ''),
    artworkRead('artist'),
  ]);
  assert.equal(feed[0].items.length, 1);
  assert.equal(feed[0].items[0].mbid, release.foreignAlbumId.toLowerCase());
  assert.doesNotMatch(JSON.stringify(feed), /secret|private/);
  assert.equal((await library.browse('Sky', ''))[0].items.length, 2);
  assert.equal((await library.browse('star', ''))[1].items[0].title, title);
  assert.equal((await library.browse('', '4'))[0].items.length, 1);
  await assert.rejects(library.browse('', '42'));
  assert.deepEqual(calls, ['artist', 'album']);
});

test('Discover requires a session, scopes images and artist IDs and keeps health tests admin-only', async (t) => {
  const db = new DatabaseSync(':memory:');
  migrate(db, true);
  const origin = 'http://127.0.0.1:5056';
  let reads = 0;
  const library: Library = {
    name: 'Plex',
    browse: async (q) => {
      reads++;
      if (q === 'fail') throw Error('sensitive metadata');
      return [
        {
          title: 'Albums',
          items:
            q === 'empty'
              ? []
              : [
                  {
                    kind: 'album',
                    title: 'Summer',
                    artistId: '5',
                    art: '3',
                    id: '3',
                  },
                ],
        },
      ];
    },
    image: async () => jpeg,
  };
  const app = await application(db, origin, undefined, '', [library]);
  t.after(async () => {
    await app.close();
    db.close();
  });
  let cookie = '',
    csrf = '';
  const call = (path: string, payload?: object) =>
    app.inject({
      method: payload ? 'POST' : 'GET',
      url: '/api/v1/' + path,
      headers: {
        host: new URL(origin).host,
        origin,
        cookie,
        'x-csrf-token': csrf,
      },
      payload,
    });
  const browse = (query = '', artist = '') =>
    call('discover', { source: 'Plex', query, artist });
  assert.equal((await browse()).statusCode, 401);
  assert.equal((await call('art/Plex-3')).statusCode, 401);
  const signup = await call('signup', {
    username: 'operator',
    password: token(),
  });
  cookie = String(signup.headers['set-cookie']).split(';')[0];
  assert.equal((await browse()).statusCode, 403);
  csrf = (await call('session')).json().csrf;
  assert.equal(
    (await call('libraries/test', { source: 'Plex' })).statusCode,
    200,
  );
  db.exec("UPDATE users SET role='listener'");
  assert.equal(
    (await call('libraries/test', { source: 'Plex' })).statusCode,
    403,
  );
  assert.equal((await browse('', '5')).statusCode, 404);
  assert.equal((await call('art/Plex-3')).statusCode, 404);
  assert.equal((await browse('x'.repeat(101))).statusCode, 400);
  assert.equal(
    (await browse()).json().shelves[0].items[0].art,
    '/api/v1/art/Plex-3',
  );
  await browse();
  assert.equal(reads, 2);
  assert.equal((await browse('', '5')).statusCode, 200);
  assert.deepEqual((await call('art/Plex-3')).rawPayload, jpeg);
  assert.deepEqual((await browse('empty')).json().shelves, []);
  const failed = await browse('fail');
  assert.equal(failed.statusCode, 503);
  assert.doesNotMatch(failed.body, /sensitive/);
});
