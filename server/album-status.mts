import type { AlbumStatus, Music } from '../shared/contracts.mts';
import type { Read } from './service.mts';

type Row = Record<string, unknown>;
function row(value: unknown): value is Row {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function rows(value: unknown): value is Row[] {
  return Array.isArray(value) && value.every(row);
}
function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}
function mbid(value: unknown) {
  return typeof value === 'string' &&
    /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value) &&
    /[1-9a-f]/i.test(value)
    ? value.toLowerCase()
    : undefined;
}
function unknown(
  reason: NonNullable<AlbumStatus['reason']>,
  profile: AlbumStatus['profile'] = 'unknown',
): AlbumStatus {
  return { state: 'unknown', profile, tracks: [], reason };
}

function display(value: unknown) {
  if (typeof value !== 'string') return '';
  const normalized = value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '').trim();
  if (
    /(?:^[/\\]|\s[/\\]\S+[/\\]|:\/\/|\b[A-Za-z]:\\|[a-f0-9]{32}|(?:api[ _-]?key|password|token)\s*[:=])/i.test(
      normalized,
    )
  )
    return '';
  return normalized.slice(0, 180);
}
function trackDetails(t: Row, index: number): AlbumStatus['tracks'][number] {
  const number =
    typeof t.trackNumber === 'string' || positive(t.trackNumber)
      ? String(t.trackNumber)
      : '';
  return {
    title: display(t.title) || 'Untitled track',
    disc: positive(t.mediumNumber) ? t.mediumNumber : 1,
    number: /^[a-z0-9-]{1,8}$/i.test(number)
      ? number
      : String(
          positive(t.absoluteTrackNumber) ? t.absoluteTrackNumber : index + 1,
        ),
    ...(positive(t.duration)
      ? { duration: Math.round(t.duration / 1000) }
      : {}),
    hasFile: t.hasFile === true,
  };
}

// Only the monitored release identifies the current edition. Similar names,
// counts and file paths cannot establish a release group or track mapping.
function selectedRelease(album: Row) {
  if (
    !rows(album.releases) ||
    album.releases.some((r) => typeof r.monitored !== 'boolean')
  )
    return;
  const selected = album.releases.filter((r) => r.monitored);
  const release = selected[0];
  if (
    selected.length !== 1 ||
    !positive(release.id) ||
    release.albumId !== album.id ||
    !mbid(release.foreignReleaseId) ||
    !positive(release.trackCount) ||
    album.releases.some(
      (r) =>
        r !== release &&
        (r.id === release.id ||
          mbid(r.foreignReleaseId) === mbid(release.foreignReleaseId)),
    )
  )
    return;
  return release;
}

function coverage(
  album: Row,
  release: Row,
  tracks: unknown,
  files: unknown,
  profile: AlbumStatus['profile'],
): AlbumStatus {
  if (!rows(tracks) || !rows(files)) return unknown('unavailable', profile);
  if (
    tracks.length !== release.trackCount ||
    (row(album.statistics) &&
      album.statistics.trackFileCount != null &&
      album.statistics.trackFileCount !== files.length)
  )
    return unknown('ambiguous', profile);
  const evidence = new Set<number>();
  for (const file of files) {
    if (
      file.albumId !== album.id ||
      !positive(file.id) ||
      !positive(file.size) ||
      evidence.has(file.id) ||
      (file.artistId != null && file.artistId !== album.artistId)
    )
      return unknown('ambiguous', profile);
    evidence.add(file.id);
  }
  const ids = new Set<number>();
  for (const t of tracks) {
    if (
      !positive(t.id) ||
      ids.has(t.id) ||
      t.albumId !== album.id ||
      (t.albumReleaseId != null && t.albumReleaseId !== release.id) ||
      (t.artistId != null && t.artistId !== album.artistId) ||
      typeof t.hasFile !== 'boolean'
    )
      return unknown('ambiguous', profile);
    ids.add(t.id);
    if (t.hasFile) {
      if (!positive(t.trackFileId) || !evidence.delete(t.trackFileId))
        return unknown('ambiguous', profile);
    } else if (t.trackFileId != null && t.trackFileId !== 0)
      return unknown('ambiguous', profile);
  }
  if (evidence.size) return unknown('ambiguous', profile);
  const covered = files.length;
  return {
    state:
      covered === tracks.length ? 'imported' : covered ? 'partial' : 'missing',
    observedAt: Date.now(),
    profile,
    covered,
    releaseMbid: mbid(release.foreignReleaseId),
    expected: tracks.length,
    edition: display(release.disambiguation) || undefined,
    tracks: tracks
      .map(trackDetails)
      .sort(
        (a, b) =>
          a.disc - b.disc ||
          a.number.localeCompare(b.number, 'en', { numeric: true }),
      ),
  };
}

