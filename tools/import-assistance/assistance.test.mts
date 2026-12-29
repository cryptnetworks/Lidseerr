import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { connection, dashboard } from './server.mts';
import { assistance, type Read } from './service.mts';

const base = 'http://127.0.0.1:8686/';
const hidden = 'SECRET_DOWNLOAD';
const record = {
  id: 55,
  albumId: 1,
  downloadId: hidden,
  status: 'completed',
  trackedDownloadState: 'importFailed',
  outputPath: '/secret/path',
  statusMessages: [{ title: 'private.wav', messages: ['Has missing tracks'] }],
};
const album = {
  id: 1,
  foreignAlbumId: 'group1',
  title: 'Example',
  releases: [
    {
      albumId: 1,
      id: 2,
      foreignReleaseId: 'edition2',
      monitored: true,
      disambiguation: 'Deluxe',
      trackCount: 2,
    },
  ],
};
function setup() {
  const data: Record<string, unknown> = {
    queue: { totalRecords: 1, records: [record] },
    'album/1': album,
    track: [
      { id: 5, albumId: 1 },
      { id: 6, albumId: 1 },
    ],
    manualimport: [
      {
        albumReleaseId: 2,
        album: { id: 1 },
        tracks: [{ id: 5 }],
        downloadId: hidden,
        rejections: [{ reason: 'Has missing tracks' }],
      },
    ],
    trackfile: [],
  };
  const read: Read = async (route) => {
    if (!(route in data)) throw Error();
    return data[route];
  };
  const db = new DatabaseSync(':memory:');
  return { db, data, read, service: assistance(db, read, base) };
}
test('scan deduplicates and redacts diagnostic data in storage and response', async () => {
  const { db, service } = setup();
  await service.scan();
  await service.scan();
  assert.equal(service.list().length, 1);
  assert.equal(service.list()[0].finding, 'missing');
  assert.doesNotMatch(
    JSON.stringify([
      service.list(),
      db.prepare('select * from holds').all(),
      db.prepare('select * from events').all(),
    ]),
    /SECRET|secret|private.wav/,
  );
  db.close();
});
test('queue disappearance, partial coverage and wrong edition cannot clear a hold', async () => {
  const { db, data, service, read } = setup();
  await service.scan();
  const { key } = service.list()[0];
  const resumed = assistance(db, read, base);
  data.queue = { totalRecords: 0, records: [] };
  await resumed.recheck(key);
  assert.notEqual(resumed.list()[0].finding, 'imported');
  data.track = [5, 6].map((id) => ({
    id,
    albumId: 1,
    trackFileId: id,
    hasFile: true,
  }));
  data.trackfile = [{ id: 5, albumId: 1, size: 99 }];
  await resumed.recheck(key);
  assert.equal(resumed.list()[0].covered, 1);
  data.trackfile = [5, 6].map((id) => ({ id, albumId: 1, size: 99 }));
  data['album/1'] = { ...album, foreignAlbumId: 'different' };
  await resumed.recheck(key);
  assert.equal(resumed.list()[0].finding, 'unknown');
  data['album/1'] = album;
  await resumed.recheck(key);
  await resumed.recheck(key);
  assert.equal(resumed.list()[0].finding, 'imported');
  assert.equal(
    db.prepare("select * from events where outcome='imported'").all().length,
    1,
  );
  db.close();
});
test('unavailable checks preserve previous evidence and audit the failure', async () => {
  const { db, data, service } = setup();
  await service.scan();
  const cards = service.list();
  delete data.queue;
  await assert.rejects(service.recheck(cards[0].key));
  assert.deepEqual(service.list(), cards);
  assert.equal(
    db.prepare("select * from events where outcome='unavailable'").all().length,
    1,
  );
  db.close();
});
test('local API enforces access code, host and origin before reads and writes', async () => {
  const { db, read } = setup();
  const app = dashboard(db, read, base, 'local-fixture', 5056);
  const host = '127.0.0.1:5056';
  const headers = {
    host,
    authorization: 'Bearer local-fixture',
    origin: 'http://' + host,
  };
  const url = '/api/holds/scan';
  assert.equal(
    (await app.inject({ url: '/api/holds', headers: { host } })).statusCode,
    401,
  );
  assert.equal(
    (
      await app.inject({
        method: 'POST',
        url,
        headers: { ...headers, origin: 'https://elsewhere.invalid' },
      })
    ).statusCode,
    403,
  );
  assert.equal(
    (
      await app.inject({
        method: 'POST',
        url,
        headers: { ...headers, host: 'elsewhere.invalid' },
      })
    ).statusCode,
    403,
  );
  const res = await app.inject({ method: 'POST', url, headers });
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.json().cards[0].finding, 'missing');
  assert.ok(!res.body.includes(hidden));
  await app.close();
  db.close();
});
test('connection rejects unapproved hosts, cleartext LAN and upstream commands', async () => {
  for (const url of [
    'http://192.168.1.1/',
    'https://example.org/',
    'http://169.254.169.254/',
    'http://user@127.0.0.1/',
  ])
    assert.throws(() => connection(url, 'key'));
  await assert.rejects(connection(base, 'key')('command'));
});
test('verified files resolve a stale queue warning even when preview is no longer available', async () => {
  const { db, data, service } = setup();
  await service.scan();
  const hold = service.list()[0];
  delete data.manualimport;
  data.track = [5, 6].map((id) => ({
    id,
    albumId: 1,
    trackFileId: id,
    hasFile: true,
  }));
  data.trackfile = [5, 6].map((id) => ({ id, albumId: 1, size: 99 }));
  await service.recheck(hold.key);
  assert.equal(service.list()[0].finding, 'imported');
  db.close();
});
