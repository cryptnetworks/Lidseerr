import { createHash } from 'node:crypto';
import type { Choice, AlbumStatus } from '../shared/contracts.mts';
import type { Player } from '../shared/library-sync.mts';
import { fields, rows, safeId } from './media.mts';

type Row = Record<string, unknown>;
type Get = (path: string, params: Record<string, string>) => Promise<Row>;
export type CatalogAlbum = {
  id: string;
  artist: string;
  groupId: string;
  releaseId: string;
  artistId: string;
  title: string;
};
export const pageSize = 100;
const numeric = (value: unknown) =>
  Number.isSafeInteger(value) && Number(value) > 0;
const id = (s: unknown) =>
  typeof s === 'string' &&
  /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(s) &&
  /[a-f1-9]/i.test(s)
    ? s.toLowerCase()
    : '';
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
export const titleDigest = (s: string) =>
  hash(s.normalize('NFC').trim().toLowerCase());

// Only unambiguous identifiers count. A bare album MBID from a library
// identifies a release, never a release group. Group membership is checked
// against the same release in Lidarr before looking at tracks.
function one(...values: unknown[]) {
  const valid = values.filter((v) => v != null && v !== '').map(id);
  return valid.length && new Set(valid).size === 1 ? valid[0] : '';
}
function plexIds(record: Row, kind: 'artist' | 'release' | 'release-group') {
  const parent = kind === 'artist';
  const guids = parent
    ? [record.parentGuid]
    : [record.guid, ...rows(record.Guid ?? []).map((g) => g.id)];
  const values = [];
  for (const raw of guids) {
    if (typeof raw !== 'string') continue;
    const m =
      /^(?:mbid|musicbrainz):\/\/(?:(artist|release|release-group)\/)?([a-f\d-]{36})$/i.exec(
        raw,
      );
    if (m && (m[1] ? m[1] === kind : kind !== 'release-group'))
      values.push(m[2]);
  }
  return values;
}

// Catalog cards and playback scans must interpret a provider's identifiers
// identically. A release MBID alone is never treated as a group MBID.
export function albumIdentity(name: Player, row: Row) {
  const plex = name === 'Plex',
    jelly = name === 'Jellyfin';
  const ids = fields(row.ProviderIds ?? {});
  const credits = rows(jelly ? (row.AlbumArtists ?? []) : (row.artists ?? []));
  const credit = credits.length === 1 ? credits[0] : undefined;
  const artistId = safeId(
    plex
      ? row.parentRatingKey
      : jelly
        ? credit?.Id
        : (row.artistId ?? credit?.id),
  );
  const artists = plex
    ? [...plexIds(row, 'artist'), row.musicBrainzArtistID]
    : jelly
      ? [ids.MusicBrainzAlbumArtist, ids.MusicBrainzArtist]
      : [credit?.musicBrainzId, row.musicBrainzArtistId];
  const groups = plex
    ? [...plexIds(row, 'release-group'), row.musicBrainzReleaseGroupID]
    : jelly
      ? [ids.MusicBrainzReleaseGroup]
      : [row.musicBrainzReleaseGroupId];
  const artist = one(...artists),
    groupId = one(...groups);
  const ambiguous =
    credits.length > 1 ||
    (!artist && artists.some(Boolean)) ||
    (!groupId && groups.some(Boolean));
  const releaseId = plex
    ? one(...plexIds(row, 'release'), row.musicBrainzAlbumID)
    : jelly
      ? one(ids.MusicBrainzAlbum)
      : one(row.musicBrainzId);
  return {
    artist: credits.length > 1 ? '' : artist,
    groupId,
    releaseId: ambiguous ? '' : releaseId,
    artistId,
  };
}
export function artistIdentity(name: Player, row: Row) {
  if (name === 'Navidrome') return one(row.musicBrainzId);
  if (name === 'Jellyfin')
    return one(fields(row.ProviderIds ?? {}).MusicBrainzArtist);
  return one(
    row.musicBrainzArtistID,
    ...[row.guid, ...rows(row.Guid ?? []).map((r) => r.id)].flatMap(
      (parentGuid) => plexIds({ parentGuid }, 'artist'),
    ),
  );
}

function readAlbum(
  name: Player,
  row: Row,
  section: string,
  key: string,
): CatalogAlbum {
  const plex = name === 'Plex',
    jelly = name === 'Jellyfin';
  const ref = safeId(plex ? row.ratingKey : jelly ? row.Id : row.id);
  const title = plex ? row.title : jelly ? row.Name : row.name;
  if (
    !ref ||
    typeof title !== 'string' ||
    !title.trim() ||
    ref.toLowerCase().includes(key.toLowerCase()) ||
    (plex &&
      (!/^\d+$/.test(ref) ||
        row.type !== 'album' ||
        (row.librarySectionID != null &&
          String(row.librarySectionID) !== section))) ||
    (jelly && row.Type !== 'MusicAlbum')
  )
    throw Error('Invalid catalog row');
  const { artist, groupId, releaseId, artistId } = albumIdentity(name, row);
  return {
    id: ref,
    title: titleDigest(title),
    artist,
    groupId,
    releaseId,
    artistId:
      artistId && !artistId.toLowerCase().includes(key.toLowerCase())
        ? artistId
        : '',
  };
}

