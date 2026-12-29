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
  return details ? { listener, staff: details } : unknown;
}
