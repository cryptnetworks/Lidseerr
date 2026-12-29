import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError } from './auth.mts';
import { lookup, lookupArtist, validSearch } from './lookup.mts';
import type { Music } from '../shared/contracts.mts';

const owner = 'abced123-4567-4123-abcd-312312312312';
const twin = 'abced123-4567-4123-abcd-312312312314';
const group = 'abced123-4567-4123-abcd-312312312315';
const secondGroup = 'abced123-4567-4123-abcd-312312312316';
const privateMarker = 'private.invalid';
const artist = {
  id: 0,
  artistName: 'Test Ensemble',
  foreignArtistId: owner.toUpperCase(),
  artistType: 'Group',
  disambiguation: 'Quartet',
  genres: ['Folk'],
  images: [{ coverType: 'poster', url: 'https://' + privateMarker }],
  path: '/' + privateMarker,
};
const other = { ...artist, foreignArtistId: twin, disambiguation: 'Choir' };
const album = {
  id: 0,
  title: 'North',
  foreignAlbumId: group.toUpperCase(),
  albumType: 'Album',
  releaseDate: '2022-09-01T00:00:00Z',
  secondaryTypes: ['Live'],
  artist,
  disambiguation: 'Stage recording',
  remoteCover: 'https://' + privateMarker,
  images: [{ coverType: 'cover' }],
};
const selected: Music = {
  kind: 'artist',
  id: owner,
  mbid: owner,
  title: 'Stale artist name',
};
const failed = (status: number) => (e: unknown) =>
  e instanceof ApiError &&
  e.statusCode === status &&
  !e.message.includes(privateMarker);

test('accepts ordinary music titles and rejects reserved syntax before external lookup', async () => {
  for (const name of [
    'AC/DC',
    'Björk & Friends',
    'P!nk',
    'Simon’s Song (live)',
    '冬の歌',
    'A'.repeat(100),
  ])
    assert.ok(validSearch(name));
  for (const term of [
    '',
    '  ',
    'a'.repeat(101),
    'a\n',
    '\tTitle',
    'a\u202eb',
    '<script>',
    'https://host',
    'http: /x',
    'example.org',
    '//host',
    '192.168.1.2',
    'localhost:8080',
    '../test',
    'Music%3Afile',
    'mbid:' + owner,
    ' Lidarr: 1',
    'LIDARRID:12',
    'ID:3',
    'group: ' + owner,
    'ＭＢＩＤ：' + owner,
    'artist: 2',
    'album: 4',
  ]) {
    let calls = 0;
    await assert.rejects(
      lookup(async () => {
        calls++;
        return [];
      }, term),
      failed(400),
    );
    assert.equal(calls, 0);
  }
});

test('keeps distinct namesakes and release groups with the same title, canonicalizes MBIDs and strips remote artwork URLs', async () => {
  const routes: string[] = [];
  const [artists, albums] = await lookup(async (route, params) => {
    routes.push(route);
    assert.deepEqual(params, { term: 'North & South' });
    return route === 'artist/lookup'
      ? [artist, other]
      : [album, { ...album, foreignAlbumId: secondGroup, artist: other }];
  }, ' North & South ');
  assert.deepEqual(routes, ['artist/lookup', 'album/lookup']);
  assert.deepEqual(
    artists.items.map((i) => [i.id, i.mbid, i.detail, i.type]),
    [
      [owner, owner, 'Quartet', 'Group'],
      [twin, twin, 'Choir', 'Group'],
    ],
  );
  assert.deepEqual(
    albums.items.map((i) => [i.id, i.mbid, i.artistId, i.artistMbid]),
    [
      [group, group, owner, owner],
      [secondGroup, secondGroup, twin, twin],
    ],
  );
  const first = albums.items[0];
  assert.equal(first.detail, 'Stage recording');
  assert.equal(first.year, 2022);
  assert.deepEqual(first.secondaryTypes, ['Live']);
  assert.ok(
    [...artists.items, ...albums.items].every(
      (item) => !item.art && !item.localId,
    ),
  );
  assert.ok(!JSON.stringify([artists, albums]).includes(privateMarker));
});

