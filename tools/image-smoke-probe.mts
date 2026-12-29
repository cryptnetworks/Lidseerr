// Piped into docker exec by image-smoke.mts. The probe is never in the image.
import assert from 'node:assert/strict';
import { hash } from 'node:crypto';
import { existsSync, globSync, readFileSync, statSync } from 'node:fs';

const [mode, arch, notices] = process.argv.slice(2);
const password = process.env.SMOKE_PASSWORD;
assert(password && ['signup', 'login'].includes(mode));
assert.equal(process.platform, 'linux');
assert.equal(process.arch, arch);
assert.equal(process.getuid?.(), 65532);
assert.equal(process.getgid?.(), 65532);
assert.equal(process.env.NODE_ENV, 'production');
assert.equal(process.env.LIDSEERR_DATA, '/data');
assert.match(process.versions.node, /^24\./);
assert(Number(process.versions.node.split('.')[1]) >= 12);
const status = readFileSync('/proc/self/status', 'utf8');
assert.match(status, /^CapEff:\s+0+$/m);
assert.match(status, /^NoNewPrivs:\s+1$/m);
for (const path of ['/data', '/data/lidseerr.sqlite']) {
  const file = statSync(path);
  assert.equal(file.uid, 65532);
  assert.equal(file.mode & 0o077, 0, path + ' must be owner-only');
}
for (const path of [
  '/bin/sh',
  '/usr/bin/npm',
  '/data/setup-code',
  '/app/.git',
  '/app/web',
  '/app/node_modules/typescript',
  '/app/node_modules/vite',
])
  assert(!existsSync(path), path + ' should not ship');
assert.deepEqual(globSync('server/*.test.mts'), []);
assert.match(readFileSync('LICENSE', 'utf8'), /MIT License/);
const origin = 'http://127.0.0.1:5056';
async function call(path: string, expected = 200, options: RequestInit = {}) {
  const response = await fetch(origin + path, {
    ...options,
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  });
  assert.equal(response.status, expected, path);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  return response;
}
assert.deepEqual(await (await call('/health')).json(), { ok: true });
assert.deepEqual(await (await call('/ready')).json(), { ready: true });
assert.match(await (await call('/')).text(), /src="\/app\.js"/);
for (const file of [
  '/app.js',
  '/style.css',
  '/style.woff2',
  '/concert.webp',
  '/push.js',
]) {
  assert((await (await call(file)).arrayBuffer()).byteLength > 0, file);
}
const content = await (await call('/THIRD_PARTY_NOTICES.md')).text();
assert.equal(hash('sha256', content), notices);
for (const section of [
  '# Seerr',
  '# Inter',
  '# Heroicons',
  '# React',
  '# Server notification libraries',
])
  assert(content.includes(section));
await call('/api/v1/holds', 401);
const session = '/api/v1/session';
assert.deepEqual(await (await call(session)).json(), {
  setup: mode === 'signup',
});
const headers = { origin, 'Content-Type': 'application/json' };
const claim = {
  method: 'POST',
  headers,
  body: JSON.stringify({ username: 'image-admin', password }),
};
if (mode === 'signup')
  await call('/api/v1/signup', 403, {
    ...claim,
    headers: { ...headers, 'X-Forwarded-For': '127.0.0.1' },
  });
const login = await call('/api/v1/' + mode, 200, claim);
const cookie = login.headers.get('set-cookie')?.split(';')[0];
assert(cookie && login.headers.get('set-cookie')?.includes('HttpOnly'));
const identity = await (
  await call(session, 200, { headers: { cookie } })
).json();
assert.equal(identity.user.role, 'admin');
assert.equal(identity.user.username, 'image-admin');
assert(identity.csrf);
await call('/api/v1/jobs', 200, { headers: { cookie } });
await call('/api/v1/signup', 400, claim);
const logout = { method: 'POST', headers: { ...headers, cookie }, body: '{}' };
await call('/api/v1/logout', 403, logout);
await call('/api/v1/logout', 200, {
  ...logout,
  headers: { ...logout.headers, 'X-CSRF-Token': identity.csrf },
});
await call('/api/v1/jobs', 401, { headers: { cookie } });
console.log('passed:' + mode);
