import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { application } from './server.mts';
import { digest, migrate, token } from './database.mts';
import { setPlatform } from './platform.mts';
import { candidate } from './media.mts';
import type { Player } from '../shared/library-sync.mts';
import { navidromeRoster } from '../shared/provision.mts';

const key = 'integration-only-directory-secret';
const host = '127.0.0.1:5056',
  origin = 'http://' + host;
const folder = '1'.repeat(32);
const pwd = token();
function provider(source: Player) {
  return candidate(
    source,
    'https://10.20.30.40/',
    key,
    source === 'Navidrome' ? 'account' : source === 'Plex' ? '4' : folder,
    false,
  );
}
async function fixture(
  t: TestContext,
  source: Player = 'Plex',
  conflict = false,
) {
  const db = new DatabaseSync(':memory:');
  migrate(db, true);
  db.exec(`UPDATE settings SET adminPending=0;
 INSERT INTO users VALUES(1,'owner','hash','admin',1),(2,'staff','hash','moderator',1),(3,'listener','hash','listener',1),(4,'operator','hash','admin',1);`);
  const state = {
    disabled: false,
    offline: false,
    calls: 0,
    name: 'Alice',
    intervene: () => {},
  };
  t.mock.method(globalThis, 'fetch', async (input: URL, init: RequestInit) => {
    state.calls++;
    const url = new URL(input),
      headers = new Headers(init.headers);
    assert.equal(url.origin, 'https://10.20.30.40');
    assert.ok(!url.href.includes(key));
    state.intervene();
    if (state.offline) throw Error('secret ' + key);
    if (source === 'Plex') {
      assert.equal(url.pathname, '/accounts');
      assert.equal(headers.get('x-plex-token'), key);
      return Response.json({
        MediaContainer: {
          Account: [
            {
              id: 22,
              name: state.name,
              thumb: 'https://secret.example',
              disabled: state.disabled,
            },
            { id: '24', name: 'Bobby' },
            { id: 0, name: 'guest' },
            { id: 23, name: key },
          ],
        },
      });
    }
    if (source === 'Jellyfin') {
      assert.equal(url.pathname, '/Users');
      assert.equal(url.searchParams.get('IsDisabled'), 'false');
      assert.ok(headers.get('Authorization')?.includes(key));
      return Response.json([
        {
          Id: '2'.repeat(32),
          Name: state.name,
          Policy: {
            IsDisabled: state.disabled,
            EnableAllFolders: false,
            EnabledFolders: [folder],
          },
        },
        {
          Id: '3'.repeat(32),
          Name: 'Bobby',
          Policy: {
            IsDisabled: false,
            EnableAllFolders: true,
            IsAdministrator: true,
          },
        },
        {
          Id: '4'.repeat(32),
          Name: 'NoMusic',
          Policy: { IsDisabled: false, EnabledFolders: ['5'.repeat(32)] },
        },
        { Id: '5'.repeat(32), Name: 'Unknown' },
        {
          Id: '6'.repeat(32),
          Name: 'Locked',
          Policy: { IsDisabled: true, EnableAllFolders: true },
        },
      ]);
    }
    assert.equal(url.pathname, '/rest/getUsers');
    assert.equal(new URLSearchParams(String(init.body)).get('apiKey'), key);
    return Response.json({
      'subsonic-response': {
        status: 'ok',
        type: 'navidrome',
        users: {
          user: [
            {
              username: state.name,
              adminRole: true,
              email: 'private@example.invalid',
              streamRole: true,
            },
          ],
        },
      },
    });
  });
  const app = await application(
    db,
    origin,
    undefined,
    '',
    [],
    [provider(source), ...(conflict ? [provider('Navidrome')] : [])],
  );
  t.after(async () => {
    await app.close();
    db.close();
  });
  function sign(id: number, age = 0) {
    db.prepare('INSERT OR REPLACE INTO sessions VALUES(?,?,?,?)').run(
      digest('stub-' + id),
      id,
      Date.now() - age,
      Date.now(),
    );
  }
  [1, 2, 3, 4].forEach((id) => sign(id));
  async function call(
    path: string,
    payload?: Record<string, string>,
    code = 200,
    id = 1,
    csrf = true,
  ) {
    const response = await app.inject({
      method: payload ? 'POST' : 'GET',
      url: '/api/v1/' + path,
      headers: {
        host,
        origin,
        cookie: 'lidseerr-dev=stub-' + id,
        'x-csrf-token': csrf ? digest('csrf:stub-' + id) : 'bad',
      },
      payload,
    });
    assert.equal(
      response.statusCode,
      code,
      path +
        ' ' +
        (response.statusCode >= 400
          ? response.json().error
          : 'unexpected success'),
    );
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.doesNotMatch(
      response.body,
      /integration-only-directory-secret|secret\.example|private@example/,
    );
    return response.json();
  }
  const status = await call('provision/status');
  const preview = (roster = '', code = 200) =>
    call('provision/preview', { revision: status.revision, roster }, code);
  const issue = (receipt: string, code = 200, index = 0, username = 'Alice') =>
    call(
      'provision/import',
      { receipt, selection: JSON.stringify([{ index, username }]) },
      code,
    );
  const claim = (code: string, status = 200, username = 'Alice') =>
    call('signup', { username, code, password: pwd }, status, 0);
  return { call, sign, state, status, db, preview, issue, claim };
}
for (const source of ['Plex', 'Jellyfin', 'Navidrome'] as const)
  test(
    source + ' imports a selected account with a one-use local listener claim',
    async (t) => {
      const { call, state, status, db, preview, issue, claim } = await fixture(
        t,
        source,
      );
      assert.equal(status.source, source);
      assert.equal(state.calls, 0);
      const first = await preview();
      assert.equal(first.rows.length, source === 'Navidrome' ? 1 : 2);
      assert.equal(first.rows[0].name, 'Alice');
      assert.deepEqual(Object.keys(first.rows[0]).sort(), [
        'index',
        'name',
        'state',
        'username',
      ]);
      const {
        issued: [grant],
      } = await issue(first.receipt);
      assert.equal((await call('access')).invites[0].username, 'Alice');
      await issue(first.receipt, 409);
      const pending = await preview();
      assert.equal(pending.rows[0].state, 'pending');
      await issue(pending.receipt, 409, 0, 'Other');
      await claim(grant.code, 400, 'Other');
      await call('member/create', { username: 'alice', password: pwd }, 409);
      assert.notEqual(
        db.prepare('SELECT hash FROM invitations').get()!.hash,
        grant.code,
      );
      await claim(grant.code);
      await claim(grant.code, 400);
      assert.equal(
        db.prepare("SELECT role FROM users WHERE username='Alice'").get()!.role,
        'listener',
      );
      assert.equal(
        db.prepare('SELECT source FROM provision_links').get()!.source,
        source,
      );
      assert.equal(
        db.prepare('SELECT count(*) n FROM provision_claims').get()!.n,
        0,
      );
      const linked = await preview();
      assert.equal(linked.rows[0].state, 'imported');
      await issue(linked.receipt, 409, 0, 'Alias');
    },
  );
