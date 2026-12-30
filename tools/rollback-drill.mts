import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

function docker(...args: string[]) {
  return execFileSync('docker', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 180000,
  }).trim();
}

function run() {
  const [, , previous, current, platform] = process.argv;
  assert.equal(process.argv.length, 5);
  for (const image of [previous, current])
    assert(/^[a-z0-9][a-zA-Z0-9._:/-]*(?:@sha256:[a-f0-9]{64})?$/.test(image));
  assert(['linux/amd64', 'linux/arm64'].includes(platform));
  const [prior, candidate] = [previous, current].map((image) => {
    const [info] = JSON.parse(docker('image', 'inspect', image));
    assert.equal(info.Os + '/' + info.Architecture, platform);
    assert.equal(info.Config.User, '65532:65532');
    assert.equal(info.Config.WorkingDir, '/app');
    assert.match(info.Id, /^sha256:[a-f0-9]{64}$/);
    return String(info.Id);
  });
  assert.notEqual(prior, candidate);
  const arch = platform === 'linux/amd64' ? 'x64' : 'arm64';
  const nonce = randomBytes(16).toString('hex');
  const volumes: string[] = [];
  function allocate() {
    const id = docker(
      'volume',
      'create',
      '--label',
      'lidseerr.disposable=rollback',
    );
    assert(/^[a-f0-9]{64}$/.test(id));
    volumes.push(id);
    return id;
  }
  try {
    const database = allocate(),
      vault = allocate();
    for (const phase of [
      'seed',
      'fail',
      'rollback',
      'upgrade',
      'backup',
      'restore',
    ]) {
      const mount = (volume: string, destination: string) => [
        '--mount',
        'type=volume,src=' +
          volume +
          ',dst=' +
          destination +
          (phase === 'seed' || phase === 'backup' ? '' : ',readonly'),
      ];
      const storage =
        phase === 'backup' || phase === 'restore'
          ? [...mount(database, '/archive'), ...mount(vault, '/data')]
          : mount(database, '/data');
      at = phase;
      const image =
        phase === 'seed' || phase === 'rollback' ? prior : candidate;
      const scripts = ['restore-drill.mts', 'rollback-phase.mts'].flatMap(
        (name) => [
          '--mount',
          'type=bind,src=' +
            join(import.meta.dirname, name) +
            ',dst=/app/tools/' +
            name +
            ',readonly',
        ],
      );
      const result = docker(
        'run',
        '--rm',
        '--pull=never',
        '--network=none',
        '--read-only',
        '--no-healthcheck',
        '--platform',
        platform,
        '--user',
        '65532:65532',
        '--cap-drop=ALL',
        '--security-opt=no-new-privileges',
        '--pids-limit=128',
        '--cpus=2',
        '--memory=1g',
        '--tmpfs',
        '/tmp:rw,noexec,nosuid,nodev,size=128m,mode=0700,uid=65532,gid=65532',
        ...storage,
        ...scripts,
        '--entrypoint=node',
        image,
        'tools/rollback-phase.mts',
        phase,
        nonce,
      );
      assert.deepEqual(JSON.parse(result), { phase, arch, ok: true });
    }
  } finally {
    if (volumes.length) docker('volume', 'rm', ...volumes);
  }
  console.log(
    JSON.stringify({
      event: 'rollback_drill_passed',
      platform,
      prior,
      candidate,
      previousSchema: 7,
      schema: 11,
      submissions: 0,
    }),
  );
}
let at = 'setup';
try {
  run();
} catch {
  console.error(JSON.stringify({ event: 'rollback_drill_failed', phase: at }));
  process.exitCode = 1;
}
