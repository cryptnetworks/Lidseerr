import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  Worker,
  isMainThread,
  parentPort,
  workerData,
} from 'node:worker_threads';
import { once } from 'node:events';
import { migrate, transaction } from './database.mts';

const releaseGroup = '364c43c6-71d5-4c45-b33d-711c5eab6ec3';
const create =
  'INSERT INTO requests(releaseGroup,snapshotId,owner,created) VALUES(?,1,?,42)';
const follow = 'INSERT INTO followers VALUES(1,1,42)';

if (!isMainThread) {
  const db = new DatabaseSync(workerData.file);
  migrate(db);
  parentPort!.on('message', () => {
    try {
      transaction(db, () => {
        db.prepare(create).run(workerData.group, workerData.owner);
        db.exec(follow);
      });
      parentPort!.postMessage('created');
    } catch (error) {
      parentPort!.postMessage((error as Error).message);
    } finally {
      db.close();
      parentPort!.close();
    }
  });
  parentPort!.postMessage('ready');
} else {
  test('simultaneous writers cannot duplicate active release groups or followers', async (t) => {
    const temp = mkdtempSync(join(tmpdir(), 'lidseerr-requests-'));
    const file = join(temp, 'app.sqlite');
    const db = new DatabaseSync(file);
    migrate(db, 'bootstrap');
    db.exec(
      "INSERT INTO users VALUES(1,'first','hash','listener',1),(2,'second','hash','listener',1)",
    );
    db.prepare(
      "INSERT INTO album_snapshots VALUES(1,?,'1ee54860-a957-4a2a-9a5f-f30d407ecb9c',42,'Sample','Album',1)",
    ).run(releaseGroup);
    const clients = [releaseGroup, releaseGroup.toUpperCase()].map(
      (group, i) =>
        new Worker(import.meta.filename, {
          workerData: { group, file, owner: i + 1 },
        }),
    );
    t.after(async () => {
      await Promise.all(clients.map((c) => c.terminate()));
      db.close();
      rmSync(temp, { recursive: true, force: true });
    });
    await Promise.all(clients.map((c) => once(c, 'message')));
    const results = clients.map((c) => once(c, 'message'));
    clients.forEach((c) => c.postMessage('go'));
    const messages = (await Promise.all(results)).flat().sort();
    assert.deepEqual(messages, [
      'UNIQUE constraint failed: requests.releaseGroup',
      'created',
    ]);
    assert.throws(() => db.exec(follow), /UNIQUE/);
    db.exec("UPDATE requests SET decision='approved', processing='review'");
    assert.throws(() => db.prepare(create).run(releaseGroup, 1), /UNIQUE/);
    db.exec("UPDATE requests SET processing='finished'");
    db.prepare(create).run(releaseGroup, 2);
    db.exec("UPDATE requests SET decision='withdrawn' WHERE id=2");
    db.prepare(create).run(releaseGroup, 1);
    assert.throws(() => db.prepare(create).run('other', 1), /FOREIGN KEY/);
    assert.equal(db.prepare('SELECT count(*) AS n FROM requests').get()?.n, 3);
  });
}
