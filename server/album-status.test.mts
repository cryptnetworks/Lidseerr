import test from 'node:test';
import assert from 'node:assert/strict';
import { albumStatus } from './album-status.mts';
import type { Read } from './service.mts';
import type { Music } from '../shared/contracts.mts';

const group = '6f844809-5f90-4959-a31c-f9944a37d148';
const artist = 'd831d571-81a5-43a8-b35b-d07beacff136';
const item: Music = {
  kind: 'album',
  id: group,
  mbid: group,
  artistMbid: artist,
  title: 'Echo',
  type: 'Album',
  secondaryTypes: [],
};
const rule = (name: string, allowed: boolean) => ({
  albumType: { name },
  allowed,
});
function example(count = 2) {
  const releases = [
    {
      id: 1,
      albumId: 15,
      foreignReleaseId: '8f733c69-8442-442e-bace-f01756265ee5',
      monitored: false,
      trackCount: 1,
      disambiguation: 'Standard',
      status: 'Official',
    },
    {
      id: 2,
      albumId: 15,
      foreignReleaseId: 'd9498791-f40c-4578-82cf-fec4aaf3de2b',
      monitored: true,
      trackCount: 2,
      disambiguation: 'Deluxe',
      status: 'Official',
    },
  ];
  const album = {
    id: 15,
    foreignAlbumId: group,
    artistId: 7,
    artist: {
      id: 7,
      foreignArtistId: artist,
      metadataProfileId: 4,
      path: '/private/music',
    },
    albumType: 'Album',
    secondaryTypes: [] as string[],
    releases,
  };
  const tracks = [1, 2].map((n) => ({
    id: n,
    artistId: 7,
    albumId: 15,
    mediumNumber: n,
    trackNumber: '1',
    title: 'Part ' + n,
    duration: 195000,
    hasFile: n <= count,
    trackFileId: n <= count ? n : 0,
  }));
  const files = tracks.slice(0, count).map((t) => ({
    id: t.id,
    artistId: 7,
    albumId: 15,
    size: 3000,
    path: '/private/file.wav',
  }));
  const profile = {
    id: 4,
    name: 'private profile',
    primaryAlbumTypes: [rule('Album', true), rule('EP', false)],
    secondaryAlbumTypes: [rule('Live', false), rule('Studio', true)],
    releaseStatuses: [{ releaseStatus: { name: 'Official' }, allowed: true }],
  };
  const data: Record<string, unknown> = {
    album: [album],
    track: tracks,
    trackfile: files,
    metadataprofile: [
      profile,
      {
        ...profile,
        id: 5,
        primaryAlbumTypes: [rule('EP', true), rule('Album', false)],
      },
    ],
  };
  const calls: unknown[] = [];
  const read: Read = async (route, params) => {
    calls.push([route, params]);
    if (!(route in data)) throw Error('private connection failure');
    return data[route];
  };
  return { read, album, releases, tracks, files, profile, data, calls };
}

test('release-group verification uses the monitored edition, exact track mappings, and the existing artist profile', async () => {
  const { read, calls, tracks } = example();
  tracks.reverse();
  const before = Date.now();
  const value = await albumStatus(
    read,
    { ...item, mbid: group.toUpperCase(), localId: '15' },
    5,
  );
  assert.deepEqual(calls, [
    ['album', { foreignAlbumId: group }],
    ['metadataprofile', undefined],
    ['track', { albumReleaseId: '2' }],
    ['trackfile', { albumId: '15' }],
  ]);
  assert.equal(value.profile, 'allowed');
  assert.equal(value.state, 'imported');
  assert.equal(value.edition, 'Deluxe');
  assert.equal(value.expected, 2);
  assert.equal(value.covered, 2);
  assert.ok(value.observedAt! >= before && value.observedAt! <= Date.now());
  assert.deepEqual(
    value.tracks,
    [1, 2].map((n) => ({
      disc: n,
      number: '1',
      title: 'Part ' + n,
      duration: 195,
      hasFile: true,
    })),
  );
  assert.doesNotMatch(
    JSON.stringify(value),
    /private|trackFileId|artistId|albumId/,
  );
});

test('clean absence, no files and partial coverage remain distinct', async () => {
  for (const count of [0, 1]) {
    const result = await albumStatus(example(count).read, item);
    assert.equal(result.state, count ? 'partial' : 'missing');
    assert.equal(result.covered, count);
    assert.equal(result.expected, 2);
    assert.equal(result.tracks[1].hasFile, false);
  }
  const { data, read } = example();
  data.album = [];
  const missing = await albumStatus(read, { ...item, type: 'EP' }, 5);
  assert.equal(missing.state, 'missing');
  assert.equal(missing.profile, 'allowed');
  assert.equal(
    (await albumStatus(read, item, 4, { status: 'Unrecognized' })).profile,
    'unknown',
  );
  assert.ok(missing.observedAt);
  assert.equal(
    (await albumStatus(read, { ...item, localId: '15' }, 5)).reason,
    'identity',
  );
  assert.equal(
    (await albumStatus(read, { ...item, type: 'Single' }, 5)).profile,
    'unsupported',
  );
  assert.equal(
    (await albumStatus(read, { ...item, type: 'EP' }, 4)).profile,
    'excluded',
  );
  assert.equal(
    (await albumStatus(read, { ...item, secondaryTypes: ['Live'] }, 4)).profile,
    'excluded',
  );
  assert.equal((await albumStatus(read, item)).profile, 'unknown');
});

