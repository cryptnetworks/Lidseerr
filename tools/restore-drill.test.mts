import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
  readFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'lidseerr-drill-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const original = join(root, 'lidseerr.sqlite');
  writeFileSync(original, 'untouched');
  function run(args: string[] = [], temp = root) {
    const result = spawnSync(
      process.execPath,
      [join(import.meta.dirname, 'restore-drill.mts'), ...args],
      {
        cwd: root,
        encoding: 'utf8',
        timeout: 30000,
        env: {
          LIDSEERR_DATA: root,
          TMPDIR: temp,
          LIDARR_SUBMISSION_URL: 'unused',
          DISCORD_WEBHOOK_FILE: original,
        },
      },
    );
    assert.deepEqual(readdirSync(root), ['lidseerr.sqlite']);
    assert.equal(readFileSync(original, 'utf8'), 'untouched');
    assert(!result.stderr.includes(root) && !result.stdout.includes(root));
    return result;
  }
  return { run, root };
}

test('restore rehearsal uses disposable storage, verifies recovery and never submits', (t) => {
  const { run } = fixture(t);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    event: 'restore_drill_passed',
    platform: process.platform,
    arch: process.arch,
    schema: 10,
    submissions: 0,
  });
});
test('restore CLI rejects paths and reports storage errors without leaking them', (t) => {
  const { run, root } = fixture(t);
  for (const [result, phase] of [
    [run([root]), 'arguments'],
    [run([], join(root, 'no-directory')), 'temporary_storage'],
  ] as const) {
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.deepEqual(JSON.parse(result.stderr), {
      event: 'restore_drill_failed',
      phase,
    });
  }
});

test('a key archive from a different snapshot is refused before recovery', async (t) => {
  const { prepareSnapshot, cleanRestore } = await import('./restore-drill.mts');
  const a = fixture(t).root,
    b = fixture(t).root;
  await prepareSnapshot(a, a, join(a, 'vault'));
  await prepareSnapshot(b, b, join(b, 'vault'));
  await assert.rejects(cleanRestore(a, a, join(b, 'vault')), {
    code: 'ERR_ASSERTION',
  });
  assert.deepEqual(readdirSync(join(a, 'clean')), []);
});
