import { queuePersonal } from './member-schema.mts';
import type { DatabaseSync } from 'node:sqlite';
import type { Music, Shelf } from '../shared/contracts.mts';
import { ApiError } from './auth.mts';
import { transaction } from './database.mts';

export function createLists(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE watchlist(
      id INTEGER PRIMARY KEY AUTOINCREMENT, userId INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      artistMbid TEXT NOT NULL, releaseGroup TEXT NOT NULL, name TEXT NOT NULL, title TEXT NOT NULL,
      created INTEGER NOT NULL, UNIQUE(userId,artistMbid,releaseGroup)
    ) STRICT;
    CREATE INDEX watch_artist ON watchlist(artistMbid,releaseGroup);
    CREATE TABLE watch_releases(
      id INTEGER PRIMARY KEY AUTOINCREMENT, watchId INTEGER NOT NULL REFERENCES watchlist(id) ON DELETE CASCADE,
      releaseGroup TEXT NOT NULL, title TEXT NOT NULL, released INTEGER NOT NULL,
      seen INTEGER NOT NULL DEFAULT 0 CHECK(seen IN (0,1)), UNIQUE(watchId,releaseGroup)
    ) STRICT;
    CREATE TABLE music_blocks(
      id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL CHECK(kind IN ('artist','group','tag')),
      target TEXT NOT NULL, label TEXT NOT NULL, reason TEXT NOT NULL,
      created INTEGER NOT NULL, expires INTEGER, UNIQUE(kind,target)
    ) STRICT;
    CREATE TABLE music_tags(
      kind TEXT NOT NULL CHECK(kind IN ('artist','group')), mbid TEXT NOT NULL, tag TEXT NOT NULL,
      PRIMARY KEY(kind,mbid,tag)
    ) STRICT;
    CREATE TABLE music_issues(
      id INTEGER PRIMARY KEY AUTOINCREMENT, userId INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      artistMbid TEXT NOT NULL, releaseGroup TEXT NOT NULL, name TEXT NOT NULL, title TEXT NOT NULL,
      category TEXT NOT NULL CHECK(category IN ('edition','tracks','tags','quality','playback')),
      message TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL,
      resolved INTEGER NOT NULL DEFAULT 0 CHECK(resolved IN (0,1)),
      revision INTEGER NOT NULL DEFAULT 1, staffRevision INTEGER NOT NULL DEFAULT 1,
      scope TEXT NOT NULL, holdKey TEXT
    ) STRICT;
    CREATE INDEX issue_owner ON music_issues(userId,updated);
    CREATE INDEX issue_activity ON music_issues(updated);
    CREATE UNIQUE INDEX issue_open ON music_issues(userId,artistMbid,releaseGroup,category) WHERE resolved=0;
    CREATE TABLE issue_comments(
      id INTEGER PRIMARY KEY AUTOINCREMENT, issueId INTEGER NOT NULL REFERENCES music_issues(id) ON DELETE CASCADE,
      userId INTEGER REFERENCES users(id) ON DELETE SET NULL,
      staff INTEGER NOT NULL CHECK(staff IN (0,1)), private INTEGER NOT NULL CHECK(private IN (0,1)),
      message TEXT NOT NULL, created INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
      CHECK(private=0 OR staff=1)
    ) STRICT;
    CREATE INDEX issue_thread ON issue_comments(issueId,id);
  `);
}

// Never turn paths, links, credentials or control characters into list entries.
export function label(raw: string | undefined, max = 180) {
  const value = raw?.normalize('NFKC').trim() ?? '';
  return value.length <= max &&
    !/[\p{C}\p{Zl}\p{Zp}<>\\]|\/\/|(?:^|\s)\/?(?:~?\/|[a-z]:\/)|[a-f0-9]{32}|(?:api[ _-]?key|password|secret|token)\s*[:=]/iu.test(
      value,
    )
    ? value
    : '';
}

export function memberText(raw: string, max: number) {
  const value = label(raw.replace(/\r?\n/g, ' '), max);
  return /[@=/]|\b(?:api[-_ ]?key|password|token|bearer|authorization|cookie|localhost)\b|[a-z0-9_-]{32}|(?:\d{1,3}\.){3}\d{1,3}|\w\.[a-z]{2,}\b/i.test(
    value,
  )
    ? ''
    : value;
}
export function tags(item: Music) {
  return [
    ...new Set(
      [...(item.genres ?? []), ...(item.secondaryTypes ?? [])]
        .map((t) => label(t, 64).toLowerCase())
        .filter(Boolean),
    ),
  ].slice(0, 16);
}

function valid(value: string | undefined) {
  return value &&
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value) &&
    /[1-9a-f]/i.test(value)
    ? value.toLowerCase()
    : '';
}

export function identity(item: Music) {
  return {
    artist: valid(item.kind === 'artist' ? item.mbid : item.artistMbid),
    group: item.kind === 'album' ? valid(item.mbid) : '',
  };
}

export function rememberTags(db: DatabaseSync, item: Music) {
  const { artist, group } = identity(item);
  const id = item.kind === 'artist' ? artist : group;
  const values = tags(item);
  if (!id || !values.length) return;
  const insert = db.prepare(
    'INSERT OR IGNORE INTO music_tags(kind,mbid,tag) VALUES(?,?,?)',
  );
  for (const tag of values)
    insert.run(item.kind === 'artist' ? 'artist' : 'group', id, tag);
}

// Keep the evidence of an observed tag even when an album snapshot or the
// next provider omits it. Removing a block releases every matching identity.
function restrictions(db: DatabaseSync) {
  const now = Date.now();
  const rules = db
    .prepare(
      'SELECT kind,target FROM music_blocks WHERE expires IS NULL OR expires>?',
    )
    .all(now);
  const targets = new Set(rules.map((row) => row.kind + ':' + row.target));
  const tagged = rules.some((row) => row.kind === 'tag')
    ? db.prepare(`
    SELECT 1 FROM music_tags t JOIN music_blocks b ON b.kind='tag' AND b.target=t.tag
    WHERE (b.expires IS NULL OR b.expires>?) AND
      ((t.kind='artist' AND t.mbid=?) OR (t.kind='group' AND t.mbid=?)) LIMIT 1
  `)
    : undefined;
  return (artist: string, group: string, item?: Music) =>
    targets.has('artist:' + artist) ||
    targets.has('group:' + group) ||
    !!(
      tagged &&
      ((item && tags(item).some((t) => targets.has('tag:' + t))) ||
        tagged.get(now, artist, group))
    );
}

export function isBlocked(db: DatabaseSync, item: Music) {
  const { artist, group } = identity(item);
  return restrictions(db)(artist, group, item);
}

export function assertAllowed(db: DatabaseSync, item: Music) {
  if (isBlocked(db, item))
    throw new ApiError(403, 'This music is restricted by library policy.');
}

export function requestBlocked(db: DatabaseSync, id: number) {
  const selected = db
    .prepare(
      `
    SELECT lower(s.artistMbid) AS artist,lower(s.releaseGroup) AS album FROM requests r
    JOIN album_snapshots s ON s.id=r.snapshotId AND s.releaseGroup=r.releaseGroup WHERE r.id=?
  `,
    )
    .get(id);
  return (
    !selected ||
    restrictions(db)(String(selected.artist), String(selected.album))
  );
}

export function assertRequestAllowed(db: DatabaseSync, id: number) {
  if (requestBlocked(db, id))
    throw new ApiError(403, 'This music is restricted by library policy.');
}

// Only a trusted Lidarr feed can add tag evidence or schedule release notices.
// An album with a year alone, a fuzzy credit, or an invalid date never alerts.
function observe(db: DatabaseSync, shelves: Shelf[]) {
  const watched = db
    .prepare("SELECT 1 FROM watchlist WHERE releaseGroup='' LIMIT 1")
    .get();
  const announce =
    watched &&
    db.prepare(`
    INSERT INTO watch_releases(watchId,releaseGroup,title,released)
    SELECT id,?,?,? FROM watchlist WHERE artistMbid=? AND releaseGroup='' AND created<?
    ON CONFLICT(watchId,releaseGroup) DO UPDATE SET title=excluded.title,released=excluded.released
      WHERE watch_releases.seen=0 AND (watch_releases.released<>excluded.released OR watch_releases.title<>excluded.title) RETURNING id,watchId`);
  for (const { items } of shelves)
    for (const item of items) {
      rememberTags(db, item);
      if (
        !announce ||
        item.kind !== 'album' ||
        !['album', 'ep'].includes(item.type?.toLowerCase() ?? '')
      )
        continue;
      const { artist, group } = identity(item);
      const date = item.releaseDate?.slice(0, 10) ?? '';
      const title = label(item.title);
      if (!artist || !group || !title || !/^\d{4}-\d{2}-\d{2}$/.test(date))
        continue;
      const at = Date.parse(date);
      if (
        Number.isFinite(at) &&
        new Date(at).toISOString().slice(0, 10) === date
      )
        for (const release of announce.all(group, title, at, artist, at)) {
          const owner = db
            .prepare('SELECT userId FROM watchlist WHERE id=?')
            .get(release.watchId)!;
          queuePersonal(
            db,
            Number(owner.userId),
            'release',
            Number(release.id),
            0,
            at,
          );
        }
    }
}

export function filterShelves(
  db: DatabaseSync,
  shelves: Shelf[],
  trusted = false,
) {
  if (trusted) {
    if (db.isTransaction) observe(db, shelves);
    else transaction(db, () => observe(db, shelves));
  }
  const blocked = restrictions(db);
  return shelves
    .map((row) => ({
      ...row,
      items: row.items.filter((item) => {
        const { artist, group } = identity(item);
        return !blocked(artist, group, item);
      }),
    }))
    .filter((row) => row.items.length);
}

export function restrictedEntries(db: DatabaseSync) {
  return restrictions(db);
}
