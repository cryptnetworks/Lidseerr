import { DatabaseSync, backup } from 'node:sqlite';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { randomBytes, createHash } from 'node:crypto';

export const dataDir = resolve(
  process.env.LIDSEERR_DATA || join(homedir(), '.lidseerr'),
);
export const dbPath = join(dataDir, 'lidseerr.sqlite');
export const token = () => randomBytes(32).toString('base64url');
export const digest = (value: string) =>
  createHash('sha256').update(value).digest('hex');

export function transaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function migrate(db: DatabaseSync, setupCode?: string) {
  db.exec(
    'PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF;',
  );
  transaction(db, () => {
    const version = db.prepare('PRAGMA user_version').get()?.user_version;
    if (version === 1) return;
    if (version !== 0 || !setupCode)
      throw Error('Unsupported or uninitialized database');
    db.exec(`
 CREATE TABLE users(id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL COLLATE NOCASE, password TEXT NOT NULL,
 role TEXT NOT NULL CHECK(role IN ('listener','moderator','admin')), enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)));
 CREATE TABLE sessions(hash TEXT PRIMARY KEY, userId INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 created INTEGER NOT NULL, active INTEGER NOT NULL);
 CREATE INDEX sessions_user ON sessions(userId);
 CREATE TABLE invitations(id INTEGER PRIMARY KEY AUTOINCREMENT,hash TEXT UNIQUE NOT NULL, expires INTEGER NOT NULL,issuer INTEGER REFERENCES users(id));
 CREATE UNIQUE INDEX one_setup ON invitations((1)) WHERE issuer IS NULL;
 CREATE TABLE IF NOT EXISTS holds(scope TEXT,fingerprint TEXT,key TEXT UNIQUE,data TEXT,PRIMARY KEY(scope,fingerprint));
 CREATE TABLE IF NOT EXISTS events(key TEXT,time INTEGER,actor TEXT,action TEXT,outcome TEXT);
 CREATE INDEX events_time ON events(time);
 PRAGMA user_version=1;`);
    db.prepare('INSERT INTO invitations(hash,expires) VALUES(?,?)').run(
      digest(setupCode),
      Date.now() + 86400000,
    );
  });
}
export function initialized(db: DatabaseSync) {
  return !!db.prepare('SELECT 1 FROM users LIMIT 1').get();
}
export function openDatabase() {
  if (!existsSync(dbPath))
    throw Error('No application database. Run pnpm init-db explicitly.');
  const db = new DatabaseSync(dbPath);
  migrate(db);
  if (
    !initialized(db) &&
    !db.prepare('SELECT 1 FROM invitations WHERE issuer IS NULL').get()
  )
    throw Error('Invalid initialization state');
  return db;
}
if (import.meta.main) {
  process.umask(0o077);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const code = token();
  if (process.argv[2] === '--renew') {
    const db = openDatabase();
    transaction(db, () => {
      if (initialized(db)) throw Error('Setup is permanently closed');
      db.prepare(
        'UPDATE invitations SET hash=?,expires=? WHERE issuer IS NULL',
      ).run(digest(code), Date.now() + 86400000);
    });
    db.close();
  } else {
    if (existsSync(dbPath)) throw Error('Database already exists');
    const source = process.argv[2];
    if (source) {
      const prior = new DatabaseSync(source, { readOnly: true });
      if (
        prior.prepare('PRAGMA user_version').get()?.user_version !== 0 ||
        prior
          .prepare(
            "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name",
          )
          .all()
          .map((x) => x.name)
          .join(',') !== 'events,holds'
      )
        throw Error('Expected the original Import Assistance database');
      await backup(prior, dbPath);
      prior.close();
    }
    const db = new DatabaseSync(dbPath);
    migrate(db, code);
    db.close();
  }
  const file = join(dataDir, 'setup-code');
  writeFileSync(file, code + '\n', { mode: 0o600 });
  console.log('One-time setup code file', file);
}
