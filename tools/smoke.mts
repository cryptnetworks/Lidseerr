// Exercise both CLI entry points. Never inherit a developer's integrations or data directory.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

const socket = createServer().listen(0, '127.0.0.1');
await once(socket, 'listening');
const address = socket.address();
assert(address && typeof address === 'object');
await new Promise<void>((resolve) => socket.close(() => resolve()));
const origin = 'http://127.0.0.1:' + address.port;
const data = mkdtempSync(join(tmpdir(), 'lidseerr-smoke-'));
const env = { LIDSEERR_DATA: data, PORT: String(address.port) };

async function check(path: string) {
  const response = await fetch(origin + path, {
    redirect: 'error',
    signal: AbortSignal.timeout(3000),
  });
  assert.equal(response.status, 200, path);
  return response;
}
try {
  execFileSync(process.execPath, ['server/database.mts'], { env });
  assert.equal(existsSync(join(data, 'setup-code')), false);
  for (const [bind, expected] of [
    ['::', 'LIDSEERR_BIND must be'],
    ['0.0.0.0', 'Create the first administrator locally'],
  ]) {
    const attempt = spawnSync(process.execPath, ['server/server.mts'], {
      env: { ...env, LIDSEERR_BIND: bind },
      encoding: 'utf8',
      timeout: 10000,
    });
    assert.equal(attempt.status, 1);
    assert(attempt.stderr.includes(expected));
  }
  const app = spawn(process.execPath, ['server/server.mts'], {
    env,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const exited = once(app, 'exit');
  try {
    for (let attempt = 0; ; attempt++) {
      assert(attempt < 80, 'Server did not respond on loopback');
      assert.equal(app.exitCode, null, 'Lidseerr exited during startup');
      const health = await fetch(origin + '/health', {
        redirect: 'error',
        signal: AbortSignal.timeout(2000),
      }).catch(() => null);
      if (health) {
        assert.equal(health.status, 200);
        assert.deepEqual(await health.json(), { ok: true });
        break;
      }
      await pause(100);
    }
    assert.deepEqual(await (await check('/ready')).json(), { ready: true });
    assert.deepEqual(await (await check('/api/v1/session')).json(), {
      setup: true,
    });
    assert.match(await (await check('/')).text(), /src="\/app\.js"/);
    for (const [path, mime] of [
      ['/app.js', 'text/javascript'],
      ['/style.css', 'text/css'],
      ['/style.woff2', 'font/woff2'],
      ['/THIRD_PARTY_NOTICES.md', 'text/plain'],
    ]) {
      const asset = await check(path);
      assert.equal(asset.headers.get('content-type')?.split(';')[0], mime);
      assert((await asset.arrayBuffer()).byteLength > 0);
    }
    assert.equal(
      (await fetch(origin + '/api/v1/holds', { redirect: 'error' })).status,
      401,
    );
    const claim = () =>
      fetch(origin + '/api/v1/signup', {
        method: 'POST',
        redirect: 'error',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({
          username: 'operator',
          password: 'isolated-smoke-test-password',
        }),
        signal: AbortSignal.timeout(3000),
      });
    const first = await claim();
    assert.equal(first.status, 200);
    assert.ok(first.headers.get('set-cookie'));
    assert.equal((await claim()).status, 400);
    assert.deepEqual(await (await check('/api/v1/session')).json(), {
      setup: false,
    });
    console.log(
      'Initialization, health, readiness, browser assets, protected API and one-time local administrator creation passed on loopback.',
    );
  } finally {
    if (app.exitCode === null) app.kill();
    await exited;
  }
} finally {
  rmSync(data, { recursive: true, force: true });
}