test('neither names nor stale IDs resolve ambiguous releases, contradictory files or truncated responses', async () => {
  const bad: ((e: ReturnType<typeof example>) => void)[] = [
    (e) => {
      e.album.artist.foreignArtistId = group;
    },
    (e) => {
      e.album.foreignAlbumId = artist;
    },
    (e) => {
      e.album.artist.id = 9;
    },
    (e) => {
      e.data.album = [e.album, e.album];
    },
    (e) => {
      e.releases[0].monitored = true;
    },
    (e) => {
      e.releases[1].monitored = false;
    },
    (e) => {
      e.releases[1].id = 1;
    },
    (e) => {
      e.releases[1].albumId = 12;
    },
    (e) => {
      e.releases[1].foreignReleaseId = '';
    },
    (e) => {
      e.releases[1].trackCount = 0;
    },
    (e) => {
      e.tracks.pop();
    },
    (e) => {
      e.tracks[0].id = 2;
    },
    (e) => {
      e.tracks[0].albumId = 9;
    },
    (e) => {
      e.tracks[0].artistId = 8;
    },
    (e) => {
      e.tracks[0].trackFileId = 2;
    },
    (e) => {
      e.tracks[0].hasFile = false;
    },
    (e) => {
      e.data.track = [{ ...e.tracks[0], albumReleaseId: 1 }, e.tracks[1]];
    },
    (e) => {
      e.files[0].id = 2;
    },
    (e) => {
      e.files[0].albumId = 18;
    },
    (e) => {
      e.files[0].size = 0;
    },
    (e) => {
      e.files.pop();
    },
    (e) => {
      e.files.push({ ...e.files[0], id: 12 });
    },
    (e) => {
      e.data.trackfile = {};
    },
    (e) => {
      e.data.album = [{ ...e.album, statistics: { trackFileCount: 1 } }];
    },
    (e) => {
      e.data.album = null;
    },
  ];
  for (const mutate of bad) {
    const e = example();
    mutate(e);
    const result = await albumStatus(e.read, item);
    assert.equal(result.state, 'unknown', String(mutate));
    assert.equal(result.observedAt, undefined);
    assert.deepEqual(result.tracks, []);
  }
});

test('invalid input, unavailable upstream and hostile metadata cannot leak private details', async () => {
  const e = example();
  for (const overrides of [
    { mbid: 'bad' },
    { artistMbid: undefined },
    { kind: 'artist' as const },
  ])
    assert.equal(
      (await albumStatus(e.read, { ...item, ...overrides })).reason,
      'identity',
    );
  assert.equal(e.calls.length, 0);
  assert.equal(
    (await albumStatus(e.read, { ...item, localId: '87' })).reason,
    'identity',
  );
  e.tracks[0].title = 'https://private.example/file';
  e.tracks[1].trackNumber = '/private/path';
  e.releases[1].disambiguation = 'ApiKey=private';
  assert.doesNotMatch(
    JSON.stringify(await albumStatus(e.read, item)),
    /private|ApiKey/,
  );
  for (const route of ['album', 'track', 'trackfile']) {
    const data = example();
    delete data.data[route];
    assert.deepEqual(await albumStatus(data.read, item), {
      state: 'unknown',
      profile: 'unknown',
      reason: 'unavailable',
      tracks: [],
    });
  }
});

test('Studio fallback and release status apply independently of verified file coverage', async () => {
  const { data, profile, releases, read } = example();
  releases[1].status = 'official';
  profile.secondaryAlbumTypes[1].allowed = false;
  assert.equal((await albumStatus(read, item)).profile, 'excluded');
  profile.secondaryAlbumTypes[1].allowed = true;
  assert.equal((await albumStatus(read, item)).profile, 'allowed');
  profile.releaseStatuses[0].allowed = false;
  assert.equal((await albumStatus(read, item)).profile, 'excluded');
  releases[1].status = 'unrecognized';
  assert.equal((await albumStatus(read, item)).profile, 'unknown');
  releases[1].status = 'Official';
  delete data.metadataprofile;
  const result = await albumStatus(read, item);
  assert.equal(result.profile, 'unknown');
  assert.equal(result.state, 'imported');
  assert.ok(result.observedAt);
  assert.equal(result.covered, 2);
});
