import { createMetadataTables } from './metadata.mts';
import { createChannelTables } from './channels.mts';
import { createPreferenceTables } from './preferences.mts';
import { createMemberPolicyTables } from './member-policy.mts';
import { createNotificationTables } from './notifications.mts';
import { DatabaseSync, backup } from 'node:sqlite';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { existsSync, mkdirSync } from 'node:fs';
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

function createAccounts(db: DatabaseSync) {
  db.exec(`
 CREATE TABLE users(id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL COLLATE NOCASE, password TEXT NOT NULL,
 role TEXT NOT NULL CHECK(role IN ('listener','moderator','admin')), enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)));
 CREATE TABLE sessions(hash TEXT PRIMARY KEY, userId INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 created INTEGER NOT NULL, active INTEGER NOT NULL);
 CREATE INDEX sessions_user ON sessions(userId);
 CREATE TABLE invitations(id INTEGER PRIMARY KEY AUTOINCREMENT,hash TEXT UNIQUE NOT NULL, expires INTEGER NOT NULL,issuer INTEGER REFERENCES users(id));
 CREATE TABLE IF NOT EXISTS holds(scope TEXT,fingerprint TEXT,key TEXT UNIQUE,data TEXT,PRIMARY KEY(scope,fingerprint));
 CREATE TABLE IF NOT EXISTS events(key TEXT,time INTEGER,actor TEXT,action TEXT,outcome TEXT);
 CREATE INDEX events_time ON events(time);
 PRAGMA user_version=1;`);
}

function createRequestStorage(db: DatabaseSync) {
  const mbid = (
    field: 'releaseGroup' | 'artistMbid',
  ) => `TEXT NOT NULL COLLATE NOCASE CHECK(
    length(CAST(${field} AS BLOB))=36 AND length(replace(${field},'-',''))=32
    AND ${field} GLOB '????????-????-????-????-????????????'
    AND ${field} NOT GLOB '*[^0-9a-fA-F-]*')`;
  db.exec(`
    CREATE TABLE settings(
      id INTEGER PRIMARY KEY CHECK(id=1),
      revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
      weeklyLimit INTEGER CHECK(weeklyLimit>=0),
      rootFolderId INTEGER CHECK(rootFolderId>0),
      qualityProfileId INTEGER CHECK(qualityProfileId>0),
      metadataProfileId INTEGER CHECK(metadataProfileId>0)
    ) STRICT;
    INSERT INTO settings(id) VALUES(1);

    CREATE TABLE album_snapshots(
      id INTEGER PRIMARY KEY,
      releaseGroup ${mbid('releaseGroup')},
      artistMbid ${mbid('artistMbid')},
      lidarrAlbumId INTEGER CHECK(lidarrAlbumId>0),
      artist TEXT NOT NULL, title TEXT NOT NULL, observed INTEGER NOT NULL,
      UNIQUE(id,releaseGroup)
    ) STRICT;
    CREATE TABLE requests(
      id INTEGER PRIMARY KEY,
      releaseGroup TEXT NOT NULL COLLATE NOCASE,
      snapshotId INTEGER NOT NULL,
      owner INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created INTEGER NOT NULL,
      decision TEXT NOT NULL DEFAULT 'pending'
        CHECK(decision IN ('pending','approved','declined','withdrawn')),
      processing TEXT CHECK(processing IN ('queued','submitted','waiting','review','finished')),
      CHECK(processing IS NULL OR decision='approved'),
      FOREIGN KEY(snapshotId,releaseGroup) REFERENCES album_snapshots(id,releaseGroup)
    ) STRICT;
    CREATE UNIQUE INDEX active_release_group ON requests(releaseGroup)
      WHERE decision IN ('pending','approved') AND processing IS NOT 'finished';
    CREATE INDEX requests_quota ON requests(owner,created);
    CREATE TABLE followers(
      requestId INTEGER NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
      userId INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created INTEGER NOT NULL, PRIMARY KEY(requestId,userId)
    ) STRICT;

    CREATE TABLE jobs(
      id INTEGER PRIMARY KEY,
      kind TEXT NOT NULL CHECK(kind IN ('maintenance','submit','reconcile','notify')),
      requestId INTEGER REFERENCES requests(id),
      generation INTEGER NOT NULL CHECK(generation>=0),
      operationKey TEXT GENERATED ALWAYS AS
        (kind||':'||coalesce(requestId,0)||':'||generation) STORED UNIQUE,
      state TEXT NOT NULL DEFAULT 'queued'
        CHECK(state IN ('queued','leased','complete','failed','review')),
      attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 5),
      due INTEGER NOT NULL,
      lease TEXT,
      expires INTEGER,
      CHECK((kind='maintenance')=(requestId IS NULL)),
      CHECK(state<>'queued' OR attempts<5),
      CHECK((state='leased')=(lease IS NOT NULL) AND (state='leased')=(expires IS NOT NULL))
    ) STRICT;
    CREATE INDEX jobs_pending ON jobs(state,due);
    CREATE INDEX jobs_expiration ON jobs(expires) WHERE state='leased';
    PRAGMA user_version=2;
  `);
}

