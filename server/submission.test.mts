import assert from 'node:assert/strict';
import test from 'node:test';
import type { Read } from './service.mts';
import {
  submitAlbum,
  type SubmissionTarget,
  type Write,
} from './submission.mts';

const group = '6f844809-5f90-4959-a31c-f9944a37d148';
const artist = 'd831d571-81a5-43a8-b35b-d07beacff136';
const other = '0d220ab5-f5a7-4d1f-9388-a2090d672be3';
const request: SubmissionTarget = {
  group,
  artist,
  root: 2,
  quality: 1,
  metadata: 4,
};
const monitor = ['album/monitor', { albumIds: [15], monitored: true }];
const search = ['command', { name: 'AlbumSearch', albumIds: [15] }];

function example(isNew = false) {
  const owner = {
    id: 7,
    artistName: 'Echo',
    foreignArtistId: artist,
    monitored: true,
    path: isNew ? '/music/Echo' : '/library/Echo',
    qualityProfileId: isNew ? 1 : 5,
    metadataProfileId: isNew ? 4 : 6,
    monitorNewItems: isNew ? 'none' : 'all',
    tags: isNew ? [] : [3, 1],
  };
  const release = {
    id: 17,
    albumId: 15,
    foreignReleaseId: 'd9498791-f40c-4578-82cf-fec4aaf3de2b',
    trackCount: 2,
    monitored: true,
    status: 'Official',
  };
  const album = {
    id: 15,
    artist: owner,
    artistId: 7,
    foreignAlbumId: group,
    albumType: 'Album',
    secondaryTypes: [],
    releases: [release],
    monitored: false,
  };
  const sibling = {
    ...album,
    id: 18,
    foreignAlbumId: other,
    monitored: !isNew,
    releases: [
      {
        ...release,
        id: 19,
        albumId: 18,
        foreignReleaseId: '8f733c69-8442-442e-bace-f01756265ee5',
      },
    ],
  };
  const remote = {
    ...album,
    id: 0,
    artistId: 0,
    artist: { ...owner, id: 0 },
    releases: [{ ...release, id: 0, albumId: 0 }],
  };
  const profile = {
    id: 4,
    primaryAlbumTypes: [{ albumType: { name: 'Album' }, allowed: true }],
    secondaryAlbumTypes: [{ albumType: { name: 'Studio' }, allowed: true }],
    releaseStatuses: [{ releaseStatus: { name: 'Official' }, allowed: true }],
  };
  const command = {
    id: 21,
    name: 'AlbumSearch',
    body: { albumIds: [15] },
    status: 'completed',
    result: 'successful',
  };
  const data: Record<string, unknown> = {
    'system/status': { appName: 'Lidarr', version: '3.1.6.5079' },
    rootfolder: [
      { id: 2, path: '/music', accessible: true },
      { id: 3, path: '/library', accessible: true },
    ],
    qualityprofile: [{ id: 1 }, { id: 5 }],
    metadataprofile: [profile, { ...profile, id: 6 }],
    artist: isNew ? [] : [owner],
    album: isNew ? [] : [album],
    discography: [album, sibling],
    'album/lookup': [remote],
    'artist/lookup': [remote.artist],
    command: [],
    'command/21': command,
    queue: { totalRecords: 0, records: [] },
  };
  function imported(count: number) {
    data.track = [1, 2].map((id) => ({
      id,
      albumId: 15,
      albumReleaseId: 17,
      hasFile: id <= count,
      trackFileId: id <= count ? id : 0,
    }));
    data.trackfile = [1, 2]
      .slice(0, count)
      .map((id) => ({ id, albumId: 15, size: 1000 }));
  }
  imported(0);
  const reads: Parameters<Read>[] = [];
  const writes: Parameters<Write>[] = [];
  const read: Read = async (route, query) => {
    reads.push([route, query]);
    return structuredClone(
      data[route === 'album' && query?.artistId ? 'discography' : route],
    );
  };
  const write: Write = async (route, payload) => {
    writes.push([route, payload]);
    if (route === 'command') return structuredClone(command);
    album.monitored = true;
    data.artist = [owner];
    data.album = [album];
    return structuredClone(route === 'artist' ? owner : [album]);
  };
  const submit = (target = request) => submitAlbum(read, write, target);
  return {
    read,
    write,
    reads,
    writes,
    submit,
    imported,
    data,
    owner,
    album,
    release,
    sibling,
    profile,
    remote,
    command,
  };
}

