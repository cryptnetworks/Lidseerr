// Synthetic read-only Lidarr responses for the disposable preview and API tests.
import type { Read } from '../server/service.mts';

const id = (i: number) =>
  i.toString(16).padStart(8, '0') + '-a58e-42a7-b26e-148c2152e372';
const artists = [
  'Soft Focus',
  'The Shoreline',
  'Still Air',
  'Ash & Elm',
  'The Garden',
  'Blue Glass',
  'Corner House',
  'Soft Focus',
].map((artistName, i) => ({
  id: i + 1,
  artistName,
  foreignArtistId: id(i + 1),
  artistType: 'Group',
  disambiguation:
    i === 0
      ? 'Canadian dream pop duo'
      : i === 7
        ? 'British jazz quartet'
        : 'Preview artist',
  added: '2025-02-0' + (8 - i),
  metadataProfileId: 1,
}));
const albums = [
  'Winter Sky',
  'The Long Way Home',
  'Ocean Drive',
  'Mirror Lake',
  'After Hours',
  'Morning Light',
  'Echoes',
  'Passing Time',
  'Winter Sky',
  'Rain Check',
].map((title, i) => {
  const artist = artists[i === 8 ? 7 : i % artists.length];
  const albumId = i + 10;
  return {
    id: albumId,
    title,
    artist,
    artistId: artist.id,
    foreignAlbumId: id(albumId),
    albumType: i === 2 || i === 9 ? 'EP' : 'Album',
    secondaryTypes: [],
    releaseDate: 2020 + (i % 6) + '-03-15',
    releases: [false, true].map((deluxe) => ({
      id: albumId * 2 + Number(deluxe),
      albumId,
      foreignReleaseId: id(100 + albumId * 2 + Number(deluxe)),
      disambiguation: deluxe ? 'Deluxe' : 'Standard',
      monitored: deluxe || i === 3,
      trackCount: deluxe ? 6 : 4,
      status: 'Official',
    })),
  };
});
const trackNames = [
  'Northern Lights',
  'Drift',
  'Somewhere in June',
  'Northbound',
  'After the Snow',
  'Daybreak',
];
const rule = (name: string, allowed = true) => ({
  albumType: { name },
  allowed,
});
export const previewRead: Read = async (route, params) => {
  const term = params?.term?.toLowerCase() ?? '';
  if (term === 'outage') throw Error('Simulated outage');
  if (route === 'system/status')
    return { appName: 'Lidarr', version: '3.1.6.5079' };
  if (route === 'qualityprofile') return [{ id: 1, name: 'Any' }];
  if (route === 'rootfolder')
    return [{ id: 1, name: 'Preview music', accessible: true }];
  if (route === 'queue')
    return {
      totalRecords: 1,
      records: [
        {
          id: 1,
          albumId: 10,
          downloadId: 'preview-winter',
          status: 'completed',
          trackedDownloadState: 'importFailed',
          statusMessages: [{ messages: ['Has missing tracks'] }],
        },
      ],
    };
  if (route === 'manualimport' && params?.downloadId === 'preview-winter')
    return [1, 2, 3, 4, 5].map((id) => ({
      downloadId: 'preview-winter',
      album: { id: 10 },
      albumReleaseId: 21,
      tracks: [{ id }],
      rejections: [{ reason: 'Has missing tracks' }],
    }));
  if (route === 'artist' && params?.mbId)
    return artists.filter((a) => a.foreignArtistId === params.mbId);
  if (route === 'artist')
    return artists.map((a) => ({
      ...a,
      lastAlbum: albums.find((album) => album.artistId === a.id),
    }));
  if (route === 'artist/lookup')
    return artists.filter(
      (a) =>
        a.artistName.toLowerCase().includes(term) ||
        term === 'mbid:' + a.foreignArtistId,
    );
  if (route === 'album/lookup')
    return albums.filter(
      (a) =>
        a.title.toLowerCase().includes(term) ||
        term === 'mbid:' + a.foreignAlbumId ||
        a.artist.artistName.toLowerCase().includes(term),
    );
  if (route === 'album')
    return albums.filter(
      (a) =>
        params?.artistId === String(a.artistId) ||
        params?.foreignAlbumId === a.foreignAlbumId,
    );
  if (route.startsWith('album/'))
    return albums.find((a) => route === 'album/' + a.id);
  if (route === 'metadataprofile')
    return [
      {
        id: 1,
        name: 'Standard',
        primaryAlbumTypes: [rule('Album'), rule('EP', false)],
        secondaryAlbumTypes: [rule('Studio')],
        releaseStatuses: [
          { releaseStatus: { name: 'Official' }, allowed: true },
        ],
      },
    ];
  const albumId =
    route === 'track'
      ? Math.floor(Number(params?.albumReleaseId) / 2)
      : Number(params?.albumId);
  const count = albumId === 10 ? 4 : albumId === 12 ? 0 : 6;
  if (route === 'track')
    return trackNames.map((title, i) => ({
      albumId,
      id: i + 1,
      trackNumber: String((i % 4) + 1),
      mediumNumber: i < 4 ? 1 : 2,
      title,
      duration: 167000 + i * 5000,
      hasFile: i < count,
      trackFileId: i < count ? 101 + i : 0,
    }));
  if (route === 'trackfile')
    return trackNames
      .slice(0, count)
      .map((_, i) => ({ id: 101 + i, albumId, size: 1000 + i }));
  throw Error('Preview data unavailable');
};
