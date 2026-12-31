import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import Fastify from 'fastify';
import { migrate } from './database.mts';
import { setupRegistry } from './setup.mts';
import { candidate } from './media.mts';
import {
  registerLibrarySync,
  indexedListings,
  revokeLibrarySync,
  playbackFor,
} from './library-sync.mts';
import { ApiError } from './auth.mts';
import type { AlbumStatus, Music } from '../shared/contracts.mts';
import type { Player, SyncStatus } from '../shared/library-sync.mts';

const artist = '11111111-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const group = '22222222-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const edition = '33333333-cccc-cccc-cccc-cccccccccccc';
const other = '44444444-dddd-dddd-dddd-dddddddddddd';
const title = 'Synthetic album';
const album: Music = {
  kind: 'album',
  id: '8',
  title,
  mbid: group,
  artistMbid: artist,
};
const evidence: AlbumStatus = {
  state: 'partial',
  profile: 'allowed',
  releaseMbid: edition,
  expected: 2,
  tracks: [
    { title: 'A', disc: 1, number: '1', duration: 60 },
    { title: 'B', disc: 1, number: '2', duration: 90 },
  ],
};
const secret = 'synthetic-library-token';
const api = '/api/v1/library-sync';

async function fixture(t: TestContext, source: Player = 'Plex') {
  const db = new DatabaseSync(':memory:');
  migrate(db, true);
  const app = Fastify();
  const nav = source === 'Navidrome',
    plex = source === 'Plex';
  const section = nav ? 'account' : plex ? '4' : 'a'.repeat(32);
  const state = {
    release: edition,
    artist,
    group,
    empty: false,
    offline: false,
    removed: false,
    tracks: 2,
    offsetSeconds: 0,
    member: 1,
    server: 'server12',
    pages: 0,
    delay: undefined as Promise<void> | undefined,
  };
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: URL, init: RequestInit) => {
    const url = new URL(input);
    const path = url.pathname.slice(1);
    calls.push(path);
    assert.ok(!url.href.includes(secret));
    const params = nav
      ? new URLSearchParams(String(init.body))
      : url.searchParams;
    if (nav) assert.equal(params.get('apiKey'), secret);
    else if (plex)
      assert.equal(new Headers(init.headers).get('x-plex-token'), secret);
    else
      assert.ok(
        new Headers(init.headers).get('authorization')?.includes(secret),
      );
    if (state.offline) throw Error(secret);
    const plexAlbum = {
      type: 'album',
      ratingKey: '8',
      title,
      librarySectionID: '4',
      parentGuid: 'mbid://' + state.artist,
      Guid: [
        { id: 'mbid://' + state.release },
        { id: 'musicbrainz://release-group/' + state.group },
      ],
    };
    const jellyAlbum = {
      Type: 'MusicAlbum',
      Id: '8',
      Name: title,
      ProviderIds: {
        MusicBrainzAlbum: state.release,
        MusicBrainzAlbumArtist: state.artist,
        MusicBrainzReleaseGroup: state.group,
      },
    };
    const navAlbum = {
      id: '8',
      name: title,
      artistId: '42',
      artists: [{ id: '42', musicBrainzId: state.artist }],
      musicBrainzId: state.release,
    };
    const tracks = Array.from({ length: state.tracks }, (_, i) => {
      const duration = (i === 0 ? 60 : 90) + state.offsetSeconds;
      return plex
        ? {
            type: 'track',
            ratingKey: String(i + 10),
            parentRatingKey: '8',
            parentIndex: 1,
            index: i + 1,
            duration: duration * 1000,
            Media: [{ Part: [{ size: 1000 }] }],
          }
        : nav
          ? {
              id: String(i + 10),
              albumId: '8',
              track: i + 1,
              duration,
              size: 100,
            }
          : {
              Id: String(i + 10),
              AlbumId: '8',
              Type: 'Audio',
              IndexNumber: i + 1,
              RunTimeTicks: duration * 10000000,
              LocationType: 'FileSystem',
            };
    });
    const ok = (payload: unknown) =>
      Response.json(
        plex
          ? { MediaContainer: payload }
          : nav
            ? { 'subsonic-response': { status: 'ok', ...(payload as object) } }
            : payload,
      );
    if (path === 'identity')
      return ok({ machineIdentifier: state.server, version: '1.2.3' });
    if (path === 'library/sections')
      return ok({
        Directory: state.removed
          ? []
          : [{ key: section, title: 'Music', type: 'artist' }],
      });
    if (path === 'System/Info/Public')
      return ok({
        ProductName: 'Jellyfin',
        Version: '10.1.2',
        Id: state.server,
      });
    if (path === 'Library/MediaFolders')
      return ok({
        Items: state.removed
          ? []
          : [{ Id: section, Name: 'Music', CollectionType: 'music' }],
      });
    if (path === 'rest/getMusicFolders')
      return ok({
        type: 'navidrome',
        serverVersion: '0.1.2',
        musicFolders: { musicFolder: state.removed ? [] : [{ id: 1 }] },
      });
    if (path === 'library/metadata/8') return ok({ Metadata: [plexAlbum] });
    if (path === 'library/metadata/8/children') return ok({ Metadata: tracks });
    if (path === 'rest/getAlbum')
      return ok({ album: { ...navAlbum, song: tracks } });
    if (path === 'Items' && params.get('IncludeItemTypes') === 'Audio')
      return ok({ Items: tracks });
    if (path === 'Items' && params.get('Ids') === '8')
      return ok({ Items: [jellyAlbum] });
    state.pages++;
    if (state.delay) await state.delay;
    if (path === 'library/sections/4/all')
      return ok({ Metadata: state.empty ? [] : [plexAlbum] });
    if (path === 'Items' && params.get('ParentId') === section)
      return ok({ Items: state.empty ? [] : [jellyAlbum] });
    if (path === 'rest/getAlbumList2')
      return ok({ albumList2: { album: state.empty ? [] : [navAlbum] } });
    throw Error('Unexpected route');
  });
  const service = candidate(
    source,
    'https://10.20.30.40/',
    secret,
    section,
    false,
  );
  const setup = setupRegistry(db, undefined, [service]);
  const removed: string[] = [];
  const controls = registerLibrarySync(
    app,
    db,
    (_req, level) => {
      if (state.member !== 1 && level !== 'user')
        throw new ApiError(403, 'Denied');
      return { id: state.member, username: 'synthetic' };
    },
    setup,
    (name) => removed.push(name),
  );
  t.after(async () => {
    await app.close();
    db.close();
  });
  async function status() {
    const r = await app.inject({ method: 'GET', url: api });
    assert.equal(r.statusCode, 200, r.body);
    assert.ok(!r.body.includes(secret));
    return r.json<SyncStatus>().services[0];
  }
  const write = async (mode: string, fields: Record<string, string> = {}) => {
    const row = await status();
    return app.inject({
      method: 'POST',
      url: api,
      payload: {
        mode,
        source,
        player: row.player,
        hours: String(row.hours),
        revision: row.revision,
        ...fields,
      },
    });
  };
  async function scan() {
    const res = await write('scan');
    assert.equal(res.statusCode, 200, res.body);
    await controls.idle();
    return status();
  }
  const availability = async () =>
    (await playbackFor(db, album, evidence, 1))?.[0];
  return {
    app,
    db,
    state,
    removed,
    calls,
    controls,
    scan,
    status,
    write,
    availability,
  };
}

