import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diagnose, edition, recovery } from './match.mts';

const release = {
  id: 2,
  albumId: 1,
  trackCount: 2,
  disambiguation: 'Deluxe Edition',
  monitored: true,
};
const tracks = [5, 6].map((id) => ({
  id,
  albumId: 1,
  hasFile: true,
  trackFileId: id + 10,
}));
const files = tracks.map((t) => ({ id: t.trackFileId, albumId: 1, size: 48 }));
const base = { albumId: 1, trackReleaseId: 2, releases: [release], tracks };
const manual = tracks.map((t) => ({
  album: { id: 1 },
  albumReleaseId: 2,
  downloadId: 'lab',
  tracks: [t],
  rejections: [],
}));
const hold = {
  ...base,
  manual: [{ ...manual[0], rejections: [{ reason: 'Has missing tracks' }] }],
  downloadId: 'lab',
  queue: {
    totalRecords: 2,
    records: [
      {
        albumId: 1,
        downloadId: 'different',
        status: 'completed',
        trackedDownloadState: 'importFailed',
      },
      {
        albumId: 1,
        downloadId: 'lab',
        status: 'completed',
        trackedDownloadState: 'importFailed',
      },
    ],
  },
};
const restored = { ...base, files, releaseId: 2, expectedIds: [5, 6] };
test('same-length editions use release and track IDs, never count or title', () => {
  const other = {
    ...release,
    id: 1,
    disambiguation: 'Standard',
    monitored: false,
  };
  const input = { ...base, manual, releases: [other, release] };
  assert.equal(edition(input)?.name, 'deluxe');
  assert.equal(edition({ ...input, trackReleaseId: 1 }), null);
  assert.equal(edition({ ...input, releases: [other] }), null);
  assert.equal(
    edition({
      ...input,
      releases: [{ ...release, disambiguation: 'Secret path' }],
    })?.name,
    'unspecified',
  );
});
test('partial deluxe hold correlates across unrelated queue rows', () => {
  const result = diagnose(hold);
  assert.equal(result.listener, 'Import under review');
  assert.deepEqual(
    result.staff && 'edition' in result.staff && result.staff.edition,
    {
      releaseId: 2,
      name: 'deluxe',
      expectedTracks: 2,
      mappedTracks: 1,
      missingTracks: 1,
      monitored: true,
    },
  );
  assert.equal(
    diagnose({ ...hold, downloadId: 'different' }).listener,
    'Status unavailable',
  );
});
test('duplicate, foreign and mixed mappings stay unresolved', () => {
  for (const mixed of [
    [manual[0], manual[0]],
    [manual[0], { ...manual[1], albumReleaseId: 1 }],
    [{ ...manual[0], tracks: [{ id: 99 }] }],
    [{ ...manual[0], album: { id: 44 } }],
  ]) {
    assert.equal(edition({ ...base, manual: mixed }), null);
  }
});
test('full release coverage is independent of queue state', () => {
  assert.deepEqual(recovery(restored), {
    state: 'imported',
    covered: 2,
    expected: 2,
  });
  assert.equal(
    recovery({ ...restored, files: files.slice(1) }).state,
    'incomplete',
  );
  assert.equal(
    recovery({
      ...restored,
      tracks: [tracks[0], { ...tracks[1], hasFile: false }],
    }).state,
    'incomplete',
  );
});
test('wrong release, malformed catalog and foreign or empty files fail closed', () => {
  for (const changes of [
    { releaseId: 1 },
    { trackReleaseId: 1 },
    { expectedIds: [5, 7] },
    { expectedIds: [5, 5] },
    { tracks: [] },
    { tracks: [tracks[0], tracks[0]] },
    { releases: [{ ...release, monitored: false }] },
    { releases: [release, { ...release, id: 1 }] },
    { files: [files[0], { ...files[1], albumId: 2 }] },
    { files: [files[0], { ...files[1], size: 0 }] },
  ]) {
    assert.equal(recovery({ ...restored, ...changes }).state, 'unknown');
  }
});

test('a corrected preview supersedes stale matching guidance without proving recovery', () => {
  const result = diagnose({
    ...hold,
    manual,
    queue: {
      totalRecords: 1,
      records: [
        {
          ...hold.queue.records[1],
          statusMessages: [{ messages: ['Has missing tracks'] }],
        },
      ],
    },
  });
  assert.equal(result.listener, 'Import under review');
  assert.equal(result.staff?.finding, 'review');
});
