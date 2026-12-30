import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import type { Music } from '../shared/contracts.mts';
import { application } from './server.mts';
import { digest, migrate } from './database.mts';
import {
  filterShelves,
  requestBlocked,
  assertRequestAllowed,
} from './lists.mts';
import { previewRead } from '../tools/preview-catalog.mts';

const base = 'http://127.0.0.1:8686/';
const host = '127.0.0.1:5056';
const origin = 'http://' + host;
const filters = { state: 'all', page: '0', category: '', query: '' };
async function fixture(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  migrate(db, true);
  db.exec(`UPDATE settings SET adminPending=0;
   INSERT INTO users VALUES(1,'owner-secret','hash','listener',1),(2,'peer-secret','hash','listener',1),(3,'staff-secret','hash','moderator',1),(4,'admin-secret','hash','admin',1);`);
  for (const id of [1, 2, 3, 4])
    db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(
      digest('session-' + id),
      id,
      Date.now(),
      Date.now(),
    );
  const app = await application(db, origin, { base, read: previewRead });
  t.after(async () => {
    await app.close();
    db.close();
  });
  async function call(
    id: number,
    path: string,
    payload?: object,
    status = 200,
    csrf = true,
  ) {
    const session = 'session-' + id;
    const res = await app.inject({
      method: payload ? 'POST' : 'GET',
      url: '/api/v1/' + path,
      payload,
      headers: {
        host,
        origin,
        cookie: 'lidseerr-dev=' + session,
        'x-csrf-token': csrf ? digest('csrf:' + session) : 'invalid',
      },
    });
    assert.equal(res.statusCode, status, path + ' ' + res.body);
    if (path.startsWith('lists'))
      assert.doesNotMatch(res.body, /-secret|private-path|downloader/);
    return res.json();
  }
  const search = (query: string) =>
    call(1, 'discover', { query, artist: '', source: 'Lidarr' });
  const artist: Music = (await search('Soft Focus')).shelves[0].items[0];
  const album: Music = (await search('Winter Sky')).shelves[0].items[0];
  const a = {
    source: 'Lidarr',
    id: artist.id,
    group: '',
    artist: artist.mbid!,
  };
  const b = {
    source: 'Lidarr',
    id: album.id,
    group: album.mbid!,
    artist: album.artistMbid!,
  };
  return { call, db, a, b, album, search };
}
test('saved artists and albums are private, exact and removable without touching requests', async (t) => {
  const { db, call, a, b } = await fixture(t);
  await call(0, 'lists', undefined, 401);
  await call(1, 'lists/save', a, 403, false);
  await call(1, 'lists/save', { ...b, artist: b.group }, 404);
  await call(1, 'lists/save', { ...a, source: 'Plex' }, 400);
  await call(1, 'lists/save', { ...a, title: 'forged' }, 400);
  const saved = await call(1, 'lists/save', a);
  assert.deepEqual(await call(1, 'lists/save', a), saved);
  assert.deepEqual(await call(1, 'lists/inspect', a), saved);
  const album = await call(1, 'lists/save', b);
  assert.equal((await call(1, 'lists')).saved.length, 2);
  assert.deepEqual(await call(3, 'lists'), { saved: [], notices: [] });
  await call(2, 'lists/remove', { id: String(saved.saved) }, 404);
  assert.equal(db.prepare('SELECT count(*) AS n FROM requests').get()?.n, 0);
  const setup = await call(4, 'setup/check', { source: 'Lidarr' });
  await call(4, 'setup/save', {
    source: 'Lidarr',
    check: setup.check,
    revision: String(setup.revision),
    root: '1',
    quality: '1',
    metadata: '1',
    library: '',
  });
  await call(1, 'requests/create', { ...b, follow: '' });
  await call(1, 'lists/remove', { id: String(album.saved) });
  assert.equal(db.prepare('SELECT count(*) AS n FROM requests').get()?.n, 1);
  db.exec("INSERT INTO permission_rules VALUES('1','lists',0)");
  await call(1, 'lists', undefined, 403);
  await call(1, 'lists/save', a, 403);
  await call(1, 'lists/remove', { id: String(saved.saved) }, 403);
});
test('release notices use only verified dates after following and cannot repeat or cross accounts', async (t) => {
  const { db, call, a, album } = await fixture(t);
  const { saved } = await call(1, 'lists/save', a);
  db.exec('UPDATE watchlist SET created=1');
  const record = { ...album, releaseDate: '2001-01-01', type: 'Album' };
  const observe = (item: Music, trust = true) =>
    filterShelves(db, [{ title: 'Albums', items: [item] }], trust);
  observe(record, false);
  for (const releaseDate of ['2002-02-31', '2050-01-01', '1981', '1962-12-12'])
    observe({ ...record, releaseDate });
  assert.deepEqual((await call(1, 'lists')).notices, []);
  observe(record);
  observe(record);
  const { notices } = await call(1, 'lists');
  assert.equal(notices.length, 1);
  assert.equal(notices[0].title, 'Winter Sky');
  await call(2, 'lists/read', { id: String(notices[0].id) }, 404);
  await call(1, 'lists/read', { id: String(notices[0].id) });
  observe(record);
  assert.deepEqual((await call(1, 'lists')).notices, []);
  await call(1, 'lists/remove', { id: String(saved) });
  assert.equal(
    db.prepare('SELECT count(*) AS n FROM watch_releases').get()?.n,
    0,
  );
});