function createAdministration(db: DatabaseSync) {
  createMemberPolicyTables(db);
  db.exec(`
    CREATE TABLE service_health(
      source TEXT PRIMARY KEY CHECK(source IN ('Lidarr','Plex','Jellyfin','Navidrome')),
      scope TEXT NOT NULL,
      slot TEXT NOT NULL DEFAULT 'A' CHECK(slot IN ('A','B')),
      version TEXT,
      checked INTEGER NOT NULL,
      healthy INTEGER NOT NULL CHECK(healthy IN (0,1))
    ) STRICT;
    PRAGMA user_version=6;
  `);
}

function createManagedConnections(db: DatabaseSync) {
  createMetadataTables(db);
  createChannelTables(db);
  createPreferenceTables(db);
  db.exec(`
  CREATE TABLE push_key(id INTEGER PRIMARY KEY CHECK(id=1),credential TEXT NOT NULL) STRICT;
  CREATE TABLE push_subscriptions(userId INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,credential TEXT NOT NULL,active INTEGER NOT NULL CHECK(active IN (0,1))) STRICT;
  CREATE TRIGGER revoke_push AFTER UPDATE OF enabled,role ON users WHEN NEW.enabled=0 OR NEW.role<>'admin'
    BEGIN UPDATE push_subscriptions SET active=0 WHERE userId=OLD.id; END;
  `);
  db.exec(`
    CREATE TABLE disconnected_services(
      source TEXT PRIMARY KEY CHECK(source IN ('Lidarr','Plex','Jellyfin','Navidrome'))
    ) STRICT;
    CREATE TABLE managed_connections(
      source TEXT PRIMARY KEY CHECK(source IN ('Lidarr','Plex','Jellyfin','Navidrome')),
      url TEXT NOT NULL,
      allowHttp INTEGER NOT NULL CHECK(allowHttp IN (0,1)),
      credential TEXT NOT NULL UNIQUE CHECK(length(credential)=64 AND credential NOT GLOB '*[^a-f0-9]*')
    ) STRICT;
    PRAGMA user_version=8;
  `);
}

import { createMemberMail } from './member-schema.mts';
import { createJobControls } from './jobs.mts';
import { createProfiles } from './profile.mts';
import { createAccess } from './access.mts';
import { createLibrarySync } from './library-sync.mts';
import { createLists } from './lists.mts';
import { createRequestExtensions } from './request-extensions.mts';
import { createProvisioning } from './provision.mts';
import { createPlatform } from './platform.mts';
export const currentSchema = 11;
function upgradeEleven(db: DatabaseSync) {
  createPlatform(db);
  createProvisioning(db);
  db.exec('PRAGMA user_version=11');
}
function upgradeTen(db: DatabaseSync) {
  createAccess(db);
  createJobControls(db);
  createProfiles(db);
  createRequestExtensions(db);
  createLists(db);
  createMemberMail(db);
  createLibrarySync(db);
  upgradeEleven(db);
}

function upgradeSearchAndConnections(db: DatabaseSync) {
  db.exec(`ALTER TABLE metadata_settings ADD COLUMN search INTEGER NOT NULL DEFAULT 0 CHECK(search IN (0,1));
    ALTER TABLE managed_connections ADD COLUMN publicHost TEXT NOT NULL DEFAULT '' CHECK(publicHost='' OR allowHttp=0);
    PRAGMA user_version=9;`);
  upgradeTen(db);
}

