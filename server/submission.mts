import { setTimeout as pause } from 'node:timers/promises';
import { posix, win32 } from 'node:path';
import type { Preset } from './request-presets.mts';
import { albumStatus } from './album-status.mts';
import { fields, rows } from './media.mts';
import type { Read } from './service.mts';

export type SubmissionTarget = {
  group: string;
  artist: string;
  localId?: number;
  preset?: Preset;
  edition?: { id: string; tracks: number };
  root: number;
  quality: number;
  metadata: number;
};
export type Write = (
  route: 'artist' | 'album/monitor' | 'command',
  payload: Record<string, unknown>,
) => Promise<unknown>;
type Row = Record<string, unknown>;
type Identity = { artist: Row; album: Row };
// Error text from a provider can contain paths, secrets and internal hosts.
// Store a fixed phase and expose only this static guidance to staff.
export const preflightPhases = {
  version:
    'Could not confirm the supported Lidarr version. Check service health and compatibility.',
  identity:
    'Lidarr did not confirm one artist and release group for the approved target.',
  profile:
    'The release profile, file coverage or previous search requires review.',
  edition:
    'Verify the monitored edition, track count and existing artist settings.',
  settings:
    'Check the approved profiles, tags and accessible root folder in Lidarr.',
  queue: 'Check for another search, refresh or download in the Lidarr queue.',
  approval:
    'The artist, monitoring state or delivery policy changed before submission.',
};
export type PreflightPhase = keyof typeof preflightPhases;
function requireSafe(condition: unknown): asserts condition {
  if (!condition) throw Error('Submission requires review');
}
function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}
function mbid(value: unknown) {
  requireSafe(
    typeof value === 'string' &&
      /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(value) &&
      /[a-f1-9]/i.test(value),
  );
  return value.toLowerCase();
}
function single(list: Row[]) {
  requireSafe(list.length === 1);
  return list[0];
}
function selected(album: Row) {
  const releases = rows(album.releases);
  requireSafe(releases.every((r) => typeof r.monitored === 'boolean'));
  const release = single(releases.filter((r) => r.monitored));
  requireSafe(positive(release.trackCount));
  const id = mbid(release.foreignReleaseId);
  requireSafe(
    releases.every((r) => r === release || mbid(r.foreignReleaseId) !== id),
  );
  return JSON.stringify([id, release.trackCount, release.status]);
}
function path(value: unknown) {
  requireSafe(
    typeof value === 'string' &&
      (posix.isAbsolute(value) || win32.isAbsolute(value)) &&
      !/[\p{Cc}\p{Cf}]/u.test(value) &&
      !value.split(/[\\/]/).some((s) => s === '..' || s === '.'),
  );
  return value.replaceAll('\\', '/').replace(/\/+$/, '');
}
function artistSettings(artist: Row) {
  requireSafe(
    positive(artist.id) &&
      artist.monitored === true &&
      Array.isArray(artist.tags) &&
      artist.tags.every(positive) &&
      typeof artist.monitorNewItems === 'string' &&
      positive(artist.metadataProfileId) &&
      positive(artist.qualityProfileId),
  );
  return JSON.stringify([
    artist.id,
    artist.path,
    artist.qualityProfileId,
    artist.metadataProfileId,
    artist.monitored,
    artist.monitorNewItems,
    [...artist.tags].sort(),
  ]);
}
async function settings(read: Read, target: SubmissionTarget, artist?: Row) {
  const [roots, qualities] = await Promise.all(
    ['rootfolder', 'qualityprofile'].map((route) => read(route).then(rows)),
  );
  const root = single(roots.filter((r) => r.id === target.root));
  requireSafe(root.accessible === true);
  const directory = path(root.path);
  single(qualities.filter((p) => p.id === target.quality));
  if (artist) {
    const folder = path(artist.path);
    requireSafe(
      roots.some(
        (r) => r.accessible === true && folder.startsWith(path(r.path) + '/'),
      ),
    );
    single(qualities.filter((p) => p.id === artist.qualityProfileId));
  }
  return { root: root.path, directory };
}