test('music blocks immediately hide stale search and detail selections and protect approval and delivery', async (t) => {
  const { call, a, b, album, search, db } = await fixture(t);
  const setup = await call(4, 'setup/check', { source: 'Lidarr' });
  await call(4, 'setup/save', {
    source: 'Lidarr',
    check: setup.check,
    revision: String(setup.revision),
    root: '1',
    quality: '1',
    metadata: '1',
    library: '',
  });
  await call(1, 'lists/save', b);
  const created = await call(1, 'requests/create', { ...b, follow: '' });
  const id = created.active.id;
  const rule = {
    ...a,
    kind: 'artist',
    tag: '',
    reason: 'Test restriction',
    days: '7',
  };
  await call(1, 'lists/block', rule, 403);
  await call(1, 'lists/blocks', undefined, 403);
  await call(3, 'lists/block', { ...rule, days: '-1' }, 400);
  await call(3, 'lists/block', { ...rule, kind: 'tag', tag: 'invented' }, 400);
  await call(3, 'lists/block', { ...rule, reason: '/private-path' }, 400);
  const blocked = await call(3, 'lists/block', rule);
  assert.equal((await search('Winter Sky')).shelves[0].items.length, 1);
  await call(1, 'album', b, 403);
  await call(1, 'lists/save', b, 403);
  await call(2, 'requests/create', { ...b, follow: '' }, 403);
  assert.equal((await call(1, 'lists')).saved[0].title, '');
  assert.equal(requestBlocked(db, id), true);
  assert.throws(() => assertRequestAllowed(db, id), /restricted/);
  await call(1, 'lists/unblock', { id: String(blocked.id) }, 403);
  await call(3, 'lists/unblock', { id: String(blocked.id) });
  assert.equal((await search('Winter Sky')).shelves[0].items.length, 2);
  const group = await call(3, 'lists/block', { ...rule, ...b, kind: 'group' });
  assert.equal(requestBlocked(db, id), true);
  db.prepare('UPDATE music_blocks SET expires=1 WHERE id=?').run(group.id);
  assert.equal(requestBlocked(db, id), false);
  filterShelves(
    db,
    [{ title: 'Albums', items: [{ ...album, genres: ['Jazz'] }] }],
    true,
  );
  const tag = await call(3, 'lists/tag', {
    tag: '  JAZZ',
    days: '0',
    reason: 'Music policy',
  });
  await call(1, 'album', b, 403);
  assert.ok(requestBlocked(db, id));
  db.exec("INSERT INTO permission_rules VALUES('3','blocklist',0)");
  await call(3, 'lists/unblock', { id: String(tag.id) }, 403);
  await call(4, 'lists/unblock', { id: String(tag.id) });
  assert.equal(requestBlocked(db, id), false);
});