for (const name of ['Plex', 'Jellyfin', 'Navidrome'] as const) {
  test(
    name +
      ' separates Lidarr import evidence, exact playable edition, partial tracks and untrusted identifiers',
    async (t) => {
      const { app, state, scan, availability, write, db, calls } =
        await fixture(t, name);
      const player =
        name === 'Plex'
          ? 'https://app.plex.tv'
          : 'https://music.example.org/base';
      assert.equal((await write('save', { player })).statusCode, 200);
      assert.equal((await scan()).albums, 1);
      const beforeBadges = calls.length;
      const listed = indexedListings(db, name, [
        { ...album, releaseMbid: edition },
        { ...album, artistMbid: other },
        { ...album, mbid: other },
      ]);
      assert.deepEqual([...listed], [artist + ':' + group]);
      assert.equal(calls.length, beforeBadges);
      const first = await availability();
      assert.equal(first?.state, 'playable');
      assert.ok(first?.link?.startsWith(api + '/open/'));
      const target = await app.inject({ url: first!.link! });
      assert.equal(target.statusCode, 302);
      assert.ok(String(target.headers.location).startsWith(player + '/'));
      assert.doesNotMatch(
        String(target.headers.location),
        /synthetic-library-token|10\.20\.30\.40/,
      );
      state.member = 2;
      assert.equal((await app.inject({ url: first!.link! })).statusCode, 404);
      assert.equal((await app.inject({ url: api })).statusCode, 403);
      state.member = 1;
      state.offsetSeconds = 10;
      assert.equal((await availability())?.reason, 'tracks');
      state.offsetSeconds = 0;
      state.artist = other;
      assert.notEqual((await availability())?.state, 'playable');
      state.artist = artist;
      state.tracks = 1;
      assert.equal((await availability())?.reason, 'tracks');
      state.tracks = 2;
      state.release = other;
      assert.notEqual((await availability())?.state, 'playable');
      await scan();
      assert.notEqual((await availability())?.state, 'playable');
      assert.equal((await app.inject({ url: first!.link! })).statusCode, 404);
      state.release = edition;
      state.artist = other;
      await scan();
      assert.equal((await availability())?.state, 'unknown');
      state.artist = artist;
      state.group = other;
      await scan();
      if (name !== 'Navidrome')
        assert.equal((await availability())?.state, 'unknown');
      state.group = group;
      state.empty = true;
      assert.equal((await scan()).albums, 0);
      assert.equal((await availability())?.state, 'unavailable');
      assert.equal(
        db.prepare('SELECT count(*) AS n FROM library_albums').get()?.n,
        0,
      );
    },
  );
}

