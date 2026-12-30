import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import {
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { claimAdministrator, hashPassword, validateUsername } from './auth.mts';
import {
  currentSchema,
  dbPath,
  firstAdminPending,
  migrate,
  transaction,
} from './database.mts';
import { acquireLock } from './lock.mts';
import { hiddenPassword } from './terminal.mts';

type Prompt = () => Promise<string>;

async function claim(
  path: string,
  username: string,
  prompt: Prompt,
  fresh: boolean,
) {
  const db = new DatabaseSync(path);
  try {
    if (fresh) migrate(db, true);
    else {
      // Never upgrade a database or reopen a closed first-account flag here.
      db.exec(
        'PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT',
      );
      if (
        db.prepare('PRAGMA user_version').get()?.user_version !==
          currentSchema ||
        db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok' ||
        db.prepare('PRAGMA foreign_key_check').get()
      )
        throw Error('Unsupported or damaged database.');
    }
    if (!firstAdminPending(db)) throw Error('First-account setup is closed.');
    const stored = await hashPassword(await prompt());
    transaction(db, () => claimAdministrator(db, username, stored));
  } finally {
    db.close();
  }
}

export async function bootstrapAdministrator(
  path: string,
  username: string,
  prompt: Prompt,
) {
  validateUsername(username);
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const parent = lstatSync(dir);
  if (
    !parent.isDirectory() ||
    parent.uid !== process.getuid?.() ||
    parent.mode & 0o077
  )
    throw Error('Private data directory required.');
  const file = lstatSync(path, { throwIfNoEntry: false });
  if (file) {
    if (
      !file.isFile() ||
      file.nlink !== 1 ||
      file.uid !== parent.uid ||
      file.mode & 0o077
    )
      throw Error('Private database required.');
    const release = acquireLock(path);
    try {
      await claim(path, username, prompt, false);
    } finally {
      release();
    }
    return;
  }
  for (const suffix of ['-wal', '-shm', '-journal', '.lock'])
    if (lstatSync(path + suffix, { throwIfNoEntry: false }))
      throw Error('Incomplete database.');
  // Publish a closed, fully claimed database in one no-overwrite operation.
  // Interruption or a competing initializer cannot expose a pending installation.
  const staging = mkdtempSync(join(dir, '.bootstrap-'));
  try {
    const staged = join(staging, 'lidseerr.sqlite');
    writeFileSync(staged, '', { flag: 'wx', mode: 0o600 });
    await claim(staged, username, prompt, true);
    if (lstatSync(staged + '-wal', { throwIfNoEntry: false }))
      throw Error('Incomplete checkpoint.');
    linkSync(staged, path);
  } finally {
    rmSync(staging, { force: true, recursive: true });
  }
}

if (import.meta.main) {
  process.umask(0o077);
  if (
    process.argv.length !== 3 ||
    !process.stdin.isTTY ||
    !process.stderr.isTTY
  ) {
    console.error(
      'Run node server/bootstrap.mts <administrator> in a local terminal.',
    );
    process.exitCode = 1;
  } else {
    try {
      await bootstrapAdministrator(dbPath, process.argv[2], hiddenPassword);
      console.error('Administrator created. Start Lidseerr and sign in.');
    } catch {
      console.error(
        'Setup failed. Stop Lidseerr and check the private data directory, first-account status and password entries.',
      );
      process.exitCode = 1;
    }
  }
}
