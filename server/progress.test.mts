import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { digest, migrate, token } from './database.mts';
import { progressFor, progressMonitor } from './progress.mts';
import { assistance, type Read } from './service.mts';
import { previewRead } from '../tools/preview-catalog.mts';
import { application } from './server.mts';
import { enqueue } from './jobs.mts';
import { submitNext } from './submission-worker.mts';

const base = 'http://127.0.0.1:8686/';
const scope = digest(base);
const current = { scope, revision: 7, root: 1, metadata: 1, quality: 1 };
const group = '0000000a-a58e-42a7-b26e-148c2152e372';
const queued = {
  id: 5,
  albumId: 10,
  downloadId: 'preview-winter',
  status: 'completed',
  trackedDownloadState: 'importFailed',
  statusMessages: [{ title: 'private.wav', messages: ['Has missing tracks'] }],
};
const host = '127.0.0.1:5056',
  origin = 'http://' + host;
function fixture(t: test.TestContext) {
  const db = new DatabaseSync(':memory:');
  migrate(db, true);
  db.exec(`
    INSERT INTO users VALUES(1,'operator','hash','admin',1),(2,'listener','hash','listener',1),(3,'follower','hash','listener',1),(4,'moderator','hash','moderator',1);
    DELETE FROM invitations;
    UPDATE settings SET rootFolderId=1,qualityProfileId=1,metadataProfileId=1;
    UPDATE notification_settings SET grace=0;
    INSERT INTO connections VALUES('Lidarr','${scope}','3.1.6.5079','','Preview',7);
    INSERT INTO album_snapshots VALUES(1,'${group}','00000001-a58e-42a7-b26e-148c2152e372',10,'Soft Focus','Winter Sky',7);
    INSERT INTO requests VALUES(1,'${group}',1,2,8,'approved','submitted');
    INSERT INTO request_context(requestId,scope,revision,approvedBy,type) VALUES(1,'${scope}',7,1,'Album');
    INSERT INTO followers VALUES(1,3,9);
  `);
  const state = {
    revision: 7,
    coverage: 0,
    fail: '',
    queue: [{ ...queued }],
    releaseChanged: false,
    wrongTracks: false,
    duplicateFile: false,
    clean: false,
    reads: [] as string[],
  };
  const read: Read = async (route, params) => {
    state.reads.push(route);
    if (state.fail === route) throw Error('PRIVATE /secret/music/token');
    if (route === 'queue')
      return { records: state.queue, totalRecords: state.queue.length };
    if (route === 'trackfile')
      return Array.from({ length: state.coverage }, (_, i) => ({
        id: i + 101,
        albumId: 10,
        size: 1000,
      }));
    if (route === 'track')
      return Array.from({ length: 6 }, (_, i) => ({
        id: i + (state.wrongTracks ? 2 : 1),
        albumId: 10,
        albumReleaseId: 21,
        hasFile: i < state.coverage,
        trackFileId:
          i < state.coverage ? (state.duplicateFile ? 101 : i + 101) : 0,
      }));
    if (route === 'manualimport' && state.clean)
      return [1, 2, 3, 4, 5, 6].map((id) => ({
        albumReleaseId: 21,
        album: { id: 10 },
        downloadId: 'preview-winter',
        tracks: [{ id }],
        rejections: [],
      }));
    if (route === 'album' && state.releaseChanged) {
      const [album] = structuredClone(await previewRead(route, params)) as {
        releases: { foreignReleaseId: string }[];
      }[];
      album.releases[1].foreignReleaseId =
        '11111111-1111-4111-8111-111111111111';
      return [album];
    }
    return previewRead(route, params);
  };
  const config = () => ({ ...current, revision: state.revision });
  const monitor = progressMonitor(db, { base, read }, config);
  const one = (sql: string) => db.prepare(sql).get()!;
  const progress = () =>
    progressFor(
      db,
      1,
      one('SELECT processing FROM requests WHERE id=1').processing as 'waiting',
    );
  const cards = () => assistance(db, read, base, 'read').list();
  t.after(() => db.close());
  return { db, config, monitor, read, state, one, progress, cards };
}

