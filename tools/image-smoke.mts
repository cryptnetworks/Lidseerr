// Host-side acceptance check. Never pull an image, publish a port or use host data.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { hash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';

const [image, platform, ...extra] = process.argv.slice(2);
if (
  !image ||
  image.startsWith('-') ||
  !['linux/amd64', 'linux/arm64'].includes(platform) ||
  extra.length
)
  throw Error(
    'Usage: node tools/image-smoke.mts LOCAL_IMAGE linux/amd64|linux/arm64',
  );
function docker(args: string[], input?: string) {
  return execFileSync('docker', args, {
    input,
    timeout: 120000,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'inherit'],
  }).trim();
}
const [info] = JSON.parse(docker(['image', 'inspect', image]));
assert.equal(info.Os + '/' + info.Architecture, platform);
assert.equal(info.Config.User, '65532:65532');
assert.equal(info.Config.WorkingDir, '/app');
assert.deepEqual(info.Config.Cmd, ['node', 'server/server.mts']);
assert.equal(info.Config.Healthcheck?.Test[0], 'CMD');
const id: string = info.Id;
assert.match(id, /^sha256:[0-9a-f]{64}$/);
const arch = platform === 'linux/amd64' ? 'x64' : 'arm64';
const tools = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const notices = hash(
  'sha256',
  readFileSync(tools('../public/THIRD_PARTY_NOTICES.md')),
);
const password = randomBytes(32).toString('base64url');
// Pass the ephemeral credential on stdin. Never place it in process arguments,
// the container configuration, a workflow log or persistent storage.
const probe =
  'process.env.SMOKE_PASSWORD=' +
  JSON.stringify(password) +
  ';\n' +
  readFileSync(tools('image-smoke-probe.mts'), 'utf8');
const isolation = [
  '--pull=never',
  '--platform',
  platform,
  '--network',
  'none',
  '--read-only',
  '--tmpfs',
  '/tmp:rw,noexec,nosuid,nodev,size=128m,mode=0700,uid=65532,gid=65532',
  '--cap-drop=ALL',
  '--security-opt=no-new-privileges',
  '--pids-limit=128',
  '--cpus=2',
  '--memory=1g',
];
const volume = 'lidseerr-smoke-' + randomUUID();
const data = ['--mount', 'type=volume,source=' + volume + ',target=/data'];
function run(...args: string[]) {
  return docker(['run', '--rm', ...isolation, ...args]);
}
async function check(mode: 'signup' | 'login') {
  const container = docker([
    'run',
    '--detach',
    '--init',
    ...isolation,
    ...data,
    id,
  ]);
  try {
    const until = Date.now() + 90000;
    for (;;) {
      const state = JSON.parse(
        docker(['inspect', '--format', '{{json .State}}', container]),
      );
      assert(state.Running, 'Candidate stopped unexpectedly.');
      if (state.Health?.Status === 'healthy') break;
      assert(Date.now() < until, 'Readiness deadline exceeded.');
      await wait(1000);
    }
    const report = docker(
      [
        'exec',
        '-i',
        container,
        'node',
        '--input-type=module-typescript',
        '-',
        mode,
        arch,
        notices,
      ],
      probe,
    );
    assert.equal(report, 'passed:' + mode);
    docker(['stop', '--time', '15', container]);
  } finally {
    docker(['rm', '--force', container]);
  }
}

assert.equal(docker(['volume', 'create', volume]), volume);
try {
  const init = run(...data, id, 'node', 'server/database.mts');
  assert.match(init, /Database initialized/);
  await check('signup');
  // A new container on the same volume must authenticate the previous admin.
  await check('login');
  const drill = JSON.parse(
    run(
      ...['restore-drill.mts', 'schema-fixture.mts'].flatMap((name) => [
        '--mount',
        'type=bind,source=' +
          tools(name) +
          ',target=/app/tools/' +
          name +
          ',readonly',
      ]),
      id,
      'node',
      'tools/restore-drill.mts',
    ),
  );
  assert.deepEqual(drill, {
    event: 'restore_drill_passed',
    platform: 'linux',
    arch,
    schema: 10,
    submissions: 0,
  });
  console.log(
    JSON.stringify({
      event: 'image_smoke_passed',
      platform,
      imageId: id,
      noticesSha256: notices,
      drill,
    }),
  );
} finally {
  docker(['volume', 'rm', volume]);
}
