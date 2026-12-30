import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { application } from './server.mts';
import { digest, migrate, token } from './database.mts';
import { removeParity } from '../tools/schema-fixture.mts';
import { previewRead } from '../tools/preview-catalog.mts';
import { can, permissions, type Permission } from '../shared/access.mts';
import { allowed } from './access.mts';
import { refine, collections } from '../web/catalog-filters.mts';
import { catalogInfo } from './catalog-info.mts';
import type { Music } from '../shared/contracts.mts';
const host = '127.0.0.1:5062',
  origin = 'http://' + host;
async function fixture(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  migrate(db, true);
  db.exec(`UPDATE settings SET adminPending=0;
 INSERT INTO users VALUES(1,'owner','hash','admin',1),(2,'staff','hash','moderator',1),(3,'listener','hash','listener',1),(4,'other','hash','listener',1);`);
  const app = await application(db, origin, {
    base: origin + '/fixture/',
    read: previewRead,
  });
  t.after(async () => {
    await app.close();
    db.close();
  });
  function sign(id: number) {
    db.prepare('INSERT OR REPLACE INTO sessions VALUES(?,?,?,?)').run(
      digest('test-' + id),
      id,
      Date.now(),
      Date.now(),
    );
  }
  for (const id of [1, 2, 3, 4]) sign(id);
  async function call(
    id: number,
    path: string,
    payload?: Record<string, string>,
    code = 200,
    csrf = true,
  ) {
    const response = await app.inject({
      method: payload ? 'POST' : 'GET',
      url: '/api/v1/' + path,
      headers: {
        host,
        origin,
        cookie: 'lidseerr-dev=test-' + id,
        'x-csrf-token': csrf ? digest('csrf:test-' + id) : 'invalid',
      },
      payload,
    });
    assert.equal(response.statusCode, code, path);
    assert.equal(response.headers['cache-control'], 'no-store');
    return response.json();
  }
  return { db, sign, call, app };
}
test('schema 9 upgrade is atomic on a late conflict and leaves access and notifications opt-in', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db, true);
  db.exec(
    removeParity +
      "PRAGMA user_version=9; INSERT INTO users VALUES(1,'owner','hash','admin',1);CREATE TABLE library_albums(conflict TEXT);",
  );
  assert.throws(() => migrate(db), /already exists/);
  assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 9);
  assert.equal(
    db.prepare("SELECT 1 FROM sqlite_schema WHERE name='profiles'").get(),
    undefined,
  );
  db.exec('DROP TABLE library_albums');
  migrate(db);
  migrate(db);
  assert.equal(
    db.prepare('SELECT enabled FROM member_mail_config').get()?.enabled,
    0,
  );
  assert.equal(db.prepare('SELECT role FROM users').get()?.role, 'admin');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  db.close();
});
test('member overrides, role defaults, revocation and delegated actions use the same permission on every request', async (t) => {
  const { db, call, sign } = await fixture(t);
  const values = {
    subject: 'listener',
    grants: '',
    denials: 'lists,request',
    revision: '0',
  };
  await call(2, 'permissions', values, 403);
  await call(1, 'permissions', values, 403, false);
  await call(1, 'permissions', { ...values, subject: '1' }, 403);
  await call(1, 'permissions', { ...values, grants: 'admin' }, 403);
  await call(1, 'permissions', values);
  await call(1, 'permissions', values, 409);
  await call(3, 'profile', undefined, 401);
  sign(3);
  sign(4);
  await call(3, 'lists', undefined, 403);
  await call(3, 'invite', {}, 403);
  await call(3, 'branding', { title: 'Music', previous: 'Lidseerr' }, 403);
  await call(1, 'permissions', {
    ...values,
    subject: '3',
    revision: '1',
    denials: 'issues',
    grants: 'accounts,settings,lists,review',
  });
  sign(3);
  const { user } = await call(3, 'session');
  assert.equal(can(user, 'request'), false);
  assert.equal(can(user, 'lists'), true);
  for (const name of Object.keys(permissions) as Permission[])
    assert.equal(allowed(db, user, name), can(user, name));
  await call(3, 'invite', {});
  await call(3, 'branding', { title: 'Music', previous: 'Lidseerr' });
  await call(3, 'preferences', undefined, 403);
  await call(3, 'access', undefined, 403);
  await call(3, 'member/create', { username: 'rogue', password: token() }, 403);
  await call(1, 'permissions', {
    subject: '3',
    revision: '2',
    denials: '',
    grants: '',
  });
  assert.equal(db.prepare('SELECT count(*) AS n FROM invitations').get()?.n, 0);
  assert.equal(allowed(db, user, 'review'), false);
  await call(3, 'lists', undefined, 401);
});
test('private layouts survive fresh sessions, reject corrupt rows and never run a saved search on load', async (t) => {
  const { call, sign } = await fixture(t);
  const layout = await call(3, 'layout');
  const config = {
    order: layout.order.reverse(),
    hidden: ['recent'],
    searches: ['Winter Sky'],
  };
  const save = { config: JSON.stringify(config), revision: '0' };
  await call(
    3,
    'layout',
    { ...save, config: JSON.stringify({ ...config, hidden: ['fake'] }) },
    400,
  );
  await call(
    3,
    'layout',
    { ...save, config: JSON.stringify({ ...config, order: ['new', 'new'] }) },
    400,
  );
  await call(3, 'layout', save);
  sign(3);
  assert.deepEqual(await call(3, 'layout'), { ...config, revision: 1 });
  assert.deepEqual((await call(4, 'layout')).searches, []);
  await call(3, 'layout', save, 409);
});
test('private profile, disabled accounts and bulk changes protect historical ownership and last administrator', async (t) => {
  const { db, call } = await fixture(t);
  const input = {
    display: 'My name',
    language: 'es',
    zone: 'UTC',
    avatar: 'teal',
    revision: '0',
  };
  await call(3, 'profile', { ...input, userId: '4' }, 400);
  await call(3, 'profile', { ...input, zone: 'not/a/zone' }, 400);
  await call(3, 'profile', input);
  await call(3, 'profile', input, 409);
  assert.equal((await call(3, 'session')).profile.display, input.display);
  assert.equal((await call(4, 'profile')).profile.display, '');
  await call(1, 'member/create', { username: 'created', password: token() });
  assert.equal(
    db.prepare("SELECT role FROM users WHERE username='created'").get()?.role,
    'listener',
  );
  await call(1, 'member/bulk', { members: '3:0,1:0', action: 'disable' }, 409);
  assert.equal((await call(3, 'session')).user.username, 'listener');
  await call(1, 'member/bulk', { members: '3:0,4:0', action: 'disable' });
  await call(4, 'profile', undefined, 401);
  await call(1, 'member/transfer', { from: '3', to: '1' }, 409);
  assert.equal(
    db.prepare('SELECT count(*) n FROM users WHERE enabled=1').get()?.n,
    3,
  );
});
test('staff preflight separates delivery from setup, hides secrets, and caches clear independently', async (t) => {
  const { call } = await fixture(t);
  await call(3, 'integrations/readiness', undefined, 403);
  const preflight = await call(2, 'integrations/readiness');
  assert.equal(preflight.configured, false);
  assert.equal(preflight.writes, false);
  assert.doesNotMatch(
    JSON.stringify(preflight),
    /fixture|127\.0|password|token/,
  );
  await call(3, 'discover', {
    source: 'Lidarr',
    query: 'Winter Sky',
    artist: '',
  });
  await call(2, 'caches', undefined, 403);
  const images = await call(1, 'caches', { key: 'images' });
  assert.equal(images[1].size, 1);
  assert.equal((await call(1, 'caches', { key: 'feeds' }))[1].size, 0);
  await call(1, 'caches', { key: 'all' }, 400);
});
test('only verified, unblocked artist and album links can reopen an exact Lidarr match', async (t) => {
  const { db, call } = await fixture(t);
  const artist = '00000001-a58e-42a7-b26e-148c2152e372',
    group = '0000000a-a58e-42a7-b26e-148c2152e372';
  const path = 'discover/open';
  assert.equal((await call(3, path, { artist, group })).title, 'Winter Sky');
  assert.equal(
    (await call(3, path, { artist, group: '' })).title,
    'Soft Focus',
  );
  await call(3, path, { artist: group, group }, 409);
  await call(3, path, { artist, group: 'file:///tmp' }, 404);
  db.prepare(
    "INSERT INTO music_blocks(kind,target,label,reason,created) VALUES('artist',?,'artist','restricted',?)",
  ).run(artist, Date.now());
  await call(3, path, { artist, group }, 403);
  await call(3, path, { artist, group: '' }, 403);
});
test('catalog facets intersect and aliases, labels and editions use only presentation fields', () => {
  const info = catalogInfo({
    aliases: ['North'],
    overview: 'secret https://private.test',
    releases: [
      {
        monitored: true,
        disambiguation: 'Deluxe',
        label: ['Label'],
        trackCount: 8,
      },
    ],
    ratings: { value: 9, votes: 4 },
  });
  assert.equal(info.bio, undefined);
  const album: Music = {
    ...info,
    id: '2',
    title: 'Snow',
    kind: 'album',
    type: 'EP',
    year: 2025,
    genres: ['Rock'],
    country: 'CA',
  };
  const shelves = [
    { title: 'Albums', items: [album, { ...album, id: '3', country: 'FR' }] },
  ];
  assert.deepEqual(
    refine(
      shelves,
      { labels: 'Label', country: 'CA', genres: 'Rock', year: '2025' },
      'north',
      'title',
    )[0].items,
    [album],
  );
  assert.deepEqual(refine(shelves, { type: 'Album' }, '', ''), []);
  assert.ok(
    collections([album, album]).some(
      (c) => c.title === 'Label · Label' && c.items.length === 1,
    ),
  );
});
test('install assets are self-contained and notification clicks never install a response cache', async (t) => {
  const { app } = await fixture(t);
  const get = (url: string) => app.inject({ url, headers: { host } });
  const manifest = (await get('/app.webmanifest')).json();
  assert.equal(manifest.start_url, '/');
  for (const icon of manifest.icons)
    assert.equal((await get(icon.src)).statusCode, 200);
  const worker = (await get('/push.js')).body;
  assert.match(worker, /#notifications/);
  assert.doesNotMatch(worker, /caches\.|['"]fetch['"]/);
});
