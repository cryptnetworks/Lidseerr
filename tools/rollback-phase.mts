// Mounted read-only into both images. Only a synthetic snapshot crosses containers.
import assert from 'node:assert/strict';
import { backup, DatabaseSync } from 'node:sqlite';
import {
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate, token } from '../server/database.mts';
import { recoverAdministrator } from '../server/recover.mts';
import { application } from '../server/server.mts';
import {
  cleanRestore,
  prepareSnapshot,
  failedUpgrade,
  resume,
  seed,
  verify,
} from './restore-drill.mts';

export async function rollbackPhase(
  phase: string,
  archive: string,
  vault?: string,
) {
  const work = mkdtempSync(join(tmpdir(), 'lidseerr-phase-'));
  const local = join(work, 'lidseerr.sqlite');
  const snapshot = join(archive, 'before.sqlite');
  try {
    if (phase === 'backup' || phase === 'restore') {
      assert(vault);
      if (phase === 'backup') await prepareSnapshot(work, archive, vault);
      else assert.equal(await cleanRestore(work, archive, vault), 0);
      return;
    }
    assert(['seed', 'fail', 'rollback', 'upgrade'].includes(phase));
    if (phase === 'seed') mkdirSync(archive, { mode: 0o700 });
    else copyFileSync(snapshot, local, constants.COPYFILE_EXCL);
    const db = new DatabaseSync(local);
    const schema = phase === 'upgrade' ? 10 : 7;
    try {
      if (phase === 'seed') {
        migrate(db, true);
        await seed(db);
        verify(db, 7);
        await backup(db, snapshot);
        return;
      }
      verify(db, 7);
      if (phase === 'fail') return failedUpgrade(db);
      migrate(db);
      verify(db, schema);
    } finally {
      db.close();
    }
    const password = token();
    await recoverAdministrator(local, 'drill-admin', async () => password);
    const restored = new DatabaseSync(local);
    try {
      migrate(restored);
      await resume(restored, schema, password);
      const app = await application(restored, 'http://127.0.0.1:5056');
      try {
        for (const url of ['/health', '/ready']) {
          const reply = await app.inject({
            url,
            headers: { host: '127.0.0.1:5056' },
          });
          assert.equal(reply.statusCode, 200);
        }
      } finally {
        await app.close();
      }
    } finally {
      restored.close();
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  process.umask(0o077);
  try {
    const [, , phase, nonce] = process.argv;
    assert.equal(process.platform, 'linux');
    assert.equal(process.getuid?.(), 65532);
    assert.equal(process.env.LIDSEERR_DATA, '/data');
    assert(
      lstatSync('/data').isDirectory() && !existsSync('/data/lidseerr.sqlite'),
    );
    assert(/^[0-9a-f]{32}$/.test(nonce));
    const data = join('/data', nonce);
    if (phase === 'backup' || phase === 'restore')
      await rollbackPhase(phase, join('/archive', nonce), data);
    else await rollbackPhase(phase, data);
    console.log(JSON.stringify({ phase, arch: process.arch, ok: true }));
  } catch {
    console.error('The isolated rollback phase failed.');
    process.exitCode = 1;
  }
}