test('a user export stays local except for IDs and usernames, with no Navidrome administrator credential', async (t) => {
  const { state, preview, issue, claim } = await fixture(t, 'Navidrome');
  const file = JSON.stringify([
    {
      id: 'nav-1',
      username: 'Alice',
      admin: true,
      email: 'private@example.invalid',
      libraries: [{ path: '/music/library' }],
    },
  ]);
  const selected = navidromeRoster(file);
  assert.deepEqual(selected, [{ id: 'nav-1', username: 'Alice' }]);
  await preview(JSON.stringify([...selected, ...selected]), 400);
  await preview('not-json', 400);
  const live = await preview(JSON.stringify(selected));
  assert.equal(live.exported, true);
  const {
    issued: [grant],
  } = await issue(live.receipt);
  await claim(grant.code);
  assert.equal(state.calls, 0);
  assert.equal((await preview()).rows[0].state, 'imported');
  const renamed = JSON.stringify([{ id: 'nav-1', username: 'AliceChanged' }]);
  assert.equal((await preview(renamed)).rows[0].state, 'imported');
});
test('only the sole active media service can import, and a provider switch invalidates outstanding codes', async (t) => {
  const { state, db, preview, issue, claim } = await fixture(t);
  await preview('[{"id":"1","username":"other"}]', 400);
  const first = await preview();
  const {
    issued: [grant],
  } = await issue(first.receipt);
  const other = await preview();
  setPlatform(db, 'Navidrome');
  await issue(other.receipt, 409, 1, 'Bob');
  await claim(grant.code, 400);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM invitations').get()!.n, 0);
  state.calls = 0;
  await preview('', 409);
  assert.equal(state.calls, 0);
});
test('conflicting legacy media configurations cannot read either directory', async (t) => {
  const { status, state, call } = await fixture(t, 'Plex', true);
  assert.deepEqual(status, {});
  await call('provision/preview', { revision: 'any', roster: '' }, 409);
  assert.equal(state.calls, 0);
});
test('admin preview is bound to fresh session, current permissions and CSRF', async (t) => {
  const { state, status, sign, call, preview, db, issue } = await fixture(t);
  const packet = { revision: status.revision, roster: '' };
  await call('provision/status', undefined, 403, 2);
  await call('provision/preview', packet, 403, 3);
  await call('provision/preview', packet, 403, 1, false);
  sign(1, 301000);
  await call('provision/preview', packet, 403);
  assert.equal(state.calls, 0);
  sign(1);
  const first = await preview();
  await call(
    'provision/import',
    { receipt: first.receipt, selection: '[]' },
    409,
    4,
  );
  state.intervene = () => {
    db.exec("UPDATE users SET role='listener' WHERE id=1");
  };
  await issue(first.receipt, 403);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM invitations').get()!.n, 0);
});
test('a disabled upstream account, changed username or failed provider cannot complete a live import', async (t) => {
  const { state, preview, issue, claim, call } = await fixture(t, 'Jellyfin');
  const first = await preview();
  state.name = 'Renamed';
  await issue(first.receipt, 409);
  state.name = 'Alice';
  const {
    issued: [grant],
  } = await issue(first.receipt);
  state.disabled = true;
  await claim(grant.code, 400);
  state.disabled = false;
  state.offline = true;
  await claim(grant.code, 502);
  state.offline = false;
  await call('revoke', { id: String(grant.id) });
  await claim(grant.code, 400);
});
test('duplicate selections fail together and existing usernames cannot be silently linked', async (t) => {
  const { db, call, state, preview, issue, claim } = await fixture(t);
  state.name = 'Owner';
  const { rows, receipt } = await preview();
  assert.equal(rows[0].state, 'taken');
  const first = { index: 0, username: 'owner' },
    second = { index: 1, username: 'Bobby' };
  await call(
    'provision/import',
    { receipt, selection: JSON.stringify([first, first]) },
    400,
  );
  await call(
    'provision/import',
    { receipt, selection: JSON.stringify([second, first]) },
    409,
  );
  assert.equal(db.prepare('SELECT COUNT(*) n FROM invitations').get()!.n, 0);
  const {
    issued: [grant],
  } = await issue(receipt, 200, 0, 'Other');
  db.exec('UPDATE users SET enabled=0 WHERE id=1');
  await claim(grant.code, 400, 'Other');
  assert.equal(
    db.prepare('SELECT COUNT(*) n FROM provision_links').get()!.n,
    0,
  );
});
