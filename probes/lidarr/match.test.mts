import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { diagnose, inspectFiles } from './match.mts';

const secret = 'private-fixture-name';
const target = { albumId: 7, downloadId: 'download-1' };
const blocked = {
  ...target,
  status: 'completed',
  trackedDownloadState: 'importBlocked',
  outputPath: secret,
  trackFileCount: 99,
  statusMessages: [{ title: secret, messages: ['Has unmatched tracks'] }],
};
const queue = { totalRecords: 1, records: [blocked] };
const snapshot = { ...target, queue };
const file = {
  downloadId: target.downloadId,
  album: { id: 7 },
  tracks: [{ id: 12 }],
  path: secret,
  rejections: [{ reason: 'Has unmatched tracks' }],
};

test('hold uses direct evidence, exposes no private payload and never counts queue fields as files', () => {
  const result = diagnose({
    ...snapshot,
    manual: [file, { ...file, tracks: [] }],
  });
  assert.deepEqual(result, {
    listener: 'Import under review',
    staff: {
      finding: 'unmatched',
      files: 2,
      mappedTracks: 1,
      unmappedFiles: 1,
      rejected: true,
      guidance:
        'Compare the selected edition with the unmapped files before changing releases.',
    },
  });
});
test('queue alone can explain missing tracks', () => {
  const item = {
    ...blocked,
    statusMessages: [{ title: secret, messages: ['Has missing tracks'] }],
  };
  assert.equal(
    diagnose({ ...snapshot, queue: { ...queue, records: [item] } }).staff
      ?.finding,
    'missing',
  );
});
test('pending and active imports are not matching failures', () => {
  for (const state of ['importPending', 'importing']) {
    assert.equal(
      diagnose({
        ...snapshot,
        queue: {
          ...queue,
          records: [{ ...blocked, trackedDownloadState: state }],
        },
      }).listener,
      'Processing',
    );
  }
});
test('ambiguous or incomplete identifiers cannot establish an album match', () => {
  for (const value of [
    null,
    {},
    { ...snapshot, downloadId: '' },
    { ...snapshot, albumId: 8 },
    { ...snapshot, queue: { totalRecords: 0, records: [] } },
    {
      ...snapshot,
      queue: {
        totalRecords: 2,
        records: [blocked, { ...blocked, albumId: 8 }],
      },
    },
    { ...snapshot, queue: { ...queue, totalRecords: 2 } },
    { ...snapshot, manual: [{ ...file, album: { id: 9 } }] },
    { ...snapshot, manual: [{ ...file, downloadId: 'other' }] },
    { ...snapshot, manual: [{ ...file, tracks: [{}] }] },
    {
      ...snapshot,
      queue: {
        ...queue,
        records: [{ ...blocked, trackedDownloadState: 'imported' }],
      },
    },
  ]) {
    assert.equal(diagnose(value).listener, 'Status unavailable');
  }
});
test('explicit path failure and conflicting evidence stay distinct', () => {
  const item = {
    ...blocked,
    statusMessages: [
      {
        title:
          '[' +
          secret +
          '] is not a valid local path. You may need a Remote Path Mapping.',
        messages: [],
      },
    ],
  };
  const data = { ...snapshot, queue: { ...queue, records: [item] } };
  assert.equal(diagnose(data).staff?.finding, 'path');
  assert.equal(diagnose({ ...data, manual: [file] }).staff?.finding, 'unknown');
  assert.ok(!JSON.stringify(diagnose(data)).includes(secret));
});
test('mapped track IDs are unique and do not imply a completed import', () => {
  const good = { ...file, rejections: [] };
  const result = inspectFiles([good, good]);
  assert.equal(result?.mappedTracks, 1);
  assert.equal(result?.finding, 'none');
  assert.equal(inspectFiles([]), null);
});
test('unknown or sensitive rejection text is never reflected', () => {
  for (const [reason, code] of [
    ["Couldn't find similar album for " + secret, 'metadata'],
    ['Album match is not close enough: ' + secret, 'similarity'],
    ['Worst track match: ' + secret, 'similarity'],
    ['No tracks matched', 'similarity'],
    [secret, 'unknown'],
  ]) {
    const result = inspectFiles([{ ...file, rejections: [{ reason }] }]);
    assert.equal(result?.finding, code);
    assert.ok(!JSON.stringify(result).includes(secret));
  }
});
test('CLI fails safely on invalid and oversized JSON', () => {
  for (const input of [secret, 'x'.repeat(2000001)]) {
    const r = spawnSync(
      process.execPath,
      [fileURLToPath(new URL('probe.mts', import.meta.url))],
      { input, encoding: 'utf8' },
    );
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr, 'Invalid or oversized observation.\n');
  }
});
test('mixed release IDs and conflicting file rejections never select an edition', () => {
  assert.equal(
    diagnose({
      ...snapshot,
      manual: [
        { ...file, albumReleaseId: 1 },
        { ...file, albumReleaseId: 2 },
      ],
    }).listener,
    'Status unavailable',
  );
  assert.equal(
    diagnose({
      ...snapshot,
      manual: [
        file,
        { ...file, rejections: [{ reason: 'Has missing tracks' }] },
      ],
    }).staff?.finding,
    'unknown',
  );
});