test('a changed Plex server revokes a scanned share before reading any album from the replacement server', async (t) => {
  const { state, scan, removed, db, availability } = await fixture(t);
  await scan();
  const before = state.pages;
  state.server = 'differentServer';
  assert.equal((await scan()).state, 'removed');
  assert.equal(before, state.pages);
  assert.equal(await availability(), undefined);
  assert.equal(indexedListings(db, 'Plex', [album]).size, 0);
  assert.deepEqual(removed, ['Plex']);
  assert.equal(
    db.prepare('SELECT count(*) AS n FROM library_albums').get()?.n,
    0,
  );
});

for (const name of ['Plex', 'Jellyfin'] as const) {
  test(
    name +
      ' merges only selected libraries and de-duplicates server-wide identities',
    async (t) => {
      const plex = name === 'Plex';
      const sections = plex ? ['2', '3'] : ['a'.repeat(32), 'b'.repeat(32)];
      const calls: string[] = [];
      t.mock.method(globalThis, 'fetch', async (input: URL) => {
        const url = new URL(input);
        const section = plex
          ? url.pathname.split('/')[3]
          : url.searchParams.get('ParentId')!;
        calls.push(section);
        const ids = [section === sections[0] ? '1' : '2', '3'];
        return Response.json(
          plex
            ? {
                MediaContainer: {
                  Metadata: ids.map((ratingKey) => ({
                    ratingKey,
                    type: 'album',
                    librarySectionID: section,
                    title: 'Album ' + ratingKey,
                  })),
                },
              }
            : { Items: ids.map((Id) => ({ Id, Name: 'Album ' + Id })) },
        );
      });
      const service = candidate(
        name,
        'https://10.20.30.40/',
        secret,
        '',
        false,
      );
      const active = service.connect(sections.join(','));
      assert.deepEqual(
        (await active.browse('', ''))[0].items.map((item) => item.id),
        ['1', '2', '3'],
      );
      assert.deepEqual(calls.sort(), sections);
      assert.throws(() =>
        service.connect([sections[0], sections[0]].join(',')),
      );
      assert.throws(() =>
        candidate(
          name,
          'https://10.20.30.40/',
          secret,
          sections[0],
          false,
        ).connect(sections.join(',')),
      );
    },
  );
}

test('scan failures retain the last snapshot, stale evidence cannot open a player and removed shares revoke results', async (t) => {
  const { app, state, db, removed, scan, status, write, availability } =
    await fixture(t);
  for (const player of [
    'https://internal.lan',
    'http://app.plex.tv',
    'https://app.plex.tv/?token=abc',
    'https://other.example.org',
  ])
    assert.equal((await write('save', { player })).statusCode, 400);
  const original = await status();
  await write('save', { player: 'https://app.plex.tv' });
  assert.equal(
    (await write('scan', { revision: original.revision })).statusCode,
    409,
  );
  const first = await scan();
  assert.equal(first.changed, 1);
  assert.equal((await scan()).changed, 0);
  const link = (await availability())?.link;
  assert.ok(link);
  state.offline = true;
  const failed = await scan();
  assert.equal(failed.state, 'offline');
  assert.equal(failed.albums, 1);
  assert.equal((await availability())?.state, 'unknown');
  assert.equal((await app.inject({ url: link })).statusCode, 404);
  state.offline = false;
  await scan();
  db.exec('UPDATE library_sync SET checked=10');
  assert.equal((await availability())?.reason, 'stale');
  state.removed = true;
  assert.equal((await scan()).state, 'removed');
  assert.deepEqual(removed, ['Plex']);
  assert.equal(await availability(), undefined);
  assert.equal(
    db.prepare('SELECT count(*) AS n FROM library_albums').get()?.n,
    0,
  );
});

test('scheduled scans are opt-in, serialized and cancellable at page boundaries, and a revoked scope cannot commit a delayed scan', async (t) => {
  const { state, status, write, controls, db, calls } = await fixture(t);
  controls.tick();
  assert.equal(calls.length, 0);
  await write('save', { hours: '1' });
  let release!: () => void;
  state.delay = new Promise((resolve) => {
    release = resolve;
  });
  controls.tick();
  controls.tick();
  assert.equal((await status()).state, 'scanning');
  assert.equal((await write('full')).statusCode, 409);
  assert.equal((await write('cancel')).statusCode, 200);
  release();
  await controls.idle();
  assert.equal((await status()).albums, 0);
  state.delay = undefined;
  controls.tick();
  await controls.idle();
  assert.equal((await status()).albums, 0);
  db.exec('UPDATE library_sync SET attempted=1');
  controls.tick();
  await controls.idle();
  assert.equal((await status()).albums, 1);
  state.delay = new Promise((resolve) => {
    release = resolve;
  });
  await write('scan');
  revokeLibrarySync(db, 'Plex');
  release();
  await controls.idle();
  assert.equal((await status()).state, 'never');
  assert.equal(
    db.prepare('SELECT count(*) AS n FROM library_albums').get()?.n,
    0,
  );
});
