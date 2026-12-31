import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import Fastify from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { migrate } from './database.mts';
import { lidarrCatalog, registerDiscover } from './discover.mts';
import { previewRead } from '../tools/preview-catalog.mts';
import { preferences } from './preferences.mts';
import { shelf, type Library } from './media.mts';
import { catalogInfo } from './catalog-info.mts';
import { albumIdentity, artistIdentity } from './catalog-scan.mts';
import type { Discovery, Music, Shelf } from '../shared/contracts.mts';

const artist = '00000001-a58e-42a7-b26e-148c2152e372';
const other = '00000003-a58e-42a7-b26e-148c2152e372';
const group = '0000000a-a58e-42a7-b26e-148c2152e372';
const edition = '00000079-a58e-42a7-b26e-148c2152e372';
const album: Music = {
  kind: 'album',
  id: 'a1',
  title: 'Winter Sky',
  artist: 'Soft Focus',
  artistId: 'u1',
  mbid: group,
  artistMbid: artist,
  art: 'localCover',
};

async function fixture(
  t: TestContext,
  browse: Library['browse'],
  lidarr = true,
) {
  const db = new DatabaseSync(':memory:');
  migrate(db, true);
  db.exec(
    "INSERT INTO users VALUES(1,'member','hash','listener',1),(2,'private-name','hash','listener',1)",
  );
  const app = Fastify();
  await app.register(rateLimit, { global: false });
  const calls: string[] = [];
  const media: Library = {
    name: 'Navidrome',
    browse: async (q, a) => {
      calls.push('Navidrome');
      return browse(q, a);
    },
    image: async () => Buffer.from([255, 216, 255, 217]),
  };
  const catalog = lidarr
    ? lidarrCatalog(async (path, params) => {
        calls.push(path);
        return previewRead(path, params);
      })
    : undefined;
  const controls = registerDiscover(
    app,
    () => ({ id: 1, role: 'listener', username: 'member' }),
    catalog ? [media, catalog.library] : [media],
    catalog,
    () => 1,
    {
      db,
      options: () => preferences(db),
      scope: () => (lidarr ? 'fixture' : undefined),
    },
  );
  t.after(async () => {
    await app.close();
    db.close();
  });
  const send = (path: string, payload: Record<string, string>) =>
    app.inject({ url: '/api/v1/' + path, method: 'POST', payload });
  const get = async (query = 'Winter Sky', source = 'All', artist = '') => {
    const r = await send('discover', { query, source, artist });
    assert.equal(r.statusCode, 200, r.body);
    return r.json<Discovery>();
  };
  return { db, app, controls, send, get, calls };
}
const flatten = (r: Discovery) => r.shelves.flatMap((s) => s.items);

test('one search yields a requestable Lidarr card with local cover and exact library signal, preserving namesakes and unmatched items', async (t) => {
  const { get, send, calls, controls, app } = await fixture(t, async () => [
    shelf('Albums', [
      album,
      { ...album, id: 'a2', artistMbid: other },
      { ...album, id: 'a3', mbid: undefined },
    ]),
  ]);
  const feed = await get();
  assert.equal(feed.source, 'Lidarr');
  const items = flatten(feed);
  assert.equal(items.length, 4);
  assert.deepEqual(calls.sort(), [
    'Navidrome',
    'album/lookup',
    'artist/lookup',
  ]);
  const match = items.find((i) => i.mbid === group && i.artistMbid === artist)!;
  assert.equal(match.id, group);
  assert.equal(match.source, 'Lidarr');
  assert.equal(match.library, 'Navidrome');
  assert.equal(match.availability, undefined);
  assert.equal(match.art, '/api/v1/art/Navidrome-localCover');
  assert.equal((await app.inject({ url: match.art! })).statusCode, 200);
  assert.equal(
    items.find((i) => i.mbid !== group && i.source === 'Lidarr')?.library,
    undefined,
  );
  assert.deepEqual(
    items.filter((i) => i.source === 'Navidrome').map((i) => i.id),
    ['a2', 'a3'],
  );
  const selection = { id: match.id, artist, group, source: match.source! };
  assert.equal(controls.resolveAlbum(selection).title, 'Winter Sky');
  assert.throws(() => controls.resolveAlbum({ ...selection, id: 'a1' }));
  assert.throws(() =>
    controls.resolveAlbum({ ...selection, source: 'Navidrome' }),
  );
  const direct = await get('Winter Sky', 'Lidarr');
  assert.ok(!flatten(direct).some((i) => i.library || i.art));
  assert.equal(calls.length, 3);
  const verified = await send('album', selection);
  assert.equal(verified.json().state, 'partial');
  const refreshed = flatten(await get());
  assert.equal(refreshed.find((i) => i.id === group)?.availability, 'Partial');
  assert.equal(refreshed.find((i) => i.id === 'a2')?.availability, undefined);
});

