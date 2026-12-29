// Run only from editions.py --delivery. Each phase starts a new application
// process with the previous phase's private database and a read-only client.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { digest, migrate, transaction } from '../../server/database.mts';
import { application, connection } from '../../server/server.mts';

const input = JSON.parse(readFileSync(0, 'utf8'));
const { stage, port, key, group, artist, fingerprint, tracks, release } = input;
const start = stage === 'start';
const filename = 'lidseerr.sqlite';
assert.ok(
  basename(dirname(process.cwd())).startsWith('lidseerr-editions-') &&
    basename(process.cwd()) === 'lidseerr' &&
    process.env.LIDSEERR_DATA === process.cwd() &&
    existsSync(filename) !== start,
);
assert.ok(Number.isInteger(port) && port > 0 && port < 65536);
assert.equal(tracks.length, 6);
const base = 'http://127.0.0.1:' + port + '/';
const host = '127.0.0.1:5056';
const origin = 'http://' + host;
const read = connection(base, key);
const db = new DatabaseSync(filename);
migrate(db, start);
// Verify durability before application startup can refresh the queue.
if (!start && stage !== 'hold') {
  const persisted = db
    .prepare('SELECT state FROM request_progress WHERE requestId=42')
    .get();
  assert.equal(persisted?.state, stage === 'restart' ? 'finished' : 'hold');
}
const app = await application(db, origin, { base, read });
const request = { id: '42' };

async function member(username: string, code?: string) {
  let cookie = '',
    csrf = '';
  const call = async (route: string, payload?: object, expected = 200) => {
    const response = await app.inject({
      method: payload ? 'POST' : 'GET',
      url: '/api/v1/' + route,
      headers: { host, origin, cookie, 'x-csrf-token': csrf },
      payload,
    });
    assert.equal(
      response.statusCode,
      expected,
      stage + ' ' + route.split('/')[0],
    );
    if (route === 'signup' || route === 'login')
      cookie = String(response.headers['set-cookie']).split(';')[0];
    if (expected === 200) return response.json();
  };
  const password = input.passwords[username];
  if (start)
    await call('signup', { username, password, ...(code ? { code } : {}) });
  else await call('login', { username, password });
  const session = await call('session');
  csrf = session.csrf;
  return { call, id: session.user.id };
}

function seedRequest(owner: number, approver: number) {
  // The watch folder stands in for acquisition. Seed only the already approved
  // submission. The application must discover and bind the actual queue item.
  const now = Date.now();
  transaction(db, () => {
    db.prepare(
      `INSERT INTO album_snapshots
      (id,releaseGroup,artistMbid,lidarrAlbumId,artist,title,observed)
      VALUES(1,?,?,1,'Test Ensemble','Silent Test',?)`,
    ).run(group, artist, now);
    db.prepare(
      `INSERT INTO requests
      (id,releaseGroup,snapshotId,owner,created,decision,processing)
      VALUES(42,?,1,?,?,'approved','submitted')`,
    ).run(group, owner, now);
    assert.equal(
      db
        .prepare(
          `INSERT INTO request_context
      (requestId,scope,revision,approvedBy,type)
      SELECT 42,scope,checked,?,'Album' FROM connections
      WHERE source='Lidarr' AND scope=?`,
        )
        .run(approver, digest(base)).changes,
      1,
    );
    for (const action of ['created', 'approved', 'submitted'])
      db.prepare(
        'INSERT INTO request_history(requestId,time,action) VALUES(42,?,?)',
      ).run(now, action);
  });
}