test('downloads, transient processing and empty results are distinct; manual imports finish without a search and file loss permits a fresh request', async (t) => {
  const { state, monitor, one, progress, db } = fixture(t);
  state.queue[0].status = 'downloading';
  await monitor.poll();
  assert.equal(progress().state, 'downloading');
  const initial = one('SELECT * FROM request_progress');
  assert.equal(Number(initial.due) - Number(initial.attempted), 60_000);
  const count = state.reads.length;
  await monitor.poll();
  assert.equal(state.reads.length, count);
  state.queue[0] = { ...queued, trackedDownloadState: 'importPending' };
  await monitor.check(1);
  assert.equal(progress().state, 'processing');
  state.queue = [];
  await monitor.check(1);
  assert.equal(progress().state, 'waiting');
  state.coverage = 4;
  await monitor.check(1);
  assert.equal(progress().library, 'partial');
  assert.equal(progress().covered, 4);
  state.coverage = 6;
  await monitor.check(1);
  assert.equal(progress().state, 'finished');
  const done = one('SELECT * FROM request_progress');
  assert.equal(Number(done.due) - Number(done.attempted), 6 * 3600_000);
  state.coverage = 0;
  state.reads = [];
  await monitor.poll(Number(done.due));
  await monitor.check(1);
  assert.equal(progress().state, 'finished');
  assert.equal(progress().library, 'missing');
  assert.doesNotMatch(state.reads.join(','), /queue|command|manualimport/);
  assert.equal(one('SELECT count(*) AS n FROM notification_inbox').n, 2);
  assert.equal(one('SELECT count(*) AS n FROM jobs').n, 0);
  assert.equal(
    one("SELECT count(*) AS n FROM request_history WHERE action='removed'").n,
    1,
  );
  assert.equal(
    one("SELECT count(*) AS n FROM request_history WHERE action='finished'").n,
    1,
  );
  db.prepare(
    'INSERT INTO requests(snapshotId,releaseGroup,owner,created) VALUES(1,?,2,99)',
  ).run(group);
});

test('polling and stale status use separate import and finished library intervals', async (t) => {
  const { db, state, monitor, one, progress } = fixture(t);
  const delay = () =>
    one('SELECT due-attempted AS delay FROM request_progress').delay;
  const staleAfter = (age: number) => {
    db.prepare('UPDATE request_progress SET checked=?').run(Date.now() - age);
    return progress().stale;
  };
  db.exec('UPDATE preferences SET pollMinutes=5,libraryHours=2');
  state.queue = [];
  await monitor.poll();
  assert.equal(progress().state, 'waiting');
  assert.equal(delay(), 5 * 60_000);
  assert.equal(staleAfter(9 * 60_000), false);
  assert.equal(staleAfter(11 * 60_000), true);
  state.coverage = 6;
  db.exec('UPDATE request_progress SET due=0');
  await monitor.poll();
  assert.equal(progress().state, 'finished');
  assert.equal(delay(), 2 * 3600_000);
  assert.equal(staleAfter(3 * 3600_000), false);
  assert.equal(staleAfter(5 * 3600_000), true);
});

test('confirmed hold pins target and download, cancels queued acquisition, resists stale inputs and only recovers against exact complete files', async (t) => {
  const { state, monitor, one, progress, cards, db, read, config } = fixture(t);
  db.exec("UPDATE requests SET processing='queued'");
  enqueue(db, 'submit', 1, 1, 0);
  await monitor.check(1);
  const [card] = cards();
  assert.equal(card.requestId, 1);
  assert.equal(card.finding, 'missing');
  assert.equal(card.mapped, 5);
  assert.equal(progress().message, 'Import under review');
  assert.equal(one('SELECT state FROM jobs').state, 'review');
  let writes = 0;
  assert.equal(
    await submitNext(db, config, read, async () => ++writes),
    'idle',
  );
  assert.equal(writes, 0);
  state.clean = true;
  await monitor.check(1);
  assert.equal(cards()[0].finding, 'review');
  assert.equal(progress().state, 'hold');
  const checked = progress().checked;
  state.queue[0].downloadId = 'replacement';
  assert.equal(await monitor.check(1), 'unavailable');
  assert.equal(progress().checked, checked);
  assert.ok(progress().stale);
  state.queue = [];
  await monitor.check(1);
  assert.equal(progress().state, 'hold');
  state.coverage = 6;
  for (const key of [
    'releaseChanged',
    'wrongTracks',
    'duplicateFile',
  ] as const) {
    state[key] = true;
    await monitor.check(1);
    assert.equal(progress().state, 'hold', key);
    state[key] = false;
  }
  state.coverage = 5;
  await monitor.check(1);
  assert.equal(cards()[0].covered, 5);
  assert.equal(progress().state, 'hold');
  state.coverage = 6;
  const reopened = progressMonitor(db, { base, read }, config);
  await reopened.check(1);
  await reopened.check(1);
  assert.equal(progress().state, 'finished');
  assert.equal(cards()[0].finding, 'imported');
  assert.equal(cards()[0].key, card.key);
  assert.equal(one('SELECT count(*) AS n FROM notification_events').n, 2);
  assert.equal(one('SELECT count(*) AS n FROM notification_inbox').n, 4);
  assert.equal(one('SELECT count(*) AS n FROM submission_steps').n, 0);
  assert.doesNotMatch(
    JSON.stringify([
      cards(),
      one('SELECT * FROM holds'),
      one('SELECT * FROM request_progress'),
    ]),
    /preview-winter|private.wav|replacement/,
  );
});

test('a failed first preview retains the matching block even if the queue later disappears', async (t) => {
  const { state, monitor, progress, cards } = fixture(t);
  state.fail = 'manualimport';
  assert.equal(await monitor.check(1), 'unavailable');
  assert.equal(progress().state, 'hold');
  assert.ok(cards()[0].stale);
  state.fail = '';
  state.queue = [];
  state.coverage = 6;
  await monitor.check(1);
  assert.equal(progress().state, 'hold');
  assert.notEqual(progress().library, 'imported');
});