test('Discover home merges artists, retains local-only music and routes artist navigation to the owning library', async (t) => {
  const artistCard: Music = {
    kind: 'artist',
    id: 'n1',
    title: 'Soft Focus',
    mbid: artist,
  };
  const { get, send } = await fixture(t, async (_q, a) => [
    shelf('Recently Added', [
      {
        ...album,
        id: 'only',
        artistId: 'x22',
        mbid: undefined,
        artistMbid: undefined,
      },
    ]),
    shelf('Artists', a ? [] : [artistCard]),
  ]);
  const feed = await get('');
  assert.ok(feed.shelves.some((s) => s.title === 'Recently Added'));
  assert.ok(flatten(feed).every((c) => c.source));
  const matched = flatten(feed).filter(
    (c) => c.kind === 'artist' && c.mbid === artist,
  );
  assert.equal(matched.length, 1);
  assert.equal(matched[0].source, 'Lidarr');
  assert.equal(matched[0].library, 'Navidrome');
  assert.equal(
    flatten(await get('', 'Navidrome', 'x22'))[0].source,
    'Navidrome',
  );
  assert.equal(
    (await send('discover', { query: '', source: 'All', artist: 'x22' }))
      .statusCode,
    400,
  );
});

test('a release MBID joins the known monitored edition with an exact artist only, never a group or display name', async (t) => {
  const { get } = await fixture(t, async () => [
    shelf('Albums', [
      { ...album, mbid: undefined, releaseMbid: edition },
      {
        ...album,
        id: 'wrong-credit',
        artistMbid: other,
        mbid: undefined,
        releaseMbid: edition,
      },
      { ...album, id: 'wrong-group', mbid: other, releaseMbid: edition },
      { ...album, id: 'wrong-edition', mbid: undefined, releaseMbid: group },
    ]),
  ]);
  const items = flatten(await get());
  assert.equal(items.find((i) => i.id === group)?.library, 'Navidrome');
  assert.deepEqual(
    items.filter((i) => i.source === 'Navidrome').map((i) => i.id),
    ['wrong-credit', 'wrong-group', 'wrong-edition'],
  );
});

test('pending and approved badges stay scoped to group, artist and target after a recent missing-files check', async (t) => {
  const { get, send, db } = await fixture(t, async () => [
    shelf('Albums', [album]),
  ]);
  await get();
  await send('album', { source: 'Lidarr', id: group, artist, group });
  db.prepare(
    "INSERT INTO album_snapshots VALUES(1,?,?,NULL,'Sky','Test',?)",
  ).run(group, artist, Date.now());
  db.prepare("INSERT INTO requests VALUES(1,?,1,2,?,'pending',NULL)").run(
    group,
    Date.now(),
  );
  db.exec(
    "INSERT INTO request_context(requestId,scope,revision,type) VALUES(1,'fixture',1,'Album')",
  );
  const current = async () => {
    const feed = await get();
    assert.doesNotMatch(JSON.stringify(feed), /private-name/);
    return flatten(feed).find((i) => i.id === group)?.availability;
  };
  assert.equal(await current(), 'Pending');
  db.exec("UPDATE requests SET decision='approved',processing='queued'");
  assert.equal(await current(), 'Approved');
  db.exec("UPDATE request_context SET scope='other'");
  assert.equal(await current(), 'Partial');
  db.exec("UPDATE request_context SET scope='fixture'");
  db.prepare('UPDATE album_snapshots SET artistMbid=?').run(other);
  assert.equal(await current(), 'Partial');
});

test('single-source outages retain useful results, reject invalid search before dispatch and scope access changes to current shares', async (t) => {
  const { send, get, calls } = await fixture(t, async (q) => {
    if (q === 'Winter Sky') throw Error('private error');
    return [shelf('Albums', [album])];
  });
  assert.equal(
    (
      await send('discover', {
        source: 'All',
        query: 'mbid:' + group,
        artist: '',
      })
    ).statusCode,
    400,
  );
  assert.deepEqual(calls, []);
  const first = await get();
  assert.deepEqual(first.unavailable, ['Navidrome']);
  assert.ok(flatten(first).every((i) => i.source === 'Lidarr'));
  assert.doesNotMatch(JSON.stringify(first), /private error/);
  const second = await get('outage');
  assert.deepEqual(second.unavailable, ['Lidarr']);
  assert.equal(flatten(second)[0].source, 'Navidrome');
  const only = await fixture(t, async () => [shelf('Albums', [album])], false);
  assert.equal((await only.get()).source, 'Navidrome');
});