async function localIdentity(read: Read, target: SubmissionTarget) {
  const [artists, albums] = await Promise.all([
    read('artist', { mbId: target.artist }).then(rows),
    read('album', { foreignAlbumId: target.group }).then(rows),
  ]);
  if (!artists.length && !albums.length) {
    requireSafe(target.localId === undefined);
    return;
  }
  const artist = single(artists),
    album = single(albums);
  requireSafe(
    mbid(artist.foreignArtistId) === target.artist &&
      album.artistId === artist.id &&
      mbid(album.foreignAlbumId) === target.group &&
      positive(album.id) &&
      (target.localId === undefined || target.localId === album.id),
  );
  return { artist, album };
}
async function localState(read: Read, { album, artist }: Identity) {
  requireSafe(
    fields(album.artist).metadataProfileId === artist.metadataProfileId,
  );
  const release = selected(album);
  const discography = rows(
    await read('album', { artistId: String(artist.id) }),
  );
  const matching = single(discography.filter((a) => a.id === album.id));
  requireSafe(
    matching.artistId === artist.id &&
      mbid(matching.foreignAlbumId) === mbid(album.foreignAlbumId) &&
      matching.monitored === album.monitored &&
      selected(matching) === release,
  );
  const siblings = discography
    .filter((a) => a.id !== album.id)
    .map((a) => {
      requireSafe(
        positive(a.id) &&
          a.artistId === artist.id &&
          mbid(a.foreignAlbumId) !== mbid(album.foreignAlbumId) &&
          typeof a.monitored === 'boolean',
      );
      return JSON.stringify([a.id, a.foreignAlbumId, a.monitored, selected(a)]);
    })
    .sort();
  return {
    artist,
    album,
    release,
    settings: artistSettings(artist),
    siblings,
    onlyTarget: discography.every((a) => a.id === album.id || !a.monitored),
  };
}

async function remoteState(read: Read, target: SubmissionTarget) {
  const [artists, albums] = await Promise.all([
    read('artist/lookup', { term: 'mbid:' + target.artist }).then(rows),
    read('album/lookup', { term: 'mbid:' + target.group }).then(rows),
  ]);
  const artist = single(artists),
    album = single(albums);
  const absent = (id: unknown) => id === undefined || id === 0;
  requireSafe(
    absent(artist.id) &&
      absent(album.id) &&
      absent(album.artistId) &&
      absent(fields(album.artist).id) &&
      mbid(artist.foreignArtistId) === target.artist &&
      mbid(album.foreignAlbumId) === target.group &&
      mbid(fields(album.artist).foreignArtistId) === target.artist &&
      typeof artist.artistName === 'string' &&
      artist.artistName.trim() &&
      !/[\p{Cc}\p{Cf}]/u.test(artist.artistName),
  );
  return { artist, album };
}

async function assess(
  read: Read,
  target: SubmissionTarget,
  album: Row,
  local: boolean,
) {
  // Reuse the coverage checks against this identity snapshot. Refresh all data
  // after monitoring instead of assuming a write response describes the library.
  const profiles = await read('metadataprofile')
    .then(rows)
    .catch(() => []);
  const snapshot: Read = async (route, params) =>
    route === 'album'
      ? local
        ? [album]
        : []
      : route === 'metadataprofile'
        ? profiles
        : read(route, params);
  const status = await albumStatus(
    snapshot,
    {
      kind: 'album',
      id: target.group,
      mbid: target.group,
      artistMbid: target.artist,
      title: '',
      type: typeof album.albumType === 'string' ? album.albumType : undefined,
      secondaryTypes: Array.isArray(album.secondaryTypes)
        ? album.secondaryTypes
        : undefined,
    },
    target.metadata,
  );
  if (status.state === 'imported') {
    requireSafe(
      !target.edition ||
        (target.edition.id === status.releaseMbid &&
          target.edition.tracks === status.expected),
    );
    return 'finished' as const;
  }
  requireSafe(
    status.state === 'missing' &&
      status.profile === 'allowed' &&
      !album.lastSearchTime,
  );
  return single(profiles.filter((p) => p.id === target.metadata));
}

function refreshFor(task: Row, artistId: unknown) {
  if (task.name !== 'RefreshArtist' && task.name !== 'RescanArtist')
    return false;
  const scope = fields(task.body).artistId;
  return !positive(scope) || scope === artistId;
}
function completed(task: Row) {
  return task.status === 'completed' && task.result === 'successful';
}

async function idle(read: Read, albumId: unknown, artistId: unknown) {
  const tasks = rows(await read('command'));
  for (const task of tasks) {
    requireSafe(typeof task.name === 'string' && task.name);
    if (refreshFor(task, artistId)) requireSafe(completed(task));
    if (!/search/i.test(task.name)) continue;
    const body = fields(task.body);
    if (task.name === 'AlbumSearch') {
      requireSafe(
        Array.isArray(body.albumIds) &&
          body.albumIds.length &&
          body.albumIds.every(positive) &&
          !body.albumIds.some((id) => id === albumId),
      );
    } else {
      requireSafe(
        completed(task) &&
          positive(body.artistId) &&
          body.artistId !== artistId,
      );
    }
  }
  const queue = fields(await read('queue', { page: '1', pageSize: '1000' }));
  const records = rows(queue.records);
  requireSafe(
    records.length === queue.totalRecords &&
      records.every((r) => positive(r.albumId) && r.albumId !== albumId),
  );
}

async function settle(read: Read, artistId: number) {
  for (let attempt = 0; attempt < 20; attempt++) {
    await pause(250);
    const refresh = rows(await read('command')).filter((task) =>
      refreshFor(task, artistId),
    );
    if (refresh.every(completed)) return;
    requireSafe(
      refresh.every(
        (task) =>
          completed(task) ||
          task.status === 'queued' ||
          task.status === 'started',
      ),
    );
  }
  throw Error('Artist refresh incomplete');
}

