import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { generateVAPIDKeys, generateRequestDetails } from 'web-push';
import { migrate } from './database.mts';
import { registerPush } from './push.mts';
import { ApiError } from './auth.mts';
test('Web Push restricts endpoints, stores opaque handles and stops sending after admin access is revoked', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lid-push-'));
  const db = new DatabaseSync(':memory:');
  migrate(db, true);
  db.exec("INSERT INTO users VALUES(1,'tester','hash','admin',1)");
  const app = Fastify({ logger: false });
  t.after(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  app.setErrorHandler((error, _, reply) =>
    reply
      .code(error instanceof ApiError ? error.statusCode : 503)
      .send({ error: 'rejected' }),
  );
  const seen: string[] = [];
  const send = registerPush(
    app,
    db,
    () => ({ id: 1, role: 'admin', username: 'tester' }),
    dir,
    'https://music.example.org',
    async (sub, text, options) => {
      assert.ok(generateRequestDetails(sub, String(text), options).body);
      seen.push(String(text));
      return { statusCode: 201, headers: {}, body: '' };
    },
  )!;
  const post = (name: string, payload: Record<string, string> = {}) =>
    app.inject({ method: 'POST', url: '/api/v1/push/' + name, payload });
  const publicKey = (await post('key')).json().publicKey;
  assert.equal((await post('key')).json().publicKey, publicKey);
  const fields = {
    publicKey,
    p256dh: generateVAPIDKeys().publicKey,
    auth: Buffer.alloc(16, 9).toString('base64url'),
  };
  for (const host of [
    'localhost',
    '192.168.0.10',
    'fcm.googleapis.com.evil.invalid',
    'fcm.googleapis.com@localhost',
    'fcm.googleapis.com:8080',
  ])
    assert.equal(
      (
        await post('subscribe', {
          ...fields,
          endpoint: 'https://' + host + '/abc',
        })
      ).statusCode,
      400,
    );
  const endpoint = 'https://fcm.googleapis.com/fcm/send/fake-private-id';
  assert.deepEqual((await post('subscribe', { ...fields, endpoint })).json(), {
    subscribed: true,
  });
  assert.ok(
    !JSON.stringify(
      db.prepare('SELECT * FROM push_subscriptions').all(),
    ).includes('fake-private'),
  );
  await send('test');
  assert.equal(seen.length, 1);
  db.exec('UPDATE users SET enabled=0; UPDATE users SET enabled=1');
  await assert.rejects(send('test'));
  assert.equal(seen.length, 1);
  assert.deepEqual((await post('unsubscribe')).json(), { subscribed: false });
});
