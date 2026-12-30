import type { Music, Shelf } from '../shared/contracts.mts';
import { ApiError } from './auth.mts';
import { fields, rows, shelf, text, year } from './media.mts';
import type { Read } from './service.mts';

type Row = Record<string, unknown>;

// Lidarr interprets certain prefixes as direct ID lookups. Only the server
// constructs those terms, from a selected and validated artist identity.
export function validSearch(term: string): boolean {
  if (typeof term !== 'string' || term.length > 100) return false;
  const normalized = term.normalize('NFKC');
  const value = normalized.trim();
  return (
    /[\p{L}\p{N}]/u.test(value) &&
    !/[\p{C}\p{Zl}\p{Zp}\\<>{}]/u.test(normalized) &&
    !/^(?:lidarr(?:id)?|mbid|id|artist|album|file|https?|ftp|mailto|data|javascript)\s*:/i.test(
      value,
    ) &&
    !/(?:^\/|\/\/|:\S|:\s*(?:\d+|[a-f\d-]{36})$|\.{2}\/|%[0-9a-f]{2})/i.test(
      value,
    ) &&
    !/(?:^|[\s@])(?:localhost\b|(?:\d{1,3}\.){3}\d{1,3}\b|(?:[\w-]+\.)+[a-z]{2,}\b)/i.test(
      value,
    )
  );
}

function invalid(): never {
  throw new ApiError(
    502,
    'Lidarr returned invalid or ambiguous music metadata.',
  );
}

function identity(value: unknown) {
  if (
    typeof value !== 'string' ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value) ||
    /^0+-0+-0+-0+-0+$/.test(value)
  )
    invalid();
  return value.toLowerCase();
}

function local(value: unknown) {
  if (value === undefined || value === 0) return undefined;
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 1 ||
    value >= 1e9
  )
    invalid();
  return String(value);
}

function labels(value: unknown) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string'))
    invalid();
  return value.map(text).filter(Boolean).slice(0, 8);
}

// Only construct identifiers understood by the same-origin Lidarr artwork
// reader. Never pass through remoteCover, remotePoster, URLs or filesystem paths.
import { catalogInfo } from './catalog-info.mts';
function metadata(row: Row, kind: Music['kind']): Music {
  const album = kind === 'album';
  const id = identity(album ? row.foreignAlbumId : row.foreignArtistId);
  const title = text(album ? row.title : row.artistName);
  if (!title) invalid();
  const localId = local(row.id);
  const images = rows(row.images ?? []);
  const cover = (type: string) => images.some((i) => i.coverType === type);
  const key = album
    ? cover('cover')
      ? 'album'
      : undefined
    : cover('poster')
      ? 'poster'
      : cover('fanart')
        ? 'fanart'
        : undefined;
  return {
    kind,
    id,
    mbid: id,
    ...catalogInfo(row),
    title,
    localId,
    art: key && localId ? key + '-' + localId : undefined,
    detail: text(row.disambiguation),
    genres: labels(row.genres),
    type: text(album ? row.albumType : row.artistType),
  };
}

function album(row: Row, localArtist?: Music): Music {
  const owner = local(row.artistId);
  if (localArtist && (!owner || owner !== localArtist.localId)) invalid();
  const artist =
    row.artist == null ? localArtist : metadata(fields(row.artist), 'artist');
  if (
    !artist ||
    (localArtist && artist.mbid !== localArtist.mbid) ||
    (owner && artist.localId && owner !== artist.localId)
  )
    invalid();
  const date = text(row.releaseDate);
  return {
    ...metadata(row, 'album'),
    artist: artist.title,
    artistId: artist.mbid,
    artistMbid: artist.mbid,
    releaseDate: /^\d{4}-\d{2}-\d{2}(?:T|$)/.test(date)
      ? date.slice(0, 10)
      : undefined,
    year: /^\d{4}(?:-|$)/.test(date)
      ? year(Number(date.slice(0, 4)))
      : undefined,
    secondaryTypes: labels(row.secondaryTypes),
  };
}