test('issue filters, editing, private notes, scoped holds and staff resolution do not disclose private details', async (t) => {
  const { db, b, call } = await fixture(t);
  const input = {
    ...b,
    category: 'tracks',
    message: 'The last two tracks are missing.',
  };
  await call(1, 'lists/report', { ...input, category: 'other' }, 400);
  await call(
    1,
    'lists/report',
    { ...input, message: 'File /private-path' },
    400,
  );
  await call(1, 'lists/report', { ...input, group: b.artist }, 404);
  const ref = { id: String((await call(1, 'lists/report', input)).id) };
  await call(1, 'lists/report', input, 409);
  await call(2, 'lists/thread', ref, 404);
  assert.equal((await call(2, 'lists/issues', filters)).open, 0);
  assert.equal(
    (
      await call(1, 'lists/issues', {
        ...filters,
        category: 'tracks',
        query: 'sky',
      })
    ).open,
    1,
  );
  assert.equal(
    (await call(3, 'lists/issues', { ...filters, category: 'quality' })).open,
    0,
  );
  const edit = {
    ...ref,
    revision: '1',
    message: 'Missing track 5',
    category: 'edition',
  };
  await call(3, 'lists/edit', edit, 403);
  await call(1, 'lists/edit', edit);
  await call(1, 'lists/edit', edit, 409);
  const before = await call(1, 'lists/thread', ref);
  const note = {
    ...ref,
    revision: '2',
    message: 'Check alternate edition',
    private: '1',
  };
  await call(1, 'lists/comment', note, 403);
  db.exec(`INSERT INTO member_preferences(userId,revision,events,email) VALUES (1,1,'["issue"]',0);
    INSERT INTO member_devices(userId,name,endpointHash,credential,active) VALUES(1,'Phone','unused','invalid',1);`);
  const count = () =>
    db
      .prepare(
        "SELECT count(*) AS n FROM member_delivery WHERE event='issue' AND userId=1",
      )
      .get()?.n;
  const review = await call(3, 'lists/comment', note);
  assert.equal(count(), 0);
  assert.equal(review.comments[0].private, true);
  const add = db.prepare('INSERT INTO holds VALUES(?,?,?,?)');
  const card = JSON.stringify({
    target: { group: b.group },
    checked: 123,
    downloadId: 'downloader',
    name: '/private-path',
  });
  add.run(digest(base), 'match', 'same-hold', card);
  add.run('wrong-server', 'wrong', 'wrong-scope', card);
  add.run(
    digest(base),
    'another',
    'wrong-group',
    card.replace(b.group, b.artist),
  );
  const staff = await call(3, 'lists/thread', ref);
  assert.deepEqual(staff.staff.holds, [{ key: 'same-hold', checked: 123 }]);
  const link = {
    ...ref,
    revision: String(staff.staff.revision),
    key: 'same-hold',
  };
  await call(1, 'lists/link', link, 403);
  await call(3, 'lists/link', { ...link, key: 'wrong-scope' }, 409);
  await call(3, 'lists/link', link);
  assert.deepEqual(await call(1, 'lists/thread', ref), before);
  const reply = await call(3, 'lists/comment', {
    ...note,
    private: '0',
    message: 'Corrected.',
  });
  assert.equal(count(), 1);
  const change = {
    ...ref,
    revision: '1',
    comment: String(reply.comments[1].id),
    message: 'Please try again.',
  };
  await call(1, 'lists/edit-comment', change, 404);
  await call(3, 'lists/edit-comment', change);
  const visible = await call(1, 'lists/thread', ref);
  assert.equal(visible.comments.length, 1);
  assert.equal(visible.comments[0].message, change.message);
  const close = { ...ref, resolved: '1', revision: String(visible.revision) };
  await call(1, 'lists/resolve', close, 403);
  const resolved = await call(3, 'lists/resolve', close);
  assert.equal((await call(1, 'lists/issues', filters)).resolved, 1);
  await call(
    1,
    'lists/comment',
    { ...note, private: '0', revision: String(resolved.revision) },
    409,
  );
  await call(3, 'lists/resolve', {
    ...ref,
    revision: String(resolved.revision),
    resolved: '0',
  });
  assert.equal(count(), 3);
  db.exec("INSERT INTO permission_rules VALUES('3','manageIssues',0)");
  await call(3, 'lists/thread', ref, 404);
  assert.equal((await call(1, 'lists/issues', filters)).open, 1);
  assert.doesNotMatch(
    JSON.stringify(db.prepare('SELECT key,action,outcome FROM events').all()),
    /Please try|edition|hold|missing/i,
  );
});