test('distinguishes no matches from unavailable, malformed or conflicting results', async () => {
  const empty = await lookup(async () => [], 'Absent');
  assert.equal(empty.flatMap((s) => s.items).length, 0);
  await assert.rejects(
    lookup(async () => {
      throw Error(privateMarker);
    }, 'North'),
    failed(502),
  );
  for (const response of [
    null,
    {},
    [null],
    [{}],
    [artist, artist],
    [{ ...artist, foreignArtistId: 'malformed' }],
    [{ ...artist, foreignArtistId: '00000000-0000-0000-0000-000000000000' }],
    [{ ...artist, id: '1/../2' }],
  ]) {
    await assert.rejects(
      lookup(
        async (path) => (path === 'artist/lookup' ? response : []),
        'North',
      ),
      failed(502),
    );
  }
  for (const row of [
    { ...album, artist: null },
    { ...album, foreignAlbumId: '' },
    { ...album, title: ' ' },
    { ...album, artistId: 6, artist: { ...artist, id: 5 } },
  ]) {
    await assert.rejects(
      lookup(async (path) => (path === 'album/lookup' ? [row] : []), 'North'),
      failed(502),
    );
  }
});

test('uses an authoritative local artist ID and only forms artwork keys for positive local IDs', async () => {
  const local = { ...artist, id: 7 };
  const [artists] = await lookup(
    async (path) => (path === 'artist/lookup' ? [local] : []),
    'North',
  );
  assert.equal(artists.items[0].art, 'poster-7');
  const [discography] = await lookupArtist(
    async (path, params) => {
      if (path === 'artist/lookup') {
        assert.deepEqual(params, { term: 'mbid:' + owner });
        return [local];
      }
      assert.equal(path, 'album');
      assert.deepEqual(params, { artistId: '7' });
      return [{ ...album, id: 10, artistId: 7, artist: undefined }];
    },
    { ...selected, localId: '99' },
  );
  const item = discography.items[0];
  assert.equal(item.artistId, owner);
  assert.equal(item.localId, '10');
  assert.equal(item.art, 'album-10');
  assert.equal(discography.title, 'Discography');
  for (const row of [
    { ...album, artistId: 3 },
    { ...album, artist: other, artistId: 7 },
    { ...album, artist: undefined },
  ]) {
    await assert.rejects(
      lookupArtist(
        async (path) => (path === 'artist/lookup' ? [local] : [row]),
        selected,
      ),
      failed(502),
    );
  }
});

test('remote album candidates require an exact artist MBID even on an identical display name', async () => {
  const wrong = { ...album, foreignAlbumId: secondGroup, artist: other };
  const [matches] = await lookupArtist(async (path, params) => {
    if (path === 'artist/lookup') return [artist];
    assert.equal(path, 'album/lookup');
    assert.deepEqual(params, { term: artist.artistName });
    return [wrong, album];
  }, selected);
  assert.equal(matches.title, 'Matching Albums');
  assert.deepEqual(
    matches.items.map((i) => i.id),
    [group],
  );
  const empty = await lookupArtist(
    async (path) => (path === 'artist/lookup' ? [artist] : [wrong]),
    selected,
  );
  assert.equal(empty.flatMap((s) => s.items).length, 0);
});

test('direct lookup rejects conflicting artist identities and never forwards a reserved artist title', async () => {
  for (const found of [[other], [artist, other]]) {
    await assert.rejects(
      lookupArtist(async () => found, selected),
      failed(502),
    );
  }
  for (const found of [
    [],
    [{ ...artist, artistName: 'mbid:' + twin }],
    [{ ...artist, artistName: 'https://' + privateMarker }],
  ]) {
    const calls: string[] = [];
    assert.deepEqual(
      await lookupArtist(async (path) => {
        calls.push(path);
        return found;
      }, selected),
      [],
    );
    assert.deepEqual(calls, ['artist/lookup']);
  }
});