test('a changed destination, revision or ambiguous queue never authorizes a false completion', async (t) => {
  const { state, db, config, read, monitor, progress } = fixture(t);
  state.coverage = 6;
  state.revision++;
  await monitor.check(1);
  await progressMonitor(
    db,
    { base: base + 'other/', read },
    () => current,
  ).check(1);
  assert.equal(state.reads.length, 0);
  state.revision--;
  state.queue.push({ ...queued, id: 6 });
  await monitor.check(1);
  assert.ok(progress().stale);
  state.queue = [];
  await progressMonitor(
    db,
    {
      base,
      read: async (r, p) => {
        if (r === 'queue') state.revision++;
        return read(r, p);
      },
    },
    config,
  ).check(1);
  assert.ok(progress().stale);
  assert.notEqual(progress().state, 'finished');
  state.revision--;
  const [first, second] = await Promise.all([
    monitor.check(1),
    monitor.check(1),
  ]);
  assert.deepEqual([first, second], ['ok', 'conflict']);
});

test('admin rechecks recover from an outage with private staff guidance, audit records and neutral follower status', async (t) => {
  const { db, read, state, one } = fixture(t);
  const app = await application(db, origin, { base, read });
  try {
    const cookies = [1, 2, 3, 4].map((id) => {
      const raw = token();
      db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(
        digest(raw),
        id,
        Date.now(),
        Date.now(),
      );
      return raw;
    });
    const call = (id: number, path: string, payload?: object, proof = true) => {
      const raw = cookies[id - 1];
      return app.inject({
        url: '/api/v1/' + path,
        method: payload ? 'POST' : 'GET',
        headers: {
          origin,
          host,
          cookie: 'lidseerr-dev=' + raw,
          'x-csrf-token': proof ? digest('csrf:' + raw) : '',
        },
        payload,
      });
    };
    const retry = 'requests/recheck',
      req = { id: '1' };
    for (const id of [2, 3, 4])
      assert.equal((await call(id, retry, req)).statusCode, 403);
    assert.equal((await call(1, retry, req, false)).statusCode, 403);
    assert.equal(
      (await call(1, retry, { ...req, force: 'yes' })).statusCode,
      400,
    );
    assert.equal(state.reads.length, 0);
    assert.equal((await call(1, 'holds/scan', {})).statusCode, 200);
    const staff = (await call(4, 'holds')).json();
    assert.equal(staff.lidarr, undefined);
    assert.equal(staff.cards[0].requestId, 1);
    assert.equal(staff.cards[0].finding, 'missing');
    const hold = staff.cards[0].key;
    state.fail = 'queue';
    const response = await call(1, 'holds/' + hold, {});
    assert.equal(response.statusCode, 503);
    assert.doesNotMatch(response.body, /PRIVATE|secret|music\/token/);
    for (const id of [2, 3]) {
      const mine = await call(id, 'requests');
      assert.equal(
        mine.json().items[0].progress.message,
        'Import under review',
      );
      assert.ok(mine.json().items[0].progress.stale);
      assert.doesNotMatch(
        mine.body,
        /preview-winter|private.wav|guidance|edition|operator|downloadId|holdKey|mapped|fingerprint|target|127\.0\.0\.1/,
      );
      assert.ok(!mine.body.includes(hold));
    }
    state.fail = '';
    state.queue = [];
    state.coverage = 6;
    assert.equal((await call(1, retry, req)).statusCode, 200);
    assert.equal(
      (await call(2, 'requests')).json().items[0].progress.state,
      'finished',
    );
    assert.equal(
      one(
        "SELECT count(*) AS n FROM events WHERE actor='operator' AND action='progress-check' AND outcome='requested'",
      ).n,
      3,
    );
    assert.equal(
      one("SELECT count(*) AS n FROM jobs WHERE kind='submit'").n,
      0,
    );
  } finally {
    await app.close();
  }
});

test('a queue scan between polls prevents resubmission and retains the pinned hold after the queue clears', async (t) => {
  const { db, read, monitor, config, cards, state, progress } = fixture(t);
  state.queue[0].status = 'downloading';
  await monitor.check(1);
  state.queue[0].status = 'completed';
  await assistance(db, read, base, 'operator').scan();
  const key = cards()[0].key;
  state.queue = [];
  await monitor.check(1);
  assert.equal(cards()[0].requestId, 1);
  assert.equal(cards()[0].key, key);
  assert.equal(progress().state, 'hold');
  db.exec("UPDATE requests SET processing='queued'");
  enqueue(db, 'submit', 1, 1, 0);
  let network = 0;
  assert.equal(
    await submitNext(
      db,
      config,
      async () => ++network,
      async () => ++network,
    ),
    'review',
  );
  assert.equal(network, 0);
});