type Track = { id: string; disc: number; number: number; duration: number };
function track(name: Player, row: Row, album: CatalogAlbum): Track | undefined {
  const plex = name === 'Plex',
    jelly = name === 'Jellyfin';
  const local = safeId(plex ? row.ratingKey : jelly ? row.Id : row.id);
  const owner = plex ? row.parentRatingKey : jelly ? row.AlbumId : row.albumId;
  const disc = plex
    ? row.parentIndex
    : jelly
      ? row.ParentIndexNumber
      : row.discNumber;
  const number = plex ? row.index : jelly ? row.IndexNumber : row.track;
  const duration = plex
    ? row.duration
    : jelly
      ? row.RunTimeTicks
      : row.duration;
  if (
    !local ||
    owner !== album.id ||
    !numeric(number) ||
    !numeric(duration) ||
    (disc != null && !numeric(disc))
  )
    return;
  if (plex) {
    if (
      row.type !== 'track' ||
      !rows(row.Media ?? []).some((m) =>
        rows(m.Part ?? []).some(
          (p) =>
            numeric(p.size) && p.exists !== false && p.accessible !== false,
        ),
      )
    )
      return;
  } else if (jelly) {
    if (
      row.Type !== 'Audio' ||
      row.IsMissing === true ||
      row.LocationType !== 'FileSystem' ||
      row.IsPlaceHolder === true
    )
      return;
  } else if (!numeric(row.size) || row.isVideo === true) return;
  return {
    id: local,
    disc: Number(disc ?? 1),
    number: Number(number),
    duration: Math.round(
      Number(duration) / (plex ? 1000 : jelly ? 10000000 : 1),
    ),
  };
}

// Distinct files, track positions and edition counts must agree. Display
// names cannot establish identity. Use duration only as negative evidence.
function complete(status: AlbumStatus, tracks: (Track | undefined)[]) {
  if (
    !tracks.length ||
    tracks.length !== status.expected ||
    tracks.length > 500 ||
    (status.tracks.length && status.tracks.length !== tracks.length)
  )
    return false;
  const ids = new Set<string>(),
    slots = new Map<string, Track>();
  for (const t of tracks) {
    if (!t || !t.duration || ids.has(t.id)) return false;
    ids.add(t.id);
    slots.set(t.disc + ':' + t.number, t);
  }
  if (slots.size !== tracks.length) return false;
  if (!status.tracks.length) {
    // A remote Lidarr lookup can identify an edition and size before
    // supplying the track list. Require contiguous discs and tracks.
    const sorted = [...slots.values()].sort(
      (a, b) => a.disc - b.disc || a.number - b.number,
    );
    let disc = 1,
      number = 0;
    for (const t of sorted) {
      if (t.disc === disc + 1 && number > 0) {
        disc++;
        number = 0;
      }
      if (t.disc !== disc || t.number !== ++number) return false;
    }
    return true;
  }
  for (const expected of status.tracks) {
    const key = expected.disc + ':' + Number(expected.number);
    const t = slots.get(key);
    if (
      !t ||
      (expected.duration && Math.abs(expected.duration - t.duration) > 3)
    )
      return false;
    slots.delete(key);
  }
  return !slots.size;
}

