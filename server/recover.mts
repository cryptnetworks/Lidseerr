import { DatabaseSync } from 'node:sqlite';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { lstatSync } from 'node:fs';
import { dbPath } from './database.mts';
import { hashPassword } from './auth.mts';
import { acquireLock } from './lock.mts';

async function hiddenPassword() {
  if (!process.stdin.isTTY || !process.stderr.isTTY)
    throw Error('Local terminal required.');
  // readline controls terminal raw mode. Discard every echoed character.
  const silent = new Writable({
    write(_chunk, _encoding, done) {
      done();
    },
  });
  const reader = createInterface({
    input: process.stdin,
    output: silent,
    terminal: true,
    historySize: 0,
  });
  const abort = new AbortController();
  reader.once('SIGINT', () => abort.abort());
  reader.once('close', () => abort.abort());
  try {
    process.stderr.write('New administrator password (15–256 characters): ');
    const first = await reader.question('', { signal: abort.signal });
    process.stderr.write('\nConfirm password: ');
    const second = await reader.question('', { signal: abort.signal });
    if (first !== second) throw Error('Passwords did not match.');
    return first;
  } finally {
    reader.close();
    process.stderr.write('\n');
  }
}

export async function recoverAdministrator(
  path: string,
  username: string,
  prompt: () => Promise<string>,
) {
  const file = lstatSync(path);
  if (file.uid !== process.getuid?.() || file.mode & 0o077)
    throw Error('Owner-only database required.');
  const release = acquireLock(path);
  try {
    const db = new DatabaseSync(path);
    try {
      // Avoid migrations during recovery. The main database must also be idle.
      db.exec(
        'PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE',
      );
      if (
        db.prepare('PRAGMA user_version').get()?.user_version !== 8 ||
        db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok' ||
        db.prepare('PRAGMA foreign_key_check').get()
      )
        throw Error('Unsupported or damaged database.');
      const user = db
        .prepare(
          "SELECT id FROM users WHERE username=? AND enabled=1 AND role='admin'",
        )
        .get(username);
      if (!user) throw Error('Enabled administrator required.');
      const password = await hashPassword(await prompt());
      db.prepare('UPDATE users SET password=? WHERE id=?').run(
        password,
        user.id,
      );
      db.exec(`DELETE FROM sessions;
        DELETE FROM invitations;
        UPDATE notification_settings SET webhook=NULL;
        UPDATE channels SET enabled=0,revision=revision+1;
        UPDATE channel_delivery SET state='cancelled' WHERE state='queued';
        UPDATE channel_delivery SET state='uncertain' WHERE state='sending';
        UPDATE push_subscriptions SET active=0;
        UPDATE discord_delivery SET state='cancelled' WHERE state='queued';
        UPDATE discord_delivery SET state='uncertain' WHERE state='sending';
        INSERT INTO request_history(requestId,time,action)
        SELECT id,unixepoch()*1000,'review' FROM requests WHERE processing='queued';
        UPDATE requests SET processing='review' WHERE processing='queued';
        UPDATE jobs SET state='review',lease=NULL,expires=NULL
          WHERE kind<>'maintenance' AND state IN ('queued','leased');`);
      db.prepare(
        "INSERT INTO events VALUES(?,?,'local-operator','administrator-recovery','success')",
      ).run(String(user.id), Date.now());
      db.exec('COMMIT');
    } finally {
      // Closing the connection rolls back any incomplete recovery transaction.
      db.close();
    }
  } finally {
    release();
  }
}

if (import.meta.main) {
  process.umask(0o077);
  if (
    process.argv.length !== 3 ||
    !/^[a-zA-Z0-9_.-]{3,40}$/.test(process.argv[2]) ||
    !process.stdin.isTTY ||
    !process.stderr.isTTY
  ) {
    console.error(
      'Run node server/recover.mts <administrator> in a local terminal.',
    );
    process.exitCode = 1;
  } else {
    try {
      await recoverAdministrator(dbPath, process.argv[2], hiddenPassword);
      console.error(
        'Password updated. Sessions and invitations revoked. Review outstanding work before resuming.',
      );
    } catch {
      console.error(
        'Recovery failed. Stop the server and verify the data directory, administrator and matching password entries.',
      );
      process.exitCode = 1;
    }
  }
}