function typeName(value: unknown) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}
function allowed(rules: unknown, type: string, field = 'albumType') {
  if (!rows(rules)) return;
  const matches = rules.filter((rule) => {
    const category = rule[field];
    return row(category) && typeName(category.name) === type;
  });
  const flag = matches[0]?.allowed;
  return matches.length === 1 && typeof flag === 'boolean' ? flag : undefined;
}

async function eligibility(
  read: Read,
  profileId: unknown,
  primary: unknown,
  secondary: unknown,
  release?: Row,
): Promise<AlbumStatus['profile']> {
  const type = typeName(primary);
  if (!type) return 'unknown';
  if (type !== 'album' && type !== 'ep') return 'unsupported';
  if (!positive(profileId)) return 'unknown';
  const profiles = await read('metadataprofile');
  if (!rows(profiles)) throw Error();
  const matches = profiles.filter((p) => p.id === profileId);
  if (matches.length !== 1) throw Error();
  const profile = matches[0];
  const permitted = allowed(profile.primaryAlbumTypes, type);
  if (permitted === undefined) return 'unknown';
  if (!permitted) return 'excluded';
  if (!Array.isArray(secondary)) return 'unknown';
  for (const name of secondary.length ? secondary : ['studio']) {
    const kind = typeName(name);
    if (!kind) return 'unknown';
    const enabled = allowed(profile.secondaryAlbumTypes, kind);
    if (enabled === undefined) return 'unknown';
    if (!enabled) return 'excluded';
  }
  if (release) {
    const status = typeName(release.status);
    if (!status) return 'unknown';
    const enabled = allowed(profile.releaseStatuses, status, 'releaseStatus');
    if (enabled === undefined) return 'unknown';
    if (!enabled) return 'excluded';
  }
  return 'allowed';
}

export async function albumStatus(
  read: Read,
  item: Music,
  profileId?: number,
  lookupRelease?: Row,
): Promise<AlbumStatus> {
  const group = mbid(item.mbid),
    artist = mbid(item.artistMbid);
  if (item.kind !== 'album' || !group || !artist) return unknown('identity');
  try {
    const result = await read('album', { foreignAlbumId: group });
    if (!rows(result)) return unknown('unavailable');
    if (result.length === 0) {
      if (item.localId !== undefined) return unknown('identity');
      const profile = await eligibility(
        read,
        profileId,
        item.type,
        item.secondaryTypes,
        lookupRelease,
      );
      return {
        state: 'missing',
        profile,
        observedAt: Date.now(),
        tracks: [],
        ...(lookupRelease &&
        mbid(lookupRelease.foreignReleaseId) &&
        positive(lookupRelease.trackCount)
          ? {
              releaseMbid: mbid(lookupRelease.foreignReleaseId),
              expected: Number(lookupRelease.trackCount),
            }
          : {}),
      };
    }
    if (result.length !== 1) return unknown('ambiguous');
    const album = result[0];
    if (
      !positive(album.id) ||
      mbid(album.foreignAlbumId) !== group ||
      !row(album.artist) ||
      mbid(album.artist.foreignArtistId) !== artist ||
      !positive(album.artistId) ||
      album.artist.id !== album.artistId ||
      (item.localId !== undefined && String(album.id) !== item.localId)
    )
      return unknown('identity');
    const release = selectedRelease(album);
    if (!release) return unknown('ambiguous');
    // An unavailable profile prevents an eligibility decision. File coverage
    // remains independently verifiable from the album, tracks and files.
    const [profile, tracks, files] = await Promise.all([
      eligibility(
        read,
        album.artist.metadataProfileId ?? profileId,
        album.albumType,
        album.secondaryTypes,
        release,
      ).catch(() => 'unknown' as const),
      read('track', { albumReleaseId: String(release.id) }),
      read('trackfile', { albumId: String(album.id) }),
    ]);
    return coverage(album, release, tracks, files, profile);
  } catch {
    return unknown('unavailable');
  }
}