test('existing artist keeps custom settings and siblings, with one scoped search and no replay', async () => {
  const lab = example();
  assert.equal(await lab.submit({ ...request, localId: 15 }), 'submitted');
  assert.deepEqual(lab.writes, [monitor, search]);
  assert.equal(await lab.submit(), 'review');
  assert.deepEqual(lab.writes, [monitor, search]);
});

test('new artist uses exact external identities and only monitors the requested group', async () => {
  const lab = example(true);
  Reflect.deleteProperty(lab.remote, 'id');
  Reflect.deleteProperty(lab.remote.artist, 'id');
  assert.equal(
    await lab.submit({ ...request, group: group.toUpperCase() }),
    'submitted',
  );
  assert.deepEqual(lab.reads.slice(1, 5), [
    ['artist', { mbId: artist }],
    ['album', { foreignAlbumId: group }],
    ['artist/lookup', { term: 'mbid:' + artist }],
    ['album/lookup', { term: 'mbid:' + group }],
  ]);
  assert.deepEqual(lab.writes, [
    [
      'artist',
      {
        foreignArtistId: artist,
        artistName: 'Echo',
        rootFolderPath: '/music',
        qualityProfileId: 1,
        metadataProfileId: 4,
        tags: [],
        monitored: true,
        monitorNewItems: 'none',
        addOptions: { albumsToMonitor: [group], searchForMissingAlbums: false },
      },
    ],
    search,
  ]);
});

test('verified imports finish independently of monitoring and profile availability', async () => {
  const lab = example();
  lab.imported(2);
  lab.owner.monitored = false;
  lab.data.discography = [];
  lab.data.rootfolder = [];
  lab.data.metadataprofile = [];
  assert.equal(await lab.submit(), 'finished');
  assert.equal(
    lab.reads.some(([route]) => route === 'rootfolder'),
    false,
  );
  assert.deepEqual(lab.writes, []);
});

test('partial and inconsistent track mappings require review', async () => {
  const lab = example();
  lab.imported(1);
  assert.equal(await lab.submit(), 'review');
  lab.data.trackfile = [];
  assert.equal(await lab.submit(), 'review');
  assert.deepEqual(lab.writes, []);
});

test('missing or ambiguous identities, unsupported releases and unavailable settings stop before mutation', async () => {
  type Lab = ReturnType<typeof example>;
  const cases: ((lab: Lab) => void)[] = [
    ({ data }) =>
      (data['system/status'] = { appName: 'Lidarr', version: '3.2.0.1' }),
    ({ data }) => (data.album = []),
    ({ data }) => (data.artist = []),
    ({ data, album }) => (data.album = [album, album]),
    ({ data }) => (data.discography = []),
    ({ album }) => (album.foreignAlbumId = other),
    ({ album }) => (album.artistId = 8),
    ({ owner }) => (owner.foreignArtistId = other),
    ({ owner }) => (owner.path = '/library/../private'),
    ({ data }) => (data.rootfolder = [{ id: 2, accessible: false }]),
    ({ data }) => (data.qualityprofile = [{ id: 1 }]),
    ({ data, profile }) => (data.metadataprofile = [profile]),
    ({ profile }) => (profile.primaryAlbumTypes[0].allowed = false),
    ({ release }) => (release.monitored = false),
    ({ album, release }) => album.releases.push({ ...release, id: 18 }),
    ({ album }) => (album.monitored = true),
    ({ album }) => Object.assign(album, { lastSearchTime: '2026-01-04' }),
    ({ data }) =>
      (data.queue = { records: [{ albumId: 15 }], totalRecords: 1 }),
    ({ data }) => (data.queue = { records: [], totalRecords: 1 }),
    ({ data, command }) => (data.command = [command]),
    ({ data, command }) => (data.command = [{ ...command, body: {} }]),
    ({ data }) =>
      (data.command = [
        { name: 'RefreshArtist', body: { artistId: 7 }, status: 'started' },
      ]),
    ({ data }) =>
      (data.command = [
        { name: 'ArtistSearch', body: { artistId: 7 }, status: 'queued' },
      ]),
  ];
  for (const change of cases) {
    const lab = example();
    change(lab);
    assert.equal(await lab.submit(), 'review', String(change));
    assert.deepEqual(lab.writes, [], String(change));
  }
  const lab = example();
  assert.equal(await lab.submit({ ...request, localId: 9 }), 'review');
  assert.deepEqual(lab.writes, []);
});

