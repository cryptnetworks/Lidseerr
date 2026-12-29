import { DatabaseSync } from 'node:sqlite';
import { lstatSync } from 'node:fs';
import { dbPath } from './database.mts';

// Hold an OS-backed SQLite lock for the lifetime of the app or recovery command.
// A stale PID file cannot block startup after a crash.
export function acquireLock(path = dbPath) {
  const file = lstatSync(path, { throwIfNoEntry: false });
  if (!file)
    throw Error('No application database. Run pnpm init-db explicitly.');
  if (!file.isFile() || file.nlink !== 1)
    throw Error('Expected a local database file.');
  const lockPath = path + '.lock';
  const prior = lstatSync(lockPath, { throwIfNoEntry: false });
  if (prior && (!prior.isFile() || prior.nlink !== 1))
    throw Error('Invalid application lock.');
  const lock = new DatabaseSync(lockPath);
  try {
    lock.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE');
  } catch {
    lock.close();
    throw Error('Stop the running application or recovery command first.');
  }
  return () => lock.close();
}
