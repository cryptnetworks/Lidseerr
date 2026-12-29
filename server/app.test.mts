import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { application } from './server.mts';
import { migrate, digest } from './database.mts';

const origin = 'http://127.0.0.1:5056';
const password = 'synthetic-test-only-password';
const admin = { username: 'operator', password };
async function lab(t: test.TestContext, base = origin) {
  const db = new DatabaseSync(':memory:');
  migrate(db, true);
  const start = () =>
    application(db, base, {
      base: 'http://127.0.0.1:8686/',
      read: async () => ({ records: [], totalRecords: 0 }),
    });
  let app = await start();
  async function restart(next = base) {
    await app.close();
    migrate(db);
    base = next;
    app = await start();
  }
  t.after(async () => {
    await app.close();
    db.close();
  });
  function client(remoteAddress = '127.0.0.1') {
    let cookie = '',
      csrf = '';
    const call = (
      path: string,
      payload?: object,
      extra: Record<string, string> = {},
    ) =>
      app.inject({
        remoteAddress,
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
  return {
    db,
    client,
    operator,
    restart,
    get app() {
      return app;
    },
  };
}
test('direct local first claim rejects setup codes and admits one administrator across races and restart', async (t) => {
  const { db, operator, restart } = await lab(t);
  assert.deepEqual((await operator.call('session')).json(), { setup: true });
  assert.equal(db.prepare('SELECT 1 FROM invitations').get(), undefined);
  for (const code of ['', 'wrong']) {
    assert.equal(
      (await operator.call('signup', { ...admin, code })).statusCode,
      400,
    );
  }
  assert.equal(
    (await operator.call('signup', { ...admin, role: 'admin' })).statusCode,
    400,
  );
  assert.equal(db.prepare('SELECT 1 FROM users').get(), undefined);
  const results = await Promise.all([
    operator.call('signup', admin),
    operator.call('signup', { ...admin, username: 'second' }),
  ]);
  assert.deepEqual(results.map((x) => x.statusCode).sort(), [200, 400]);
  assert.equal(results.filter((r) => r.headers['set-cookie']).length, 1);
  await restart();
  assert.deepEqual((await operator.call('session')).json(), { setup: false });
  const other = { ...admin, username: 'another' };
  assert.equal((await operator.call('signup', other)).statusCode, 400);
  assert.equal(
    (await operator.call('signup', { ...other, code: 'wrong' })).statusCode,
    400,
  );
  assert.equal(db.prepare('SELECT role FROM users').all().length, 1);
  assert.equal(db.prepare('SELECT role FROM users').get()?.role, 'admin');
  assert.equal(db.prepare('SELECT * FROM invitations').all().length, 0);
  assert.equal(
    db.prepare("SELECT count(*) AS n FROM events WHERE action='join'").get()?.n,
    1,
  );
});
test('background reads require valid sessions without extending the idle window', async (t) => {
  const { db, operator } = await lab(t);
  await operator.enter('signup', admin);
  const prior = Date.now() - 60000;
  db.prepare('UPDATE sessions SET active=?').run(prior);
  const headers = { 'x-lidseerr-poll': '1' };
  for (const path of [
    'requests',
    'requests/delivery',
    'holds',
    'notifications',
  ]) {
    assert.equal(
      (await operator.call(path, undefined, headers)).statusCode,
      200,
    );
  }
  assert.equal(db.prepare('SELECT active FROM sessions').get()?.active, prior);
  db.exec('UPDATE sessions SET active=1');
  assert.equal(
    (await operator.call('requests', undefined, headers)).statusCode,
    401,
  );
});
test('first claim rejects remote peers, proxy headers and mismatched origins without consuming setup', async (t) => {
  const { db, client, operator } = await lab(t);
  const blocked = { setup: false, localSetupRequired: true };
  for (const address of [
    '192.0.2.13',
    '127.0.0.2',
    '::1',
    '::ffff:127.0.0.1',
  ]) {
    const remote = client(address);
    assert.deepEqual((await remote.call('session')).json(), blocked, address);
    assert.equal((await remote.call('signup', admin)).statusCode, 403, address);
  }
  for (const [key, value] of [
    ['Forwarded', 'for=127.0.0.1'],
    ['X-Forwarded-For', '127.0.0.1'],
    ['X-Forwarded-Proto', 'http'],
    ['X-Forwarded-Host', '127.0.0.1:5056'],
    ['X-Forwarded-Anything', ''],
    ['X-Real-IP', '127.0.0.1'],
  ]) {
    const headers = { [key]: value };
    assert.deepEqual(
      (await operator.call('session', undefined, headers)).json(),
      blocked,
      key,
    );
    assert.equal(
      (await operator.call('signup', admin, headers)).statusCode,
      403,
      key,
    );
  }
  assert.equal(
    (await operator.call('signup', admin, { origin: 'https://other.example' }))
      .statusCode,
    403,
  );
  assert.equal(
    (await operator.call('signup', admin, { host: 'localhost:5056' }))
      .statusCode,
    403,
  );
  assert.equal(db.prepare('SELECT 1 FROM users').get(), undefined);
  assert.equal(db.prepare('SELECT 1 FROM sessions').get(), undefined);
  assert.equal((await operator.enter('signup', admin)).me.user.role, 'admin');
});

test('HTTPS requires a local first claim but still permits invited listeners after setup', async (t) => {
  const secure = 'https://library.example';
  const { operator, client, restart } = await lab(t, secure);
  assert.deepEqual((await operator.call('session')).json(), {
    setup: false,
    localSetupRequired: true,
  });
  assert.equal((await operator.call('signup', admin)).statusCode, 403);
  await restart(origin);
  await client().enter('signup', admin);
  await restart(secure);
  await operator.enter('login', admin);
  const invitation = (await operator.call('invite', {})).json().code;
  const guest = client('192.0.2.14');
  const { me } = await guest.enter('signup', {
    ...admin,
    username: 'listener',
    code: invitation,
  });
  assert.equal(me.user.role, 'listener');
});

test('server checks origin, host, CSRF, secure cookie flags and session revocation', async (t) => {
  const { db, operator, restart, client } = await lab(t);
  const local = client();
  await local.enter('signup', admin);
  assert.equal((await local.call('logout', {})).statusCode, 200);
  await restart('https://library.example');
  const { res, cookie } = await operator.enter('login', admin);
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
  const { operator, client, db } = await lab(t);
  const guest = client();
  assert.equal((await guest.call('holds')).statusCode, 401);
  await operator.enter('signup', admin);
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
  const { db, operator } = await lab(t);
  await operator.enter('signup', admin);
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
  const { operator, client } = await lab(t);
  const first = await operator.enter('signup', admin);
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

test('case-insensitive account throttling holds across addresses and passwords', async (t) => {
  const { app } = await lab(t);
  const login = (username: string, i: number) =>
    app.inject({
      url: '/api/v1/login',
      method: 'POST',
      headers: { host: new URL(origin).host, origin },
      remoteAddress: '192.0.2.' + i,
      payload: { username, password: password + i },
    });
  for (let i = 1; i <= 6; i++)
    assert.equal((await login('Anonymous', i)).statusCode, 401);
  assert.equal((await login('ANONYMOUS', 7)).statusCode, 429);
  assert.equal((await login('other', 7)).statusCode, 401);
});

test('session polling and invalid CSRF do not extend idle time, and stale admin actions require reauthentication', async (t) => {
  const { operator, db } = await lab(t);
  const { me, csrf, cookie } = await operator.enter('signup', admin);
  assert.equal(me.setupPending, true);
  db.exec('UPDATE settings SET setupComplete=1');
  const last = Date.now() - 60000;
  db.prepare('UPDATE sessions SET active=?,created=?').run(last, last - 300000);
  assert.equal((await operator.call('session')).json().setupPending, false);
  assert.equal((await operator.call('invite', {})).statusCode, 403);
  assert.equal(
    (await operator.call('logout', {}, { 'x-csrf-token': 'invalid' }))
      .statusCode,
    403,
  );
  assert.equal(db.prepare('SELECT active FROM sessions').get()?.active, last);
  const next = await operator.enter('login', admin);
  assert.notEqual(next.cookie, cookie);
  assert.notEqual(next.csrf, csrf);
  assert.equal(
    (await operator.call('holds', undefined, { cookie })).statusCode,
    401,
  );
  assert.equal((await operator.call('invite', {})).statusCode, 200);
});

test('listener onboarding returns no setup state and cannot change another account', async (t) => {
  const { operator, client, db } = await lab(t);
  const first = await operator.enter('signup', admin);
  const invite = (await operator.call('invite', {})).json().code;
  const guest = client();
  const details = { username: 'listener', password: password + '-member' };
  const { me } = await guest.enter('signup', { ...details, code: invite });
  assert.equal('setupPending' in me, false);
  assert.equal(
    (
      await guest.call('password', {
        current: details.password,
        password,
        id: String(first.me.user.id),
      })
    ).statusCode,
    400,
  );
  assert.equal(
    (
      await guest.call('password', {
        current: password,
        password: password + '-changed',
      })
    ).statusCode,
    401,
  );
  assert.equal((await guest.call('logout', {})).statusCode, 200);
  assert.equal((await guest.enter('login', details)).me.user.role, 'listener');
  await operator.enter('login', admin);
  const audit = JSON.stringify(db.prepare('SELECT * FROM events').all());
  assert.ok(
    [invite, password, first.csrf, first.cookie.split('=')[1]].every(
      (secret) => !audit.includes(secret),
    ),
  );
});