test('remote lookup must agree with both local absence and the configured metadata profile', async () => {
  const lab = example(true);
  assert.equal(await lab.submit({ ...request, localId: 15 }), 'review');
  lab.remote.artist.id = 7;
  assert.equal(await lab.submit(), 'review');
  lab.remote.artist.id = 0;
  lab.remote.foreignAlbumId = other;
  assert.equal(await lab.submit(), 'review');
  lab.remote.foreignAlbumId = group;
  lab.profile.releaseStatuses[0].allowed = false;
  assert.equal(await lab.submit(), 'review');
  assert.deepEqual(lab.writes, []);
});

test('unexpected monitoring after artist refresh prevents a search or compensating write', async () => {
  const lab = example(true);
  lab.sibling.monitored = true;
  assert.equal(await lab.submit(), 'review');
  assert.deepEqual(
    lab.writes.map(([route]) => route),
    ['artist'],
  );
});

test('a local artist appearing during a remote lookup stops the add operation', async () => {
  const lab = example(true);
  const read: Read = async (route, query) => {
    if (route === 'album/lookup') lab.data.artist = [lab.owner];
    return lab.read(route, query);
  };
  assert.equal(await submitAlbum(read, lab.write, request), 'review');
  assert.deepEqual(lab.writes, []);
});

test('an import completed during monitoring finishes without a search', async () => {
  const lab = example();
  const write: Write = async (...args) => {
    const result = await lab.write(...args);
    lab.imported(2);
    return result;
  };
  assert.equal(await submitAlbum(lab.read, write, request), 'finished');
  assert.deepEqual(lab.writes, [monitor]);
});

test('rechecks artist settings, editions, coverage and activity after monitoring', async () => {
  type Lab = ReturnType<typeof example>;
  const changes: ((lab: Lab) => void)[] = [
    ({ owner }) => (owner.tags = []),
    ({ sibling }) => (sibling.monitored = false),
    ({ release }) => (release.foreignReleaseId = other),
    ({ data, command }) => (data.command = [command]),
    ({ data }) =>
      (data.queue = { records: [{ albumId: 15 }], totalRecords: 1 }),
    ({ profile }) => (profile.primaryAlbumTypes[0].allowed = false),
    ({ imported }) => imported(1),
  ];
  for (const change of changes) {
    const lab = example();
    const write: Write = async (...args) => {
      const response = await lab.write(...args);
      change(lab);
      return response;
    };
    assert.equal(
      await submitAlbum(lab.read, write, request),
      'review',
      String(change),
    );
    assert.deepEqual(lab.writes, [monitor], String(change));
  }
});

test('indeterminate writes are never retried and search completion must match the command and album', async () => {
  for (const lost of ['album/monitor', 'command']) {
    const lab = example();
    const write: Write = async (...args) => {
      const result = await lab.write(...args);
      if (args[0] === lost) throw Error('Private upstream error');
      return result;
    };
    assert.equal(await submitAlbum(lab.read, write, request), 'review');
    assert.deepEqual(
      lab.writes,
      lost === 'command' ? [monitor, search] : [monitor],
    );
  }
  for (const change of [
    { status: 'failed' },
    { result: 'unsuccessful' },
    { result: undefined },
    { name: 'ArtistSearch' },
    { body: { albumIds: [15, 18] } },
  ]) {
    const lab = example();
    Object.assign(lab.command, change);
    assert.equal(await lab.submit(), 'review');
    assert.deepEqual(lab.writes, [monitor, search]);
  }
  const lab = example();
  lab.data['command/21'] = { ...lab.command, id: 22 };
  lab.command.status = 'queued';
  assert.equal(await lab.submit(), 'review');
  assert.deepEqual(lab.writes, [monitor, search]);
});
