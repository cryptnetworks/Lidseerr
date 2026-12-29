// Lidarr 3.1.6.5079. Treat upstream text as private, untrusted evidence.
type Row = Record<string, unknown>;
function row(value: unknown): value is Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function rows(value: unknown): value is Row[] {
  return Array.isArray(value) && value.every(row);
}
function id(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

const advice = {
  path: 'Check the download path mapping and Lidarr read access.',
  unmatched:
    'Compare the selected edition with the unmapped files before changing releases.',
  missing: 'Check for missing files, disc folders and the selected edition.',
  metadata: 'Check artist, album and track tags against the selected release.',
  similarity: 'Compare the proposed release and track mappings in Lidarr.',
  multiple: 'Review multiple versions separately in Lidarr.',
  unknown: 'Inspect the import in Lidarr. The cause is unconfirmed.',
};
type Reason = keyof typeof advice;

function reason(message: unknown): Reason {
  if (typeof message !== 'string') return 'unknown';
  if (message === 'Has unmatched tracks') return 'unmatched';
  if (message === 'Has missing tracks') return 'missing';
  if (message === 'Multiple versions of an album not supported')
    return 'multiple';
  if (
    /^(Couldn't find similar album for |Couldn't parse (album|track) from: |Unknown Artist(?:$| for file: ))/.test(
      message,
    )
  )
    return 'metadata';
  if (
    /^(Album match is not close enough: |Worst track match: |No tracks matched$)/.test(
      message,
    )
  )
    return 'similarity';
  if (
    /^(Import failed, path does not exist or is not accessible by Lidarr: |\[.*\] is not a valid local path\. You may need a Remote Path Mapping\.$|Import path is mapped to an artist folder$)/.test(
      message,
    )
  )
    return 'path';
  return 'unknown';
}

function summarize(messages: unknown[]) {
  const reasons = new Set(messages.map(reason));
  reasons.delete('unknown');
  const finding: Reason = reasons.size === 1 ? [...reasons][0] : 'unknown';
  return { finding, guidance: advice[finding] };
}

// Also exercised directly by the isolated folder lab. Files and tracks are distinct.
export function inspectFiles(files: unknown, queueMessages?: unknown[]) {
  if (!rows(files) || files.length === 0) return null;
  const messages: unknown[] = [];
  const tracks = new Set<number>();
  const releases = new Set<number>();
  let unmappedFiles = 0;
  for (const file of files) {
    if (file.albumReleaseId != null && file.albumReleaseId !== 0) {
      if (!id(file.albumReleaseId)) return null;
      releases.add(file.albumReleaseId);
      if (releases.size > 1) return null;
    }
    if (!rows(file.rejections) || !rows(file.tracks)) return null;
    for (const rejection of file.rejections) {
      if (typeof rejection.reason !== 'string') return null;
      messages.push(rejection.reason);
    }
    if (!file.tracks.length) unmappedFiles++;
    for (const track of file.tracks) {
      if (!id(track.id)) return null;
      tracks.add(track.id);
    }
  }
  return {
    files: files.length,
    mappedTracks: tracks.size,
    unmappedFiles,
    rejected: messages.length > 0,
    ...(queueMessages || messages.length
      ? summarize(messages.concat(queueMessages ?? []))
      : {
          finding: 'none',
          guidance: 'No file rejections reported. Verify import separately.',
        }),
  };
}

const unknown = { listener: 'Status unavailable', staff: summarize([]) };

// Input represents a single complete observation from a trusted adapter.
// The target identifiers must come from a prior request, never from the listener.
export function diagnose(input: unknown) {
  if (
    !row(input) ||
    !id(input.albumId) ||
    typeof input.downloadId !== 'string' ||
    !input.downloadId.trim() ||
    !row(input.queue) ||
    !rows(input.queue.records) ||
    input.queue.totalRecords !== input.queue.records.length
  )
    return unknown;
  const matches = input.queue.records.filter(
    (item) => item.downloadId === input.downloadId,
  );
  const item = matches[0];
  if (
    matches.length !== 1 ||
    item.albumId !== input.albumId ||
    item.status !== 'completed'
  )
    return unknown;
  if (
    item.trackedDownloadState === 'importPending' ||
    item.trackedDownloadState === 'importing'
  ) {
    return { listener: 'Processing', staff: null };
  }
  if (
    item.trackedDownloadState !== 'importBlocked' &&
    item.trackedDownloadState !== 'importFailed'
  )
    return unknown;
  const listener = 'Import under review';
  const messages: unknown[] = [];
  if (rows(item.statusMessages)) {
    for (const group of item.statusMessages) {
      // Titles often contain filenames. Only explicitly recognized path warnings count.
      if (reason(group.title) === 'path') messages.push(group.title);
      if (Array.isArray(group.messages)) messages.push(...group.messages);
    }
  }
  if (reason(item.errorMessage) === 'path') messages.push(item.errorMessage);
  const queue = summarize(messages);
  if (
    input.manual === undefined ||
    (Array.isArray(input.manual) && !input.manual.length)
  ) {
    return { listener, staff: queue };
  }
  if (
    !rows(input.manual) ||
    input.manual.some(
      (file) =>
        file.downloadId !== input.downloadId ||
        (file.album != null &&
          (!row(file.album) || file.album.id !== input.albumId)),
    )
  )
    return unknown;
  const details = inspectFiles(input.manual, messages);
  if (!details) return unknown;
  if (input.releases === undefined) return { listener, staff: details };
  const candidate = edition(input);
  if (!candidate) return unknown;
  const staff = { ...details, edition: candidate };
  if (
    !details.rejected &&
    !candidate.missingTracks &&
    !details.unmappedFiles &&
    ['missing', 'unmatched', 'similarity', 'metadata'].includes(queue.finding)
  ) {
    return {
      listener,
      staff: {
        ...staff,
        finding: 'review',
        guidance:
          'All tracks now map. Review the corrected preview in Lidarr and verify the import.',
      },
    };
  }
  return { listener, staff };
}

// Only Lidarr's mapped release ID selects an edition. Never infer it from file counts.
export function edition(input: unknown) {
  if (
    !row(input) ||
    !id(input.albumId) ||
    !rows(input.manual) ||
    !rows(input.releases) ||
    !rows(input.tracks)
  )
    return null;
  const releaseId = input.manual[0]?.albumReleaseId;
  if (!id(releaseId)) return null;
  const releases = input.releases.filter((r) => r.id === releaseId);
  const release = releases[0];
  if (
    releases.length !== 1 ||
    release.albumId !== input.albumId ||
    !id(release.trackCount) ||
    release.trackCount !== input.tracks.length ||
    input.trackReleaseId !== releaseId
  )
    return null;
  const expected = new Set<number>();
  for (const t of input.tracks) {
    if (!id(t.id) || t.albumId !== input.albumId || expected.has(t.id))
      return null;
    expected.add(t.id);
  }
  const mapped = new Set<number>();
  for (const file of input.manual) {
    if (
      file.albumReleaseId !== releaseId ||
      !row(file.album) ||
      file.album.id !== input.albumId ||
      !rows(file.tracks) ||
      !rows(file.rejections)
    )
      return null;
    for (const t of file.tracks) {
      if (!id(t.id) || !expected.has(t.id) || mapped.has(t.id)) return null;
      mapped.add(t.id);
    }
  }
  const label =
    typeof release.disambiguation === 'string'
      ? release.disambiguation.trim().toLowerCase()
      : '';
  const name = /^(standard|deluxe)( edition)?$/.test(label)
    ? label.split(' ')[0]
    : 'unspecified';
  return {
    releaseId,
    name,
    expectedTracks: expected.size,
    mappedTracks: mapped.size,
    missingTracks: expected.size - mapped.size,
    monitored: release.monitored === true,
  };
}

// Adapter supplies a fresh album, the release-specific track response and album file list.
// Compare against the release and track IDs recorded at the hold, independent of queue status.
export function recovery(input: unknown) {
  const unknown = { state: 'unknown' };
  if (
    !row(input) ||
    !id(input.albumId) ||
    !id(input.releaseId) ||
    !rows(input.releases) ||
    !rows(input.tracks) ||
    !rows(input.files) ||
    !Array.isArray(input.expectedIds) ||
    input.trackReleaseId !== input.releaseId
  )
    return unknown;
  const selected = input.releases.filter((r) => r.monitored === true);
  const release = selected[0];
  if (
    selected.length !== 1 ||
    release.id !== input.releaseId ||
    release.albumId !== input.albumId ||
    !id(release.trackCount) ||
    release.trackCount !== input.tracks.length ||
    input.expectedIds.length !== release.trackCount ||
    !input.expectedIds.every(id) ||
    input.releases.filter((r) => r.id === input.releaseId).length !== 1
  )
    return unknown;
  const remaining = new Set(input.expectedIds);
  const files = new Set<number>();
  for (const file of input.files) {
    if (
      file.albumId !== input.albumId ||
      !id(file.id) ||
      !id(file.size) ||
      files.has(file.id)
    )
      return unknown;
    files.add(file.id);
  }
  let covered = 0;
  for (const track of input.tracks) {
    if (
      track.albumId !== input.albumId ||
      (track.albumReleaseId != null && track.albumReleaseId !== release.id) ||
      !id(track.id) ||
      !remaining.delete(track.id)
    )
      return unknown;
    if (
      track.hasFile === true &&
      id(track.trackFileId) &&
      files.delete(track.trackFileId)
    )
      covered++;
  }
  if (covered === release.trackCount && files.size) return unknown;
  return {
    state: covered === release.trackCount ? 'imported' : 'incomplete',
    covered,
    expected: release.trackCount,
  };
}