test('stale cards, covers and in-flight results cannot bypass blocks or playback-provider changes', async (t) => {
  let release!: (shelves: Shelf[]) => void;
  let markStarted!: () => void;
  const delivery = new Promise<Shelf[]>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  const { app, db, send, get, controls } = await fixture(t, async (q) => {
    if (q === 'delay') {
      markStarted();
      return delivery;
    }
    return [shelf('Albums', [album])];
  });
  const cover = flatten(await get()).find((i) => i.id === group)!.art!;
  assert.equal((await app.inject({ url: cover })).statusCode, 200);
  db.prepare(
    "INSERT INTO music_blocks(kind,target,label,reason,created) VALUES('group',?,'album','restricted',?)",
  ).run(group, Date.now());
  assert.ok(!flatten(await get()).some((i) => i.mbid === group));
  assert.equal((await app.inject({ url: cover })).statusCode, 404);
  const pending = send('discover', {
    source: 'All',
    query: 'delay',
    artist: '',
  });
  await started;
  controls.removeLibrary('Navidrome');
  release([shelf('Albums', [album])]);
  assert.equal((await pending).statusCode, 409);
  assert.equal((await app.inject({ url: cover })).statusCode, 404);
});

test('an in-progress library test fails if the connection is removed', async (t) => {
  const { controls, send } = await fixture(t, async () => {
    controls.removeLibrary('Navidrome');
    return [shelf('Albums', [album])];
  });
  const result = await send('libraries/test', { source: 'Navidrome' });
  assert.equal(result.statusCode, 409);
});

test('summary file counts and provider identifiers distinguish membership, incomplete files and verified playback', () => {
  const record = {
    id: 1,
    foreignAlbumId: group,
    statistics: { trackCount: 6, trackFileCount: 6 },
  };
  assert.equal(catalogInfo(record).availability, 'Files');
  assert.equal(catalogInfo({ ...record, id: 0 }).availability, undefined);
  assert.equal(
    catalogInfo({ ...record, statistics: { trackCount: 6, trackFileCount: 5 } })
      .availability,
    'Partial',
  );
  assert.equal(
    catalogInfo({ ...record, statistics: { trackFileCount: -1 } }).availability,
    undefined,
  );
  const selected = { monitored: true, foreignReleaseId: edition };
  const unselected = Array.from({ length: 50 }, () => ({ monitored: false }));
  assert.equal(
    catalogInfo({ ...record, releases: [selected] }).releaseMbid,
    edition,
  );
  assert.equal(
    catalogInfo({
      ...record,
      releases: [
        selected,
        ...unselected,
        { monitored: true, foreignReleaseId: other },
      ],
    }).releaseMbid,
    undefined,
  );
  assert.equal(
    catalogInfo({
      ...record,
      releases: [selected, { ...selected, monitored: false }],
    }).releaseMbid,
    undefined,
  );
  const plex = albumIdentity('Plex', {
    parentGuid: 'mbid://' + artist,
    Guid: [
      { id: 'mbid://' + edition },
      { id: 'mbid://release-group/' + group },
    ],
  });
  const jelly = albumIdentity('Jellyfin', {
    ProviderIds: {
      MusicBrainzAlbum: edition,
      MusicBrainzAlbumArtist: artist,
      MusicBrainzReleaseGroup: group,
    },
  });
  const nav = albumIdentity('Navidrome', {
    musicBrainzId: edition,
    musicBrainzReleaseGroupId: group,
    artists: [{ musicBrainzId: artist }],
  });
  for (const ref of [plex, jelly, nav])
    assert.deepEqual(ref, {
      artist,
      releaseId: edition,
      groupId: group,
      artistId: '',
    });
  assert.equal(
    albumIdentity('Navidrome', { musicBrainzId: edition }).groupId,
    '',
  );
  assert.equal(
    albumIdentity('Jellyfin', {
      ProviderIds: { MusicBrainzArtist: artist, MusicBrainzAlbumArtist: other },
    }).artist,
    '',
  );
  assert.equal(
    albumIdentity('Navidrome', {
      artists: [{ musicBrainzId: artist }, { musicBrainzId: other }],
      musicBrainzArtistId: artist,
    }).artist,
    '',
  );
  assert.equal(
    artistIdentity('Plex', { Guid: [{ id: 'mbid://' + artist }] }),
    artist,
  );
  assert.equal(
    artistIdentity('Jellyfin', { ProviderIds: { MusicBrainzArtist: artist } }),
    artist,
  );
  assert.equal(artistIdentity('Navidrome', { musicBrainzId: artist }), artist);
});
