import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import nodemailer from 'nodemailer';
import { sendAccountMail } from './channel-adapters.mts';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import { generateVAPIDKeys, generateRequestDetails } from 'web-push';
import { migrate, digest, transaction } from './database.mts';
import { accounts, ApiError } from './auth.mts';
import { savePrivate } from './connection-store.mts';
import { registerMemberMail } from './member-mail.mts';
import { notifyDecision } from './notifications.mts';
import { filterShelves } from './lists.mts';

const contact = 'private-contact@example.org';
const password = 'synthetic password reset only';
const help = 'https://help.example.org/access';
const config = { enabled: '1', help, revision: '1' };
const selection = {
  events: '["approved","issue","release"]',
  email: '1',
  revision: '0',
  details: '0',
};
async function fixture(t: TestContext, origin = 'https://music.example.org') {
  const dir = mkdtempSync(join(tmpdir(), 'lid-personal-'));
  const db = new DatabaseSync(':memory:');
  migrate(db, true);
  db.exec(`UPDATE settings SET adminPending=0;
 INSERT INTO users VALUES (1,'owner','hash','listener',1),(2,'peer','hash','listener',1),(3,'administrator','hash','admin',1);
 INSERT INTO album_snapshots VALUES(1,'11111111-1111-1111-1111-111111111111','22222222-2222-2222-2222-222222222222',17,'Private artist','Private album',0);
 INSERT INTO requests(id,releaseGroup,snapshotId,owner,created,decision,processing)
 SELECT 1,releaseGroup,id,1,0,'approved','waiting' FROM album_snapshots;
 INSERT INTO followers VALUES(1,2,0);`);
  for (const id of [1, 2, 3])
    db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(
      digest('actor-' + id),
      id,
      Date.now(),
      Date.now(),
    );
  const settings = savePrivate(
    dir,
    'channel:Email',
    JSON.stringify({ emailTo: 'staff@example.org' }),
  );
  db.prepare("INSERT INTO channels VALUES('Email',1,1,'[]',?)").run(
    settings.credential,
  );
  settings.committed();
  const app = Fastify({ logger: false });
  t.after(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await app.register(cookie);
  await app.register(rateLimit, { global: false });
  app.setErrorHandler((err, req, res) =>
    res
      .code(
        err instanceof ApiError
          ? err.statusCode
          : ((err as { statusCode: number }).statusCode ?? 500),
      )
      .send({
        error: err instanceof ApiError ? err.message : 'request failed',
      }),
  );
  const authorize = accounts(app, db, false);
  const mail: { to: string; text: string }[] = [],
    push: { endpoint: string; text: string }[] = [];
  const outcomes = { failMail: false, pushStatus: 201, whileSending: () => {} };
  const { tick, drain } = registerMemberMail(
    app,
    db,
    authorize,
    dir,
    origin,
    undefined,
    {
      manual: true,
      async sendMail(settings, to, text, _, valid) {
        assert.equal(settings.emailTo, 'staff@example.org');
        assert.ok(valid());
        mail.push({ to, text });
        outcomes.whileSending();
        if (outcomes.failMail) throw Error('private provider diagnostics');
      },
      async sendPush(sub, text, options) {
        assert.ok(generateRequestDetails(sub, String(text), options).body);
        push.push({ endpoint: sub.endpoint, text: String(text) });
        outcomes.whileSending();
        if (outcomes.pushStatus !== 201)
          throw {
            statusCode: outcomes.pushStatus,
            headers: { 'retry-after': '20' },
            body: 'private diagnostic',
          };
        return { statusCode: 201, headers: {}, body: '' };
      },
    },
  );
  async function call(
    id: number,
    route: string,
    payload?: object,
    status = 200,
    csrf = true,
  ) {
    const raw = 'actor-' + id;
    const url =
      '/api/v1/' +
      (route.startsWith('/')
        ? route.slice(1)
        : 'member-mail' + (route ? '/' + route : ''));
    const res = await app.inject({
      url,
      method: payload ? 'POST' : 'GET',
      headers: {
        cookie: 'lidseerr-dev=' + raw,
        'x-csrf-token': csrf ? digest('csrf:' + raw) : 'invalid',
      },
      payload,
    });
    assert.equal(res.statusCode, status, route + ' ' + res.body);
    assert.doesNotMatch(
      res.body,
      /private-contact|private provider|staff@|private-device-url|codeHash|addressHash/,
    );
    return res.json();
  }
  const code = () => mail.at(-1)?.text.match(/[\w-]{43}$/)?.[0] ?? 'missing';
  const verify = async (id = 1, email = contact) => {
    await call(id, 'verify', { email });
    const result = await call(id, 'confirm', { email, code: code() });
    assert.ok(result.verified && !result.email && !result.recovery);
  };
  const subscribe = async (id: number, name: string) => {
    const { publicKey } = await call(id, 'key', {});
    const fields = {
      name,
      publicKey,
      p256dh: generateVAPIDKeys().publicKey,
      auth: Buffer.alloc(16, 10).toString('base64url'),
      endpoint: 'https://fcm.googleapis.com/private-device-url-' + name,
    };
    const { devices } = await call(id, 'subscribe', fields);
    return { fields, id: String(devices[0].id) };
  };
  return {
    call,
    dir,
    db,
    mail,
    push,
    outcomes,
    code,
    verify,
    subscribe,
    tick,
    drain,
  };
}

test('mail requires HTTPS, explicit recent administrator consent, CSRF and a validated help URL', async (t) => {
  const { call, db, mail } = await fixture(t);
  assert.deepEqual(await call(0, 'available'), { enabled: false, help: '' });
  await call(0, '', undefined, 401);
  await call(1, 'verify', { email: contact }, 409);
  await call(1, 'settings', config, 403);
  await call(3, 'settings', config, 403, false);
  await call(
    3,
    'settings',
    { ...config, help: 'https://help.example.org/?secret=secret' },
    400,
  );
  await call(3, 'settings', config);
  await call(3, 'settings', config, 409);
  assert.deepEqual(await call(0, 'available'), { enabled: true, help });
  await call(1, 'verify', { email: 'invalid\nBcc: another@example.org' }, 400);
  db.exec('UPDATE sessions SET created=created-301000');
  await call(1, 'verify', { email: contact }, 403);
  await call(3, 'invite', { email: contact }, 403);
  assert.equal(mail.length, 0);
  const local = await fixture(t, 'http://127.0.0.1:5056');
  await local.call(3, 'settings', config, 409);
  await local.call(1, 'key', {}, 403);
});

test('verification binds one mailbox to one actor and one fresh code, and storage stays private', async (t) => {
  const { call, db, dir, mail, code } = await fixture(t);
  await call(3, 'settings', config);
  await call(1, 'preferences', selection, 409);
  await call(1, 'verify', { email: contact });
  assert.equal(mail[0].to, contact);
  const proof = { email: contact, code: code() };
  assert.equal(proof.code.length, 43);
  await call(1, 'verify', { email: contact }, 429);
  await call(2, 'confirm', proof, 400);
  await call(1, 'confirm', { ...proof, email: 'different@example.org' }, 400);
  await call(1, 'confirm', proof);
  await call(1, 'confirm', proof, 400);
  assert.equal((await call(2, '')).verified, false);
  await call(2, 'verify', { email: contact });
  await call(2, 'confirm', { email: contact, code: code() }, 409);
  for (const table of [
    'member_challenges',
    'member_mailboxes',
    'events',
    'member_delivery',
  ]) {
    const rows = JSON.stringify(db.prepare('SELECT * FROM ' + table).all());
    assert.ok(
      !rows.includes(contact) &&
        !rows.includes(proof.code) &&
        !rows.includes(code()),
    );
  }
  const folder = join(dir, 'managed-credentials');
  assert.equal(readdirSync(folder).length, 2);
  for (const file of readdirSync(folder))
    assert.equal(statSync(join(folder, file)).mode & 0o777, 0o600);
  await call(1, 'remove', {});
  assert.equal(readdirSync(folder).length, 1);
  assert.equal((await call(1, '')).verified, false);
  db.exec('UPDATE member_challenges SET expires=1');
  await call(2, 'confirm', { email: contact, code: code() }, 400);
});

test('recovery responses are uniform, links single-use, sessions revoked and administrator recovery offline', async (t) => {
  const { call, mail, db, code, verify, drain } = await fixture(t);
  await call(3, 'settings', config);
  await verify();
  await verify(3, 'admin@example.org');
  await call(3, 'recovery', { enabled: '1' }, 403);
  const forgot = (email: string) => call(0, 'forgot', { email });
  const reply = { ok: true };
  for (const email of [
    'bad',
    'unknown@example.org',
    contact,
    'admin@example.org',
  ])
    assert.deepEqual(await forgot(email), reply);
  await drain();
  assert.equal(mail.length, 2);
  await call(1, 'recovery', { enabled: '1' });
  assert.deepEqual(await forgot(contact), reply);
  assert.deepEqual(await forgot(contact), reply);
  await drain();
  assert.equal(mail.length, 3);
  assert.match(
    mail[2].text,
    /https:\/\/music\.example\.org\/#recover\/[\w-]{43}$/,
  );
  const reset = { code: code(), password };
  await call(0, 'reset', { ...reset, password: 'short' }, 400);
  await call(0, 'reset', reset);
  await call(0, 'reset', reset, 400);
  await call(1, '', undefined, 401);
  assert.equal(
    db.prepare('SELECT count(*) AS n FROM member_challenges').get()?.n,
    0,
  );
  await call(0, '/login', { username: 'owner', password });
});

test('revocation, role changes and SMTP reconfiguration invalidate pending challenges and deliveries', async (t) => {
  const { call, db, code, verify, drain } = await fixture(t);
  await call(3, 'settings', config);
  await verify();
  await call(1, 'recovery', { enabled: '1' });
  await call(0, 'forgot', { email: contact });
  await drain();
  db.exec("UPDATE users SET role='moderator' WHERE id=1");
  await call(0, 'reset', { code: code(), password }, 400);
  assert.equal((await call(1, '')).recovery, false);
  await call(1, 'test', { id: '0' });
  await call(1, 'verify', { email: contact });
  db.exec("UPDATE channels SET revision=2 WHERE provider='Email'");
  await call(1, 'confirm', { email: contact, code: code() }, 409);
  assert.equal((await call(1, '')).history[0].state, 'cancelled');
  assert.equal((await call(3, 'settings')).enabled, false);
});

test('emailed invitations work once, revoke on failed delivery and respect live permissions', async (t) => {
  const { call, db, mail, code, outcomes } = await fixture(t);
  await call(3, 'settings', config);
  await call(1, 'invite', { email: contact }, 403);
  await call(3, 'invite', { email: contact });
  assert.equal(mail.length, 1);
  const signup = { code: code(), username: 'invited-member', password };
  await call(0, '/signup', signup);
  await call(0, '/signup', { ...signup, username: 'copy' }, 400);
  outcomes.failMail = true;
  await call(3, 'invite', { email: contact }, 503);
  outcomes.failMail = false;
  db.exec("INSERT INTO permission_rules VALUES('1','accounts',1)");
  outcomes.whileSending = () => {
    db.exec("DELETE FROM permission_rules WHERE subject='1'");
  };
  await call(1, 'invite', { email: contact }, 503);
  assert.equal(db.prepare('SELECT count(*) AS n FROM invitations').get()?.n, 0);
});

test('personal delivery honors opt-in, localization, source visibility, ownership and idempotency', async (t) => {
  const { call, db, verify, mail, tick } = await fixture(t);
  await call(3, 'settings', config);
  await verify();
  await call(1, 'preferences', { ...selection, events: '["unknown"]' }, 400);
  await call(1, 'preferences', selection);
  await call(1, 'preferences', selection, 409);
  transaction(db, () => {
    notifyDecision(db, 1, 'approved', Date.now());
    notifyDecision(db, 1, 'approved', Date.now());
  });
  assert.equal((await call(1, '')).history.length, 1);
  assert.deepEqual((await call(2, '')).history, []);
  assert.equal(await tick(), 'sent');
  assert.deepEqual(mail[1], {
    to: contact,
    text: 'You have a new update in Lidseerr.',
  });
  assert.equal(await tick(), undefined);
  await call(1, 'preferences', { ...selection, details: '1', revision: '1' });
  db.exec(
    "INSERT INTO profiles VALUES(1,'Private','blue','es','',1);INSERT INTO watchlist VALUES(1,1,'11111111-1111-1111-1111-111111111111','','Artist','',0);",
  );
  const observe = (n: number) =>
    filterShelves(
      db,
      [
        {
          title: 'Synthetic',
          items: [
            {
              id: '1',
              kind: 'album',
              artistMbid: '11111111-1111-1111-1111-111111111111',
              mbid: '22222222-2222-2222-2222-22222222222' + n,
              title: 'Private album',
              type: 'Album',
              releaseDate: '2020-01-01',
            },
          ],
        },
      ],
      true,
    );
  observe(1);
  observe(1);
  assert.equal(await tick(), 'sent');
  assert.equal(
    mail[2].text,
    'Un artista que sigues tiene un nuevo lanzamiento.',
  );
  observe(2);
  db.exec("INSERT INTO permission_rules VALUES('1','lists',0)");
  await tick();
  assert.equal((await call(1, '')).history[0].state, 'cancelled');
  assert.equal(mail.length, 3);
});

test('multiple personal devices, owner-only tests, unsubscribe, refusals, expiry and ambiguous delivery', async (t) => {
  const { call, db, subscribe, outcomes, push, tick } = await fixture(t);
  const phone = await subscribe(1, 'Phone'),
    desktop = await subscribe(1, 'Desktop');
  await call(2, 'subscribe', phone.fields, 409);
  await call(2, 'test', { id: phone.id }, 403);
  await call(2, 'unsubscribe', { id: phone.id }, 403);
  await call(1, 'test', { id: phone.id });
  outcomes.pushStatus = 429;
  assert.equal(await tick(), 'queued');
  assert.equal(push[0].endpoint, phone.fields.endpoint);
  assert.ok(
    Number(db.prepare('SELECT due FROM member_delivery').get()?.due) >
      Date.now() + 15000,
  );
  db.exec('UPDATE member_delivery SET due=0');
  outcomes.pushStatus = 410;
  assert.equal(await tick(), 'failed');
  const owner = await call(1, '');
  assert.equal(owner.devices.length, 2);
  assert.equal(
    owner.devices.find((d: { name: string }) => d.name === 'Phone').active,
    false,
  );
  assert.equal(owner.history[0].attempts, 2);
  await call(1, 'test', { id: desktop.id });
  outcomes.pushStatus = 500;
  assert.equal(await tick(), 'uncertain');
  assert.equal(await tick(), undefined);
  await call(1, 'preferences', { ...selection, email: '0' });
  notifyDecision(db, 1, 'approved', Date.now());
  assert.equal((await call(1, '')).history[0].state, 'queued');
  await call(1, 'unsubscribe', { id: desktop.id });
  assert.equal((await call(1, '')).history[0].state, 'cancelled');
  assert.equal(push.length, 3);
  assert.deepEqual((await call(2, '')).history, []);
});

test('account mail uses only the target mailbox and aborts before SMTP on revocation or unsafe DNS', async (t) => {
  const recipient = {
    smtpHost: 'smtp.example.org',
    smtpPort: '587',
    encryption: 'STARTTLS',
    emailFrom: 'sender@example.org',
    emailTo: 'staff@example.org',
  };
  let host = '93.184.216.34',
    allowed = true;
  const dns = { size: () => 0, clear: () => {}, resolve: async () => host };
  const sent: Record<string, unknown>[] = [];
  t.mock.method(
    nodemailer,
    'createTransport',
    (options: { host: string; requireTLS: boolean }) => {
      assert.equal(options.host, '93.184.216.34');
      assert.equal(options.requireTLS, true);
      return {
        sendMail: async (entry: Record<string, unknown>) => {
          sent.push(entry);
        },
        close: () => {},
      };
    },
  );
  const send = (to = contact) =>
    sendAccountMail(recipient, to, 'Synthetic test', dns, () => allowed);
  await send();
  assert.equal(sent[0].to, contact);
  assert.ok(!JSON.stringify(sent).includes('staff@example.org'));
  allowed = false;
  await assert.rejects(send());
  allowed = true;
  await assert.rejects(send('another@example.org,member@example.org'));
  host = '127.0.0.1';
  await assert.rejects(send());
  assert.equal(sent.length, 1);
});

test('deactivation invalidates reset links, push endpoints, queued mail and personal settings even after reactivation', async (t) => {
  const { db, call, mail, push, verify, subscribe, drain, tick, code } =
    await fixture(t);
  await call(3, 'settings', config);
  await verify();
  await subscribe(1, 'Browser');
  await call(1, 'preferences', selection);
  await call(1, 'recovery', { enabled: '1' });
  await call(0, 'forgot', { email: contact });
  await drain();
  const reset = { code: code(), password };
  assert.equal(reset.code.length, 43);
  notifyDecision(db, 1, 'approved', Date.now());
  assert.equal((await call(1, '')).history.length, 2);
  db.exec('UPDATE users SET enabled=0 WHERE id=1');
  await call(1, '', undefined, 401);
  await call(0, 'reset', reset, 400);
  db.exec('UPDATE users SET enabled=1 WHERE id=1');
  await call(0, 'reset', reset, 400);
  const state = await call(1, '');
  assert.ok(!state.email && !state.recovery && !state.devices[0].active);
  assert.deepEqual(
    state.history.map((h: { state: string }) => h.state),
    ['cancelled', 'cancelled'],
  );
  assert.equal(await tick(), undefined);
  assert.equal(push.length, 0);
  assert.equal(mail.length, 2);
});

test('a stale reset, lost following permission and revoked delivery do not disclose a title or replay an in-flight email', async (t) => {
  const { db, call, verify, drain, mail, tick, code, outcomes } =
    await fixture(t);
  await call(3, 'settings', config);
  await verify(2, contact);
  await call(2, 'recovery', { enabled: '1' });
  await call(0, 'forgot', { email: contact });
  await drain();
  db.exec('UPDATE member_challenges SET expires=1');
  await call(0, 'reset', { code: code(), password }, 400);
  await call(2, 'preferences', selection);
  notifyDecision(db, 1, 'approved', Date.now());
  db.exec('DELETE FROM followers WHERE userId=2');
  await tick();
  assert.equal((await call(2, '')).history[0].state, 'cancelled');
  assert.equal(mail.length, 2);
  await call(2, 'test', { id: '0' });
  outcomes.whileSending = () => {
    db.exec("UPDATE channels SET enabled=0 WHERE provider='Email'");
  };
  assert.equal(await tick(), 'uncertain');
  assert.equal((await call(2, '')).history[0].state, 'uncertain');
  assert.equal(await tick(), undefined);
  assert.equal(mail.length, 3);
  assert.ok(!mail.some((e) => e.text.includes('Private album')));
});
