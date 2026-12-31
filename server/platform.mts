import type { DatabaseSync } from 'node:sqlite';
import type { Player } from '../shared/library-sync.mts';
import type { PlatformStatus } from '../shared/platform.mts';

export function createPlatform(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE playback_platform (
      id INTEGER PRIMARY KEY CHECK(id=1),
      source TEXT NOT NULL CHECK(source IN ('','Plex','Jellyfin','Navidrome')),
      revision INTEGER NOT NULL CHECK(revision>=0),
      conflict INTEGER NOT NULL CHECK(conflict IN (0,1) AND (source='' OR conflict=0))
    ) STRICT;
    INSERT INTO playback_platform VALUES(1,'',0,0);
  `);
}

export function platformStatus(db: DatabaseSync): PlatformStatus {
  const row = db
    .prepare(
      'SELECT source,revision,conflict FROM playback_platform WHERE id=1',
    )
    .get()!;
  return {
    source: row.source as PlatformStatus['source'],
    revision: Number(row.revision),
    conflict: !!row.conflict,
  };
}

export function activePlatform(db: DatabaseSync) {
  return platformStatus(db).source;
}

// Account for runtime-pinned sections as well as persisted selections. A
// previous explicit disconnect must never silently activate another source.
export function adoptPlatform(db: DatabaseSync, ready: Player[]) {
  // An old connection may temporarily lack credentials on this host. Do not
  // let that absence break a tie between two previously selected libraries.
  const saved = db
    .prepare("SELECT source FROM connections WHERE source!='Lidarr'")
    .all();
  const conflict =
    new Set([...ready, ...saved.map((row) => row.source)]).size > 1;
  if (!ready.length && !conflict) return;
  db.prepare(
    `UPDATE playback_platform SET source=?,conflict=?,revision=1 WHERE id=1 AND revision=0`,
  ).run(conflict ? '' : ready[0], Number(conflict));
}

// Call inside the same transaction as the verified connection save. A new
// endpoint or credential for the same provider also invalidates pending claims.
export function setPlatform(db: DatabaseSync, source: Player | '') {
  db.prepare(
    'UPDATE playback_platform SET source=?,revision=revision+1,conflict=0 WHERE id=1',
  ).run(source);
  db.prepare(
    `UPDATE preferences SET defaultSource='',revision=revision+1 WHERE defaultSource NOT IN ('','Lidarr',?)`,
  ).run(source);
  db.exec('DELETE FROM library_sync');
}