function results(title: string, items: Music[]): Shelf {
  if (new Set(items.map((item) => item.id)).size !== items.length) invalid();
  return shelf(title, items);
}

async function load(read: Read, route: string, params: Record<string, string>) {
  try {
    return rows(await read(route, params));
  } catch {
    throw new ApiError(502, 'Lidarr lookup failed. Try again later.');
  }
}

export async function lookup(read: Read, query: string): Promise<Shelf[]> {
  if (!validSearch(query))
    throw new ApiError(400, 'Use an artist or album name.');
  const term = query.trim();
  const [artists, albums] = await Promise.all([
    load(read, 'artist/lookup', { term }),
    load(read, 'album/lookup', { term }),
  ]);
  return [
    results(
      'Artists',
      artists.map((a) => metadata(a, 'artist')),
    ),
    results(
      'Albums',
      albums.map((a) => album(a)),
    ),
  ];
}

export async function lookupArtist(
  read: Read,
  artist: Music,
): Promise<Shelf[]> {
  if (artist.kind !== 'artist') invalid();
  const id = identity(artist.mbid);
  const candidates = await load(read, 'artist/lookup', { term: 'mbid:' + id });
  if (!candidates.length) return [];
  const match = metadata(candidates[0], 'artist');
  if (candidates.length !== 1 || match.id !== id) invalid();
  if (match.localId) {
    const records = await load(read, 'album', { artistId: match.localId });
    const albums = records
      .map((a) => album(a, match))
      .sort((a, b) => (b.year ?? 0) - (a.year ?? 0));
    return [results('Discography', albums.slice(0, 500))];
  }
  // ArtistResource has no Albums collection on 3.1.6. The remote album
  // search ranks by title and can return no exact artist matches.
  if (!validSearch(match.title)) return [];
  const records = await load(read, 'album/lookup', { term: match.title });
  return [
    results(
      'Matching Albums',
      records.map((a) => album(a)).filter((a) => a.artistMbid === id),
    ),
  ];
}

// MusicBrainz supplies identifiers for discovery only. The requestable
// record, artist credit and local library references must all come from Lidarr.
export async function matchReleaseGroup(
  read: Read,
  group: string,
  artist: string,
): Promise<Music> {
  const candidates = await load(read, 'album/lookup', {
    term: 'mbid:' + identity(group),
  });
  if (candidates.length === 1) {
    const fresh = album(candidates[0]);
    if (fresh.mbid === group && fresh.artistMbid === identity(artist))
      return fresh;
  }
  throw new ApiError(
    409,
    'Lidarr could not confirm a unique match for this artist and album.',
  );
}

// A request must still match the exact credit and release group when it leaves
// the discovery cache. Never use a free-text match as the submission target.
export async function refreshSelection(read: Read, item: Music) {
  const group = identity(item.mbid);
  const candidates = await load(read, 'album/lookup', {
    term: 'mbid:' + group,
  });
  if (candidates.length !== 1) invalid();
  const fresh = album(candidates[0]);
  if (
    fresh.mbid !== group ||
    fresh.artistMbid !== identity(item.artistMbid) ||
    fresh.type?.toLowerCase() !== item.type?.toLowerCase() ||
    (item.localId && item.localId !== fresh.localId)
  )
    invalid();
  if (fresh.localId) return { fresh };
  const releases = rows(candidates[0].releases);
  const selected = releases.filter((r) => r.monitored === true);
  if (
    selected.length !== 1 ||
    releases.some((r) => typeof r.monitored !== 'boolean') ||
    !Array.isArray(candidates[0].secondaryTypes) ||
    candidates[0].secondaryTypes.length !== fresh.secondaryTypes?.length
  )
    invalid();
  const edition = identity(selected[0].foreignReleaseId);
  if (
    releases.some(
      (r) => r !== selected[0] && identity(r.foreignReleaseId) === edition,
    )
  )
    invalid();
  return { fresh, release: selected[0] };
}