async function search(read: Read, write: Write, id: number) {
  const response = fields(
    await write('command', { name: 'AlbumSearch', albumIds: [id] }),
  );
  const commandId = response.id;
  requireSafe(positive(commandId));
  let task = response;
  for (let attempt = 0; ; attempt++) {
    const ids = fields(task.body).albumIds;
    requireSafe(
      task.id === commandId &&
        task.name === 'AlbumSearch' &&
        Array.isArray(ids) &&
        ids.length === 1 &&
        ids[0] === id,
    );
    if (completed(task)) return;
    requireSafe(
      attempt < 20 && (task.status === 'queued' || task.status === 'started'),
    );
    await pause(250);
    task = fields(await read('command/' + commandId));
  }
}

// The caller must persist intent and gate each write. Never replay a failed
// mutation, compensate by unmonitoring, or broaden an album search.
export async function submitAlbum(
  read: Read,
  write: Write,
  target: SubmissionTarget,
  stopped?: (phase: PreflightPhase) => void,
): Promise<'finished' | 'submitted' | 'review'> {
  let phase: PreflightPhase = 'identity';
  try {
    target = {
      ...target,
      group: mbid(target.group),
      artist: mbid(target.artist),
    };
    requireSafe([target.root, target.quality, target.metadata].every(positive));
    phase = 'version';
    const status = fields(await read('system/status'));
    requireSafe(status.appName === 'Lidarr' && status.version === '3.1.6.5079');
    phase = 'identity';
    const local = await localIdentity(read, target);
    requireSafe(!target.preset || !local);
    const { album, artist } = local ?? (await remoteState(read, target));
    phase = 'profile';
    const profile = await assess(read, target, album, !!local);
    if (profile === 'finished') return 'finished';
    phase = 'edition';
    const before = local && (await localState(read, local));
    const release = before?.release ?? selected(album);
    if (target.edition) {
      const monitored = single(
        rows(album.releases).filter((r) => r.monitored === true),
      );
      requireSafe(
        mbid(monitored.foreignReleaseId) === mbid(target.edition.id) &&
          monitored.trackCount === target.edition.tracks,
      );
    }
    const tags = target.preset?.tag ? [target.preset.tag] : [];
    phase = 'settings';
    const config = await settings(read, target, before?.artist);
    phase = 'queue';
    await idle(read, album.id, artist.id);
    phase = 'approval';
    let artistId = artist.id;
    if (before) {
      requireSafe(album.monitored === false);
      await write('album/monitor', { albumIds: [album.id], monitored: true });
    } else {
      phase = 'profile';
      const status = single(
        rows(album.releases).filter((r) => r.monitored),
      ).status;
      const rule = single(
        rows(profile.releaseStatuses).filter(
          (r) => fields(r.releaseStatus).name === status,
        ),
      );
      requireSafe(typeof status === 'string' && rule.allowed === true);
      // Metadata lookups can be slow. An artist added in the meantime must
      // never receive an artist-wide POST using the server defaults.
      phase = 'identity';
      requireSafe(!(await localIdentity(read, target)));
      phase = 'settings';
      const added = fields(
        await write('artist', {
          foreignArtistId: target.artist,
          artistName: artist.artistName,
          rootFolderPath: config.root,
          qualityProfileId: target.quality,
          metadataProfileId: target.metadata,
          tags,
          monitored: true,
          monitorNewItems: 'none',
          addOptions: {
            albumsToMonitor: [target.group],
            searchForMissingAlbums: false,
          },
        }),
      );
      artistId = added.id;
      requireSafe(
        positive(artistId) && mbid(added.foreignArtistId) === target.artist,
      );
      await settle(read, artistId);
    }
    const updated = await localIdentity(read, target);
    requireSafe(updated);
    const after = await localState(read, updated);
    requireSafe(
      after.artist.id === artistId &&
        after.album.monitored === true &&
        after.release === release &&
        positive(after.album.id),
    );
    if (before) {
      requireSafe(
        after.album.id === before.album.id &&
          before.settings === after.settings &&
          JSON.stringify(before.siblings) === JSON.stringify(after.siblings),
      );
    } else {
      requireSafe(
        after.onlyTarget &&
          after.artist.monitorNewItems === 'none' &&
          after.artist.metadataProfileId === target.metadata &&
          after.artist.qualityProfileId === target.quality &&
          Array.isArray(after.artist.tags) &&
          JSON.stringify(after.artist.tags) === JSON.stringify(tags) &&
          path(after.artist.path).startsWith(config.directory + '/'),
      );
    }
    const refreshed = await settings(read, target, after.artist);
    requireSafe(refreshed.root === config.root);
    if ((await assess(read, target, after.album, true)) === 'finished')
      return 'finished';
    await idle(read, after.album.id, artistId);
    await search(read, write, after.album.id);
    return 'submitted';
  } catch {
    stopped?.(phase);
    return 'review';
  }
}
