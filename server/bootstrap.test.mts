import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import {
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
  chmodSync,
  symlinkSync,
  linkSync,
  readFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import { accounts } from './auth.mts';
import { bootstrapAdministrator } from './bootstrap.mts';
import { migrate, firstAdminPending, token } from './database.mts';
import { acquireLock } from './lock.mts';

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'lidseerr-bootstrap-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'lidseerr.sqlite');
  const init = (sql = '') => {
    writeFileSync(path, '', { flag: 'wx', mode: 0o600 });
    const db = new DatabaseSync(path);
    try {
      migrate(db, true);
      if (sql) db.exec(sql);
    } finally {
      db.close();
    }
  };
  return { dir, path, init };
}
const username = 'operator';

for (const mode of ['fresh', 'pending']) {
  test(
    'first administrator uses the existing signup rules without creating a session on ' +
      mode +
      ' storage',
    async (t) => {
      const { path, init } = fixture(t);
      if (mode === 'pending') init('UPDATE settings SET weeklyLimit=2');
      const password = token();
      await bootstrapAdministrator(path, username, async () => {
        if (mode === 'pending') assert.throws(() => acquireLock(path), /Stop/);
        return password;
      });
      assert.equal(statSync(path).mode & 0o777, 0o600);
      assert.equal(statSync(path).nlink, 1);
      assert(!readFileSync(path).includes(password));
      let prompted = false;
      await assert.rejects(
        bootstrapAdministrator(path, 'another', async () => {
          prompted = true;
          return token();
        }),
        /closed/,
      );
      assert.equal(prompted, false);
      const db = new DatabaseSync(path);
      const app = Fastify({ logger: false });
      try {
        assert.equal(firstAdminPending(db), false);
        assert.equal(
          db
            .prepare(
              "SELECT count(*) n FROM users WHERE username='operator' AND enabled=1 AND role='admin'",
            )
            .get()?.n,
          1,
        );
        assert.equal(
          db
            .prepare(
              "SELECT count(*) n FROM events WHERE actor='operator' AND action='join' AND outcome='success'",
            )
            .get()?.n,
          1,
        );
        for (const table of [
          'sessions',
          'invitations',
          'managed_connections',
          'channels',
        ])
          assert.equal(db.prepare('SELECT 1 FROM ' + table).get(), undefined);
        if (mode === 'pending')
          assert.equal(
            db.prepare('SELECT weeklyLimit FROM settings').get()?.weeklyLimit,
            2,
          );
        await app.register(cookie);
        await app.register(rateLimit, { global: false });
        accounts(app, db, true);
        const reply = await app.inject({
          method: 'POST',
          url: '/api/v1/login',
          payload: { username, password },
        });
        assert.equal(reply.statusCode, 200);
      } finally {
        await app.close();
        db.close();
      }
    },
  );
}

test('failed prompts, weak passwords and invalid usernames leave no exposed installation', async (t) => {
  const { dir, path } = fixture(t);
  await assert.rejects(
    bootstrapAdministrator(path, 'invalid name', async () => token()),
    /letters/,
  );
  await assert.rejects(
    bootstrapAdministrator(path, username, async () => {
      throw Error('Cancelled');
    }),
    /Cancelled/,
  );
  await assert.rejects(
    bootstrapAdministrator(path, username, async () => 'short'),
    /characters/,
  );
  assert.deepEqual(readdirSync(dir), []);
});

test('concurrent initialization publishes only one completed database and never overwrites the winner', async (t) => {
  const { dir, path } = fixture(t);
  const results = await Promise.allSettled(
    ['first', 'second'].map((name) =>
      bootstrapAdministrator(path, name, async () => token()),
    ),
  );
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.deepEqual(readdirSync(dir), ['lidseerr.sqlite']);
  const db = new DatabaseSync(path);
  try {
    assert.equal(
      db.prepare("SELECT count(*) n FROM users WHERE role='admin'").get()?.n,
      1,
    );
    assert.equal(db.prepare('SELECT 1 FROM sessions').get(), undefined);
  } finally {
    db.close();
  }
});

test('existing installation lock and a failed audit both preserve the pending claim', async (t) => {
  const { init, path } = fixture(t);
  init(
    "CREATE TRIGGER reject_join BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT,'audit failed'); END",
  );
  const create = () =>
    bootstrapAdministrator(path, username, async () => token());
  const release = acquireLock(path);
  try {
    await assert.rejects(create(), /Stop/);
  } finally {
    release();
  }
  await assert.rejects(create(), /audit failed/);
  const db = new DatabaseSync(path);
  try {
    assert.equal(firstAdminPending(db), true);
    assert.equal(db.prepare('SELECT 1 FROM users').get(), undefined);
    db.exec('DROP TRIGGER reject_join');
  } finally {
    db.close();
  }
  await create();
});

test('closed, populated, unsupported or unsafe storage refuses the operation before prompting', async (t) => {
  const never = async () => {
    throw Error('Unexpected prompt');
  };
  for (const sql of [
    'UPDATE settings SET adminPending=0',
    "INSERT INTO users VALUES(1,'dormant','hash','listener',0)",
    'PRAGMA user_version=7',
  ]) {
    const { path, init } = fixture(t);
    init(sql);
    await assert.rejects(
      bootstrapAdministrator(path, username, never),
      /closed|Unsupported/,
    );
  }
  const { dir, path } = fixture(t);
  const file = join(dir, 'other');
  writeFileSync(file, 'protected', { mode: 0o600 });
  symlinkSync(file, path);
  await assert.rejects(
    bootstrapAdministrator(path, username, never),
    /Private database/,
  );
  rmSync(path);
  linkSync(file, path);
  await assert.rejects(
    bootstrapAdministrator(path, username, never),
    /Private database/,
  );
  rmSync(file);
  chmodSync(path, 0o644);
  await assert.rejects(
    bootstrapAdministrator(path, username, never),
    /Private database/,
  );
  assert.equal(readFileSync(path, 'utf8'), 'protected');
  chmodSync(dir, 0o755);
  await assert.rejects(
    bootstrapAdministrator(path, username, never),
    /Private data directory/,
  );
});

test('the command requires interactive input and never reads a password from arguments or pipes', (t) => {
  const { dir } = fixture(t);
  const secret = token();
  for (const args of [[username], [username, secret], []]) {
    const result = spawnSync(
      process.execPath,
      ['server/bootstrap.mts', ...args],
      {
        input: secret,
        encoding: 'utf8',
        timeout: 5000,
        env: { LIDSEERR_DATA: dir },
      },
    );
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /local terminal/);
    assert(!result.stderr.includes(secret));
  }
  assert.deepEqual(readdirSync(dir), []);
});
