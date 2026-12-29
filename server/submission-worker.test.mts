import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate, token } from './database.mts';
import { claim, enqueue } from './jobs.mts';
import { submissionWriter, submitNext } from './submission-worker.mts';

const group = '31018e7c-93de-440b-8235-47287816c4bf';
const artist = '1ee54860-a957-4a2a-9a5f-f30d407ecb9c';
const config = () => ({
  root: 1,
  metadata: 1,
  quality: 1,
  scope: 'scope',
  revision: 7,
});
function fixture(file = ':memory:') {
  const db = new DatabaseSync(file);
  migrate(db, token());
  db.exec(`
    INSERT INTO users VALUES(1,'operator','hash','admin',1),(2,'listener','hash','listener',1);
    DELETE FROM invitations;
    INSERT INTO album_snapshots VALUES(1,'${group}','${artist}',42,'Private artist','Private title',7);
    INSERT INTO requests(snapshotId,releaseGroup,owner,created,decision,processing)
      SELECT id,releaseGroup,2,8,'approved','queued' FROM album_snapshots;
    INSERT INTO request_context(requestId,scope,revision,approvedBy,type) VALUES(1,'scope',7,1,'Album');
  `);
  enqueue(db, 'submit', 1, 1, 0);
  return db;
}
const command = {
  id: 123,
  name: 'AlbumSearch',
  status: 'completed',
  result: 'successful',
  body: { albumIds: [42] },
};
const local = {
  id: 42,
  foreignAlbumId: group,
  artist: { foreignArtistId: artist },
};
test('restart after a durable search receipt acknowledges only the same successful single-album command, once', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lidseerr-restart-'));
  const file = join(dir, 'requests.sqlite');
  const first = fixture(file);
  assert.ok(claim(first, 'submit', 0));
  first.exec("INSERT INTO submission_steps VALUES(1,'command',3,4,42,123)");
  first.close();
  const db = new DatabaseSync(file);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  migrate(db);
  const reads: string[] = [];
  const writes: string[] = [];
  const run = () =>
    submitNext(
      db,
      config,
      async (route) => {
        reads.push(route);
        return route === 'command/123' ? command : [local];
      },
      async (route) => writes.push(route),
    );
  const outcomes = await Promise.all([run(), run()]);
  assert.deepEqual(outcomes.sort(), ['lost', 'submitted']);
  assert.equal(await run(), 'idle');
  assert.deepEqual(reads.sort(), [
    'album',
    'album',
    'command/123',
    'command/123',
  ]);
  assert.deepEqual(writes, []);
  assert.equal(
    db.prepare('SELECT processing FROM requests').get()?.processing,
    'submitted',
  );
  assert.equal(
    db.prepare('SELECT count(*) AS n FROM request_history').get()?.n,
    1,
  );
  assert.equal(db.prepare('SELECT count(*) AS n FROM events').get()?.n, 1);
});

test('missing, failed, ambiguous or mismatched receipts stop for review with no replay', async () => {
  for (const [task, album] of [
    [null, local],
    [{ ...command, status: 'started' }, local],
    [{ ...command, result: 'failed' }, local],
    [{ ...command, id: 124 }, local],
    [{ ...command, body: { albumIds: [42, 43] } }, local],
    [command, { ...local, id: 43 }],
    [command, { ...local, artist: { foreignArtistId: group } }],
  ] as const) {
    const db = fixture();
    claim(db, 'submit', 0);
    db.prepare("INSERT INTO submission_steps VALUES(1,'command',3,?,42,?)").run(
      task ? 4 : null,
      task ? 123 : null,
    );
    let writes = 0;
    const run = () =>
      submitNext(
        db,
        config,
        async (route) => (route === 'command/123' ? task : [album]),
        async () => ++writes,
      );
    assert.equal(await run(), 'review');
    assert.equal(await run(), 'idle');
    assert.equal(writes, 0);
    assert.equal(
      db.prepare('SELECT processing FROM requests').get()?.processing,
      'review',
    );
    db.close();
  }
});

test('stale decisions, revoked privileges, disabled accounts and changed setup stop before any network operation', async () => {
  for (const statement of [
    "UPDATE requests SET decision='pending',processing=NULL",
    "UPDATE requests SET decision='declined',processing=NULL",
    "UPDATE users SET role='listener' WHERE id=1",
    'UPDATE users SET enabled=0 WHERE id=1',
    'UPDATE users SET enabled=0 WHERE id=2',
    'UPDATE request_context SET automatic=1,approvedBy=2',
    'UPDATE request_context SET revision=6',
    "UPDATE request_context SET scope='changed'",
  ]) {
    const db = fixture();
    db.exec(statement);
    let calls = 0;
    const network = async () => ++calls;
    assert.equal(await submitNext(db, config, network, network), 'review');
    assert.equal(calls, 0, statement);
    db.close();
  }
});

test('write transport pins the destination and refuses to broaden an operation or follow a redirect', async (t) => {
  const base = 'http://127.0.0.1:8080/lidarr/';
  assert.throws(() =>
    submissionWriter(base, 'secret', false, 'http://127.0.0.1:8080/'),
  );
  const write = submissionWriter(base, 'secret', false, base.slice(0, -1));
  const requests: Request[] = [];
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    requests.push(new Request(url, init));
    return new Response('secret response', {
      status: 302,
      headers: { location: 'http://127.0.0.1:8081/' },
    });
  });
  await assert.rejects(
    write('command', { name: 'ArtistSearch', albumIds: [42] }),
  );
  await assert.rejects(
    write('command', { name: 'AlbumSearch', albumIds: [42, 43] }),
  );
  await assert.rejects(
    write('album/monitor', { monitored: true, albumIds: [42], artistId: 1 }),
  );
  await assert.rejects(
    write('album/monitor', { monitored: false, albumIds: [42] }),
  );
  await assert.rejects(
    write('artist', {
      monitored: true,
      addOptions: { searchForMissingAlbums: true },
    }),
  );
  assert.equal(requests.length, 0);
  await assert.rejects(
    write('command', { name: 'AlbumSearch', albumIds: [42] }),
    /^Error: Upstream unavailable$/,
  );
  assert.equal(requests.length, 1);
  const [call] = requests;
  assert.equal(call.url, base + 'api/v1/command');
  assert.equal(call.method, 'POST');
  assert.equal(call.redirect, 'error');
  assert.equal(call.headers.get('X-Api-Key'), 'secret');
  assert.deepEqual(await call.json(), { name: 'AlbumSearch', albumIds: [42] });
});
