import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { application } from './server.mts';
import { migrate, digest, token } from './database.mts';

const origin = 'http://127.0.0.1:5056';
const password = 'synthetic-test-only-password';
const admin = { username: 'operator', password };
async function lab(t: test.TestContext, secure = false) {
  const db = new DatabaseSync(':memory:');
  const code = token();
  migrate(db, code);
  const base = secure ? 'https://library.example' : origin;
  const app = await application(db, base, {
    base: 'http://127.0.0.1:8686/',
    read: async () => ({ records: [], totalRecords: 0 }),
  });
  t.after(async () => {
    await app.close();
    db.close();
  });
  function client() {
    let cookie = '',
      csrf = '';
    const call = (
      path: string,
      payload?: object,
      extra: Record<string, string> = {},
    ) =>
      app.inject({
        url: '/api/v1/' + path,
        method: payload ? 'POST' : 'GET',
        headers: {
          host: new URL(base).host,
          origin: base,
          cookie,
          'x-csrf-token': csrf,
          ...extra,
        },
        payload,
      });
    async function enter(path: string, payload: object) {
      const res = await call(path, payload);
      assert.equal(res.statusCode, 200, res.body);
      cookie = String(res.headers['set-cookie']).split(';')[0];
      const me = (await call('session')).json();
      csrf = me.csrf;
      return { cookie, csrf, me, res };
    }
    return { call, enter };
  }
  const operator = client();
  return { db, code, client, operator };
}
test('bootstrap expires, races safely and stays locked after reopening', async (t) => {
  const { db, code, operator } = await lab(t);
  const first = { ...admin, code };
  const invalid = await operator.call('signup', { ...admin, code: 'wrong' });
  assert.equal(invalid.statusCode, 400);
  const results = await Promise.all([
    operator.call('signup', first),
    operator.call('signup', { ...first, username: 'second' }),
  ]);
  assert.deepEqual(results.map((x) => x.statusCode).sort(), [200, 400]);
  migrate(db, 'reopen');
  assert.equal(db.prepare('SELECT role FROM users').all().length, 1);
  assert.equal(db.prepare('SELECT role FROM users').get()?.role, 'admin');
  assert.equal((await operator.call('signup', first)).statusCode, 400);
  assert.equal(db.prepare('SELECT * FROM invitations').all().length, 0);
});
test('expired bootstrap is rejected', async (t) => {
  const { db, code, operator } = await lab(t);
  db.exec('UPDATE invitations SET expires=0');
  assert.equal(
    (await operator.call('signup', { ...admin, code })).statusCode,
    400,
  );
});
test('server checks origin, host, CSRF, secure cookie flags and session revocation', async (t) => {
  const { db, operator, code } = await lab(t, true);
  const { res, cookie } = await operator.enter('signup', { ...admin, code });
  assert.match(
    String(res.headers['set-cookie']),
    /__Host-lidseerr=.*HttpOnly.*Secure.*SameSite=Lax/i,
  );
  assert.equal(
    db.prepare('SELECT hash FROM sessions').get()?.hash,
    digest(cookie.split('=')[1]),
  );
  for (const header of ['origin', 'host', 'x-csrf-token'])
    assert.equal(
      (await operator.call('holds/scan', {}, { [header]: 'invalid' }))
        .statusCode,
      403,
    );
  assert.equal((await operator.call('holds/scan', {})).statusCode, 200);
  assert.equal(
    db.prepare("SELECT actor FROM events WHERE action='scan'").get()?.actor,
    'operator',
  );
  await operator.call('logout', {});
  assert.equal((await operator.call('holds')).statusCode, 401);
  await operator.enter('login', admin);
  db.exec('UPDATE sessions SET active=0');
  assert.equal((await operator.call('holds')).statusCode, 401);
  await operator.enter('login', admin);
  db.exec('UPDATE sessions SET created=0');
  assert.equal((await operator.call('holds')).statusCode, 401);
});
test('invite redemption, moderator visibility, role revocation and last administrator', async (t) => {
  const { operator, code, client, db } = await lab(t);
  const guest = client();
  assert.equal((await guest.call('holds')).statusCode, 401);
  await operator.enter('signup', { ...admin, code });
  const invitation = (await operator.call('invite', {})).json().code;
  const credentials = { username: 'listener', password };
  const join = { ...credentials, code: invitation };
  assert.equal(
    (await guest.call('signup', { ...join, role: 'admin' })).statusCode,
    400,
  );
  const { me } = await guest.enter('signup', join);
  assert.equal(me.user.role, 'listener');
  assert.equal(
    (await guest.call('signup', { ...join, username: 'again' })).statusCode,
    400,
  );
  for (const route of ['access', 'events', 'holds'])
    assert.equal((await guest.call(route)).statusCode, 403);
  for (const route of ['invite', 'member', 'holds/scan', 'connection'])
    assert.equal((await guest.call(route, {})).statusCode, 403);
  const grant = { id: String(me.user.id), role: 'moderator', enabled: '1' };
  assert.equal(
    (await operator.call('member', { ...grant, id: '1' })).statusCode,
    403,
  );
  assert.equal((await operator.call('member', grant)).statusCode, 200);
  assert.equal((await guest.call('holds')).statusCode, 401);
  await guest.enter('login', credentials);
  const holds = await guest.call('holds');
  assert.equal(holds.statusCode, 200);
  assert.equal(holds.json().lidarr, undefined);
  assert.equal((await guest.call('holds/scan', {})).statusCode, 403);
  assert.equal((await guest.call('holds/abc', {})).statusCode, 403);
  assert.equal(
    (await operator.call('member', { ...grant, enabled: '0' })).statusCode,
    200,
  );
  assert.equal((await guest.call('holds')).statusCode, 401);
  assert.equal((await guest.call('login', credentials)).statusCode, 401);
  assert.ok(
    !JSON.stringify(db.prepare('SELECT * FROM users').all()).includes(password),
  );
});
test('expired, revoked and simultaneously redeemed invitations', async (t) => {
  const { db, code, operator } = await lab(t);
  await operator.enter('signup', { ...admin, code });
  for (const action of ['expire', 'revoke', 'race']) {
    const invite = (await operator.call('invite', {})).json().code;
    const id = String(db.prepare('SELECT id FROM invitations').get()?.id);
    if (action === 'expire') db.exec('UPDATE invitations SET expires=0');
    if (action === 'revoke')
      assert.equal((await operator.call('revoke', { id })).statusCode, 200);
    const results = await Promise.all(
      ['first', 'second'].map((username) =>
        operator.call('signup', { username, password, code: invite }),
      ),
    );
    assert.deepEqual(
      results.map((x) => x.statusCode).sort(),
      action === 'race' ? [200, 400] : [400, 400],
    );
  }
});
test('password changes invalidate other sessions and rotate current session', async (t) => {
  const { operator, code, client } = await lab(t);
  const first = await operator.enter('signup', { ...admin, code });
  const other = client();
  await other.enter('login', admin);
  const rotated = await operator.enter('password', {
    current: password,
    password: password + 'changed',
  });
  assert.notEqual(rotated.cookie, first.cookie);
  assert.notEqual(rotated.csrf, first.csrf);
  assert.equal((await other.call('holds')).statusCode, 401);
  assert.equal((await other.call('login', admin)).statusCode, 401);
});
test('authentication attempts are throttled', async (t) => {
  const { operator } = await lab(t);
  for (let i = 0; i < 12; i++) await operator.call('login', {});
  assert.equal((await operator.call('login', {})).statusCode, 429);
});