export function mediaScanner(
  name: Player,
  get: Get,
  inspect: () => Promise<{ server: string; libraries: Choice[] }>,
  key: string,
) {
  async function page(section: string, offset: number) {
    let items: Row[], total: unknown;
    if (name === 'Plex') {
      const data = fields(
        (
          await get('library/sections/' + section + '/all', {
            type: '9',
            includeGuids: '1',
            'X-Plex-Container-Start': String(offset),
            'X-Plex-Container-Size': String(pageSize),
            sort: 'addedAt:asc',
          })
        ).MediaContainer,
      );
      if (data.offset != null && data.offset !== offset)
        throw Error('Invalid offset');
      items = rows(data.Metadata ?? (data.size === 0 ? [] : undefined));
      total = data.totalSize;
    } else if (name === 'Jellyfin') {
      const data = await get('Items', {
        ParentId: section,
        Recursive: 'true',
        IncludeItemTypes: 'MusicAlbum',
        Fields: 'ProviderIds',
        StartIndex: String(offset),
        Limit: String(pageSize),
        SortBy: 'SortName',
        SortOrder: 'Ascending',
      });
      items = rows(data.Items);
      total = data.TotalRecordCount;
    } else {
      const data = fields(
        (
          await get('rest/getAlbumList2', {
            type: 'alphabeticalByName',
            size: String(pageSize),
            offset: String(offset),
          })
        ).albumList2,
      );
      items = rows(data.album ?? []);
    }
    const next = offset + items.length;
    if (
      items.length > pageSize ||
      (total != null &&
        (!Number.isSafeInteger(total) ||
          Number(total) < next ||
          (!items.length && Number(total) !== next)))
    )
      throw Error('Invalid page');
    return {
      albums: items.map((r) => readAlbum(name, r, section, key)),
      total: total == null ? undefined : Number(total),
      done: total == null ? items.length < pageSize : next === total,
    };
  }
  async function verify(
    album: CatalogAlbum & { section: string },
    artist: string,
    status: AlbumStatus,
    current: () => boolean,
  ) {
    if (!status.expected || status.expected > 500 || !current()) return false;
    // Recheck that this local album ID still points at the same edition
    // in the selected library. An old snapshot alone grants no link.
    if (name !== 'Navidrome') {
      const matches =
        name === 'Plex'
          ? rows(
              fields(
                (
                  await get('library/metadata/' + album.id, {
                    includeGuids: '1',
                  })
                ).MediaContainer,
              ).Metadata,
            )
          : rows(
              (
                await get('Items', {
                  Ids: album.id,
                  ParentId: album.section,
                  Recursive: 'true',
                  IncludeItemTypes: 'MusicAlbum',
                  Fields: 'ProviderIds',
                })
              ).Items,
            );
      if (!current() || matches.length !== 1) return false;
      const fresh = readAlbum(name, matches[0], album.section, key);
      if (
        fresh.id !== album.id ||
        fresh.releaseId !== album.releaseId ||
        fresh.groupId !== album.groupId ||
        fresh.artist !== album.artist ||
        fresh.artistId !== album.artistId
      )
        return false;
    }
    // Some index responses omit the artist identifier. Check only the
    // exact referenced artist, on this same provider, when needed.
    if (!album.artist) {
      if (!album.artistId) return false;
      let credit: string;
      if (name === 'Plex') {
        const matches = rows(
          fields(
            (
              await get('library/metadata/' + album.artistId, {
                includeGuids: '1',
              })
            ).MediaContainer,
          ).Metadata,
        );
        if (
          matches.length !== 1 ||
          matches[0].ratingKey !== album.artistId ||
          matches[0].type !== 'artist'
        )
          return false;
        const row = matches[0];
        credit = one(
          ...[row.guid, ...rows(row.Guid ?? []).map((r) => r.id)].flatMap(
            (g) => {
              const parsed =
                typeof g === 'string' &&
                /^(?:mbid|musicbrainz):\/\/(?:artist\/)?([a-f\d-]{36})$/i.exec(
                  g,
                );
              return parsed ? [parsed[1]] : [];
            },
          ),
        );
      } else if (name === 'Jellyfin') {
        const matches = rows(
          (
            await get('Items', {
              Ids: album.artistId,
              IncludeItemTypes: 'MusicArtist',
              Fields: 'ProviderIds',
            })
          ).Items,
        );
        if (
          matches.length !== 1 ||
          matches[0].Id !== album.artistId ||
          matches[0].Type !== 'MusicArtist'
        )
          return false;
        credit = id(fields(matches[0].ProviderIds ?? {}).MusicBrainzArtist);
      } else {
        const row = fields(
          (await get('rest/getArtist', { id: album.artistId })).artist,
        );
        if (row.id !== album.artistId) return false;
        credit = id(row.musicBrainzId);
      }
      if (!credit || credit !== artist || !current()) return false;
    }
    let tracks: Row[];
    if (name === 'Plex') {
      const data = fields(
        (
          await get('library/metadata/' + album.id + '/children', {
            'X-Plex-Container-Size': '501',
          })
        ).MediaContainer,
      );
      tracks = rows(data.Metadata);
      if (data.totalSize != null && data.totalSize !== tracks.length)
        return false;
    } else if (name === 'Jellyfin') {
      const data = await get('Items', {
        ParentId: album.id,
        IncludeItemTypes: 'Audio',
        Fields: 'ProviderIds',
        Recursive: 'true',
        Limit: '501',
      });
      tracks = rows(data.Items);
      if (
        data.TotalRecordCount != null &&
        data.TotalRecordCount !== tracks.length
      )
        return false;
    } else {
      const row = fields((await get('rest/getAlbum', { id: album.id })).album);
      const fresh = readAlbum(name, row, album.section, key);
      if (
        fresh.id !== album.id ||
        fresh.releaseId !== album.releaseId ||
        fresh.groupId !== album.groupId ||
        fresh.artistId !== album.artistId ||
        ((fresh.artist || album.artist) && fresh.artist !== artist)
      )
        return false;
      tracks = rows(row.song);
    }
    return (
      current() &&
      complete(
        status,
        tracks.map((row) => track(name, row, album)),
      )
    );
  }
  return {
    fingerprint: hash(key),
    safePlayer: (url: string) => !url.toLowerCase().includes(key.toLowerCase()),
    inspect,
    page,
    verify,
  };
}