export function migrate(db: DatabaseSync, initialize = false) {
  db.exec(
    'PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF;',
  );
  transaction(db, () => {
    const version = db.prepare('PRAGMA user_version').get()?.user_version;
    if (version === currentSchema) return;
    if (version === 10) return upgradeEleven(db);
    if (version === 9) return upgradeTen(db);
    if (version === 7) createManagedConnections(db);
    if (version === 7 || version === 8) return upgradeSearchAndConnections(db);
    if (
      typeof version !== 'number' ||
      version < 0 ||
      version > 6 ||
      (version === 0 && !initialize)
    )
      throw Error('Unsupported or uninitialized database');
    if (version === 0) createAccounts(db);
    if (version < 2) createRequestStorage(db);
    if (version < 3)
      db.exec(`
     ALTER TABLE settings ADD COLUMN setupComplete INTEGER NOT NULL DEFAULT 0 CHECK(setupComplete IN (0,1));
     CREATE TABLE connections(
      source TEXT PRIMARY KEY CHECK(source IN ('Lidarr','Plex','Jellyfin','Navidrome')),
      scope TEXT NOT NULL,
      version TEXT NOT NULL,
      library TEXT NOT NULL,
      summary TEXT NOT NULL,
      checked INTEGER NOT NULL,
      CHECK((source='Lidarr')=(library=''))
     ) STRICT;
     PRAGMA user_version=3;
    `);
    if (version < 4)
      db.exec(`
    CREATE TABLE request_context(
      requestId INTEGER PRIMARY KEY REFERENCES requests(id) ON DELETE CASCADE,
      scope TEXT NOT NULL, revision INTEGER NOT NULL,
      approvedBy INTEGER REFERENCES users(id) ON DELETE SET NULL,
      automatic INTEGER NOT NULL DEFAULT 0 CHECK(automatic IN (0,1)),
      reason TEXT NOT NULL DEFAULT '' CHECK(length(reason)<=240),
      type TEXT NOT NULL
    ) STRICT;
    CREATE TABLE request_history(
      requestId INTEGER NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
      time INTEGER NOT NULL, action TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '' CHECK(length(reason)<=240)
    ) STRICT;
    CREATE INDEX request_timeline ON request_history(requestId,time);
    CREATE TABLE auto_approval(
      userId INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE
    ) STRICT;
    CREATE TABLE submission_steps(
      requestId INTEGER NOT NULL REFERENCES requests(id),
      step TEXT NOT NULL CHECK(step IN ('artist','album/monitor','command')),
      started INTEGER NOT NULL, accepted INTEGER, albumId INTEGER, commandId INTEGER,
      PRIMARY KEY(requestId,step)
    ) STRICT;
    PRAGMA user_version=4;
    `);
    if (version < 5) {
      db.exec(`
    CREATE TABLE request_progress(
      requestId INTEGER PRIMARY KEY REFERENCES requests(id) ON DELETE CASCADE,
      attempted INTEGER NOT NULL,
      checked INTEGER,
      due INTEGER NOT NULL,
      failed INTEGER NOT NULL CHECK(failed IN (0,1)),
      state TEXT NOT NULL CHECK(state IN ('checking','searching','downloading','processing','waiting','review','hold','finished')),
      library TEXT NOT NULL CHECK(library IN ('unknown','missing','partial','imported')),
      covered INTEGER, expected INTEGER, albumId INTEGER,
      download TEXT,
      holdKey TEXT UNIQUE REFERENCES holds(key)
    ) STRICT;
    CREATE INDEX progress_due ON request_progress(due);
    `);
      createNotificationTables(db);
    }
    if (version < 6) createAdministration(db);
    // Empty storage alone never authorizes a new administrator. Only explicit
    // initialization or an outstanding legacy first-run record opens setup.
    db.exec(
      'ALTER TABLE settings ADD COLUMN adminPending INTEGER NOT NULL DEFAULT 0 CHECK(adminPending IN (0,1))',
    );
    db.prepare(
      `UPDATE settings SET adminPending=1 WHERE id=1 AND NOT EXISTS(SELECT 1 FROM users)
      AND (?=1 OR EXISTS(SELECT 1 FROM invitations WHERE issuer IS NULL))`,
    ).run(Number(version === 0));
    db.exec(`DELETE FROM invitations WHERE issuer IS NULL;
      DROP INDEX IF EXISTS one_setup;
      PRAGMA user_version=7;`);
    createManagedConnections(db);
    upgradeSearchAndConnections(db);
  });
}
export function firstAdminPending(db: DatabaseSync) {
  return !!db
    .prepare(
      'SELECT 1 FROM settings WHERE id=1 AND adminPending=1 AND NOT EXISTS(SELECT 1 FROM users)',
    )
    .get();
}
export function openDatabase() {
  if (!existsSync(dbPath))
    throw Error('No application database. Run pnpm init-db explicitly.');
  const db = new DatabaseSync(dbPath);
  migrate(db);
  if (
    !firstAdminPending(db) &&
    !db.prepare('SELECT 1 FROM users LIMIT 1').get()
  )
    throw Error('Invalid initialization state');
  return db;
}
if (import.meta.main) {
  process.umask(0o077);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  if (process.argv.length > 3 || process.argv[2]?.startsWith('-'))
    throw Error('Usage: pnpm init-db [original Import Assistance database]');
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
  migrate(db, true);
  db.close();
  console.log(
    'Database initialized. Start Lidseerr on loopback to create the first administrator.',
  );
}