async function verify() {
  const operator = await member('operator');
  const admin = operator.call;
  const owner = await member(
    'listener',
    start ? (await admin('invite', {})).code : undefined,
  );
  const listener = owner.call;
  if (start) {
    const reviewer = await member('reviewer', (await admin('invite', {})).code);
    await admin('member', {
      id: String(reviewer.id),
      role: 'moderator',
      enabled: '1',
    });
    const source = 'Lidarr';
    const test = await admin('setup/check', { source });
    const saved = await admin('setup/save', {
      source,
      check: test.check,
      revision: String(test.revision),
      library: '',
      root: '1',
      quality: '1',
      metadata: '1',
    });
    await admin('setup/finish', { revision: String(saved.revision) });
    seedRequest(owner.id, operator.id);
    await admin('requests/recheck', request);
    const pending = db
      .prepare(
        'SELECT albumId,download FROM request_progress WHERE requestId=42',
      )
      .get();
    assert.ok(
      pending?.albumId === 1 && pending.download === fingerprint,
      'Initial download binding missing',
    );
    return;
  }

  await listener('requests/delivery', undefined, 403);
  await listener('requests/recheck', request, 403);
  await listener('holds', undefined, 403);
  const previous = (await admin('holds')).cards[0];
  if (stage !== 'hold') assert.equal(previous.requestId, 42);
  if (stage === 'hold' || stage === 'partial')
    await admin('requests/recheck', request);
  if (stage === 'corrected' || stage === 'finished')
    await admin('holds/' + previous.key, {});
  const { cards } = await admin('holds');
  assert.equal(cards.length, 1);
  const card = cards[0];
  assert.equal(card.requestId, 42);
  assert.equal(card.stale, false);
  if (previous) assert.equal(card.key, previous.key);
  assert.equal(card.edition, 'deluxe');
  assert.equal(card.expected, 6);
  const stored = db
    .prepare('SELECT key,data FROM holds WHERE scope=? AND fingerprint=?')
    .get(digest(base), fingerprint);
  assert.ok(stored && stored.key === card.key, 'Wrong download correlation');
  const target = JSON.parse(String(stored.data)).target;
  assert.equal(target.group, group);
  assert.equal(target.releaseId, 2);
  assert.equal(target.release, release);
  assert.deepEqual(
    target.ids.sort((a: number, b: number) => a - b),
    tracks,
  );
  if (stage === 'hold') {
    assert.equal(card.monitored, 'standard');
    assert.equal(card.finding, 'missing');
    assert.equal(card.mapped, 5);
    await listener('holds/' + card.key, {}, 403);
    const moderator = (await member('reviewer')).call;
    assert.equal((await moderator('requests/delivery')).items[0].id, 42);
    const view = await moderator('holds');
    assert.ok(!view.lidarr && view.cards[0].requestId === 42);
    await moderator('holds/' + card.key, {}, 403);
  }
  if (stage === 'corrected') assert.equal(card.mapped, 6);
  if (stage === 'partial') assert.equal(card.covered, 5);
  const done = stage === 'finished' || stage === 'restart';
  if (done) {
    assert.equal(card.monitored, 'deluxe');
    assert.equal(card.finding, 'imported');
    assert.equal(card.covered, 6);
  }
  const delivery = (await admin('requests/delivery')).items[0];
  assert.equal(delivery.id, 42);
  assert.equal(delivery.group, group);
  assert.equal(delivery.progress.stale, false);
  assert.equal(delivery.progress.state, done ? 'finished' : 'hold');
  if (done) assert.equal(delivery.processing, 'finished');
  else assert.ok(['waiting', 'review'].includes(delivery.processing));
  const mine = (await listener('requests')).items[0];
  assert.equal(mine.id, 42);
  assert.equal(mine.processing, delivery.processing);
  assert.equal(mine.progress.state, delivery.progress.state);
  if (!done) {
    assert.equal(mine.progress.message, 'Import under review');
    assert.ok(!('covered' in mine.progress || 'expected' in mine.progress));
  }
  const publicView = JSON.stringify(mine);
  for (const privateValue of [
    base,
    key,
    fingerprint,
    '"download"',
    '"downloadId"',
    card.key,
    '"guidance"',
    dirname(process.cwd()),
  ])
    assert.ok(
      !publicView.includes(privateValue),
      'Private details in listener status',
    );
}

try {
  await verify();
  if (process.env.LIDSEERR_BETA_BROWSER === '1' && !start) {
    // The delivery application has no writer. The browser only observes
    // the result of the existing offline watch-folder and recovery checks.
    const { dashboard } = await import('./dashboard.mts');
    await app.listen({ host: '127.0.0.1', port: 5056 });
    await dashboard(stage, origin, input.passwords);
  }
  console.log('Lidseerr verified', stage);
} finally {
  await app.close();
  db.close();
}
