import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AlbumStatus, Music, Source } from '../shared/contracts.mts';
import type {
  LibraryState,
  Playback,
  Player,
  SyncStatus,
} from '../shared/library-sync.mts';
import { publicServiceHost } from '../shared/service-address.mts';
import { activePlatform } from './platform.mts';
import { ApiError, body } from './auth.mts';
import { token, transaction } from './database.mts';
import { titleDigest, type CatalogAlbum } from './catalog-scan.mts';
import type { setupRegistry } from './setup.mts';

const providers: Player[] = ['Plex', 'Jellyfin', 'Navidrome'];
const hour = 3600000;
const pageLimit = 500;
const albumLimit = 25000;
const base = '/api/v1/library-sync';

export function createLibrarySync(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE library_sync (
      source TEXT PRIMARY KEY CHECK(source IN ('Plex','Jellyfin','Navidrome')),
      binding TEXT NOT NULL, revision TEXT NOT NULL,
      hours INTEGER NOT NULL DEFAULT 0 CHECK(hours IN (0,1,6,24)),
      player TEXT NOT NULL DEFAULT '',
      machine TEXT NOT NULL DEFAULT '',
      checked INTEGER, attempted INTEGER,
      issue TEXT NOT NULL DEFAULT '' CHECK(issue IN ('','offline','removed','limit')),
      albums INTEGER NOT NULL DEFAULT 0, indexed INTEGER NOT NULL DEFAULT 0, changed INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    CREATE TABLE library_albums (
      source TEXT NOT NULL REFERENCES library_sync(source) ON DELETE CASCADE,
      section TEXT NOT NULL, id TEXT NOT NULL, title TEXT NOT NULL,
      artist TEXT NOT NULL, artistId TEXT NOT NULL,
      groupId TEXT NOT NULL, releaseId TEXT NOT NULL,
      PRIMARY KEY(source,section,id)
    ) STRICT;
    CREATE INDEX library_release ON library_albums(source,releaseId);
    CREATE INDEX library_group ON library_albums(source,groupId);
    CREATE INDEX library_title ON library_albums(source,title);
  `);
}

type Row = {
  source: Player;
  binding: string;
  revision: string;
  hours: number;
  player: string;
  machine: string;
  checked: number | null;
  attempted: number | null;
  issue: '' | 'offline' | 'removed' | 'limit';
  albums: number;
  indexed: number;
  changed: number;
};
type Setup = Pick<ReturnType<typeof setupRegistry>, 'share' | 'status'>;
type Share = NonNullable<ReturnType<Setup['share']>>;
type Link = {
  source: Player;
  revision: string;
  expires: number;
  href: string;
  user: number;
};
type Context = { setup: Setup; links: Map<string, Link> };
const contexts = new WeakMap<DatabaseSync, Context>();
const stored = (db: DatabaseSync, name: Player) =>
  db.prepare('SELECT * FROM library_sync WHERE source=?').get(name) as
    Row | undefined;
function active(db: DatabaseSync, name: Player, share: Share) {
  const row = stored(db, name);
  return row?.binding === share.key ? row : undefined;
}

export function revokeLibrarySync(db: DatabaseSync, name: Source) {
  if (name === 'Lidarr') return;
  db.prepare('DELETE FROM library_sync WHERE source=?').run(name);
}

function stale(row: Row) {
  return (
    !row.checked ||
    row.checked > Date.now() ||
    Date.now() - row.checked > hour * (row.hours || 24) * 2
  );
}

function playerBase(source: Player, raw: string) {
  if (!raw) return '';
  if (source === 'Plex' && raw === 'https://app.plex.tv') return raw;
  if (
    source === 'Plex' ||
    raw.length > 500 ||
    !/^https:\/\/[a-zA-Z0-9.-]+(?::[1-9]\d{0,4})?(?:\/[\w-]+)*\/?$/.test(raw) ||
    !URL.canParse(raw)
  )
    return;
  const url = new URL(raw);
  if (!publicServiceHost(source, url.hostname)) return;
  return url.href.replace(/\/$/, '');
}

// Only an administrator-selected browser origin can receive the album
// identifier. Never derive a browser URL from an internal server address,
// provider metadata URL or response redirect.
function playerLink(row: Row, album: CatalogAlbum) {
  const origin = playerBase(row.source, row.player);
  if (!origin) return;
  const id = album.id;
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) return;
  if (row.source === 'Navidrome') return origin + '/#/album/' + id + '/show';
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(row.machine)) return;
  if (row.source === 'Plex')
    return (
      origin +
      '/desktop/#!/server/' +
      row.machine +
      '/details?key=' +
      encodeURIComponent('/library/metadata/' + id)
    );
  return origin + '/web/#/details?id=' + id + '&serverId=' + row.machine;
}

function ticket(
  context: Context,
  row: Row,
  album: CatalogAlbum,
  user: number | undefined,
) {
  if (!user) return;
  const href = playerLink(row, album);
  if (!href) return;
  const key = token();
  context.links.set(key, {
    source: row.source,
    revision: row.revision,
    expires: Date.now() + 120000,
    href,
    user,
  });
  if (context.links.size > 1024)
    context.links.delete(context.links.keys().next().value!);
  return base + '/open/' + key;
}

// Small listing badges do not assert playback. Read a single bounded set of
// IDs from a current scan, without issuing provider calls while rendering.
export function indexedListings(
  db: DatabaseSync,
  source: Player,
  items: Music[],
) {
  const hits = new Set<string>();
  const share = contexts.get(db)?.setup.share(source);
  if (!share || source !== activePlatform(db)) return hits;
  const row = active(db, source, share);
  if (!row || row.issue || stale(row)) return hits;
  const pairs = items.flatMap((item) =>
    item.kind === 'album' && item.mbid && item.artistMbid
      ? [[item.artistMbid, item.mbid, item.releaseMbid ?? '']]
      : [],
  );
  if (!pairs.length) return hits;
  const matches = db.prepare(`
    WITH selected AS (
      SELECT value->>0 AS artist, value->>1 AS grp, value->>2 AS edition
      FROM json_each(@pairs)
    )
    SELECT DISTINCT artist,grp FROM selected s WHERE
      EXISTS (SELECT 1 FROM library_albums a WHERE a.source=@source AND a.groupId=s.grp AND a.artist=s.artist)
      OR (edition<>'' AND EXISTS (
        SELECT 1 FROM library_albums a WHERE a.source=@source AND a.releaseId=s.edition AND a.artist=s.artist AND a.groupId=''
      ))
  `);
  for (const match of matches.all({ source, pairs: JSON.stringify(pairs) }))
    hits.add(match.artist + ':' + match.grp);
  return hits;
}

// No request is created or changed here. The server has independently
// verified the artist, release group and single selected edition in Lidarr.
export async function playbackFor(
  db: DatabaseSync,
  item: Music,
  status: AlbumStatus,
  user?: number,
): Promise<Playback[] | undefined> {
  const registry = contexts.get(db);
  if (!registry || item.kind !== 'album') return;
  const context = registry;
  const { setup } = context;
  async function check(source: Player): Promise<Playback | undefined> {
    const share = setup.share(source);
    if (!share) return;
    const row = active(db, source, share);
    if (!row || row.issue === 'removed') return;
    const unknown = (reason: Playback['reason']): Playback => ({
      source,
      state: 'unknown',
      reason,
    });
    if (row.issue === 'offline') return unknown('offline');
    if (row.issue || stale(row)) return unknown('stale');
    if (
      !item.artistMbid ||
      !item.mbid ||
      !status.releaseMbid ||
      status.state === 'unknown'
    )
      return unknown('identity');
    const artist = item.artistMbid.toLowerCase(),
      group = item.mbid.toLowerCase(),
      release = status.releaseMbid.toLowerCase();
    const current = () =>
      contexts.get(db) === context &&
      setup.share(source)?.key === share.key &&
      stored(db, source)?.revision === row.revision &&
      !stale(row);
    const matches = db
      .prepare(
        'SELECT * FROM library_albums WHERE source=? AND releaseId=? LIMIT 17',
      )
      .all(source, release) as (CatalogAlbum & { section: string })[];
    if (matches.length > 16) return unknown('identity');
    // If an upstream omits the group, the exact release MBID still
    // identifies that group through Lidarr's verified edition selection.
    const exact = matches.filter(
      (a) =>
        (!a.groupId || a.groupId === group) &&
        (a.artist ? a.artist === artist : !!a.artistId),
    );
    if (!exact.length) {
      if (matches.length) return unknown('identity');
      const same = db
        .prepare(
          'SELECT releaseId,artist FROM library_albums WHERE source=? AND groupId=?',
        )
        .get(source, group);
      if (same?.releaseId && same.artist === artist)
        return { source, state: 'unavailable', reason: 'edition' };
      if (
        same ||
        db
          .prepare('SELECT 1 FROM library_albums WHERE source=? AND title=?')
          .get(source, titleDigest(item.title))
      )
        return unknown('identity');
      return { source, state: 'unavailable' };
    }
    try {
      // More than one shared library can contain the same release. A
      // partial copy must not obscure a complete one. Bound detail calls.
      for (const candidate of exact.slice(0, 3)) {
        const ok = await share.scanner.verify(
          candidate,
          artist,
          status,
          current,
        );
        if (!current()) return;
        if (ok)
          return {
            source,
            state: 'playable',
            link: ticket(context, row, candidate, user),
          };
      }
      return unknown('tracks');
    } catch {
      return current() ? unknown('offline') : undefined;
    }
  }
  const before = providers.map((source) => stored(db, source)?.revision);
  const data = await Promise.all(providers.map(check));
  const visible = data
    .filter((p, i) => p && stored(db, p.source)?.revision === before[i])
    .filter((p) => !!p);
  return visible.length ? visible : undefined;
}

class Removed extends Error {}
class AboveLimit extends Error {}
async function collect(
  share: Share,
  current: () => boolean,
  expectedServer: string,
) {
  const { scanner, selection } = share;
  const deadline = Date.now() + 15 * 60000;
  const sections = selection.split(',');
  function check() {
    if (!current()) throw Error('Share changed');
    if (Date.now() >= deadline) throw new AboveLimit();
  }
  async function identify() {
    check();
    const { libraries, server } = await scanner.inspect();
    check();
    if (expectedServer && expectedServer !== server) throw new Removed();
    if (sections.some((s) => !libraries.some((c) => c.id === s)))
      throw new Removed();
    return server;
  }
  const machine = await identify();
  const albums = new Map<string, CatalogAlbum & { section: string }>();
  let pages = 0,
    indexed = 0;
  for (const section of sections) {
    let offset = 0,
      total: number | undefined;
    while (true) {
      check();
      if (++pages > pageLimit) throw new AboveLimit();
      const page = await scanner.page(section, offset);
      check();
      if (offset && page.total !== total) throw Error('Catalog changed');
      total = page.total;
      for (const album of page.albums) {
        const key = section + ':' + album.id;
        if (albums.has(key)) throw Error('Repeated catalog row');
        albums.set(key, { section, ...album });
        if (album.releaseId && (album.artist || album.artistId)) indexed++;
        if (albums.size > albumLimit) throw new AboveLimit();
      }
      offset += page.albums.length;
      if (page.done) break;
    }
  }
  if ((await identify()) !== machine) throw new Removed();
  return { albums, indexed, machine };
}

function publish(
  db: DatabaseSync,
  name: Player,
  scan: Awaited<ReturnType<typeof collect>>,
  full: boolean,
) {
  const old = new Map<string, CatalogAlbum & { section: string }>();
  if (full) db.prepare('DELETE FROM library_albums WHERE source=?').run(name);
  else
    for (const row of db
      .prepare('SELECT * FROM library_albums WHERE source=?')
      .all(name) as (CatalogAlbum & { section: string })[])
      old.set(row.section + ':' + row.id, row);
  const upsert = db.prepare(`INSERT OR REPLACE INTO library_albums
    (source,section,id,title,artist,artistId,groupId,releaseId) VALUES(?,?,?,?,?,?,?,?)`);
  const remove = db.prepare(
    'DELETE FROM library_albums WHERE source=? AND section=? AND id=?',
  );
  let changed = 0;
  for (const [key, album] of scan.albums) {
    const previous = old.get(key);
    old.delete(key);
    if (
      previous &&
      previous.title === album.title &&
      previous.artist === album.artist &&
      previous.artistId === album.artistId &&
      previous.groupId === album.groupId &&
      previous.releaseId === album.releaseId
    )
      continue;
    upsert.run(
      name,
      album.section,
      album.id,
      album.title,
      album.artist,
      album.artistId,
      album.groupId,
      album.releaseId,
    );
    changed++;
  }
  for (const row of old.values()) remove.run(name, row.section, row.id);
  db.prepare(
    `UPDATE library_sync SET revision=?,machine=?,checked=?,attempted=?,issue='',albums=?,indexed=?,changed=? WHERE source=?`,
  ).run(
    token(),
    scan.machine,
    Date.now(),
    Date.now(),
    scan.albums.size,
    scan.indexed,
    changed + old.size,
    name,
  );
}

export function registerLibrarySync(
  app: FastifyInstance,
  db: DatabaseSync,
  authorize: (
    req: FastifyRequest,
    level: 'admin' | 'recent' | 'user',
  ) => { id: number; username: string },
  setup: Setup,
  remove: (source: Source) => void,
) {
  const context: Context = { setup, links: new Map() };
  contexts.set(db, context);
  const pending = new Map<Player, Promise<void>>();
  const cancelling = new Set<Player>();
  for (const source of providers) {
    const row = stored(db, source);
    if (row && row.binding !== setup.share(source)?.key)
      revokeLibrarySync(db, source);
    else if (row?.issue === 'removed') remove(source);
  }
  const revision = (row?: Row) =>
    setup.status().revision + '.' + (row?.revision ?? 'new');
  function status(): SyncStatus {
    const services: LibraryState[] = [];
    for (const source of providers) {
      const share = setup.share(source);
      if (!share) continue;
      const row = active(db, source, share);
      services.push({
        source,
        revision: revision(row),
        libraries: share.selection.split(',').length,
        hours: row?.hours ?? 0,
        player: row?.player ?? '',
        checked: row?.checked ?? undefined,
        next: row?.hours ? (row.attempted ?? 0) + row.hours * hour : undefined,
        cancelling: cancelling.has(source),
        state: pending.has(source)
          ? 'scanning'
          : row?.issue ||
            (!row?.checked ? 'never' : stale(row) ? 'stale' : 'ok'),
        albums: row?.albums ?? 0,
        indexed: row?.indexed ?? 0,
        changed: row?.changed ?? 0,
      });
    }
    return { services };
  }
  function audit(name: Player, actor: string, action: string, outcome: string) {
    db.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(
      'setup',
      Date.now(),
      actor,
      action + '-' + name,
      outcome,
    );
  }
  function start(
    source: Player,
    share: Share,
    row: Row,
    actor: string,
    full: boolean,
  ) {
    const current = () =>
      contexts.get(db) === context &&
      setup.share(source)?.key === share.key &&
      stored(db, source)?.revision === row.revision;
    const scan = collect(share, current, row.machine)
      .then((data) => {
        if (!current()) return;
        transaction(db, () => {
          publish(db, source, data, full);
          audit(source, actor, 'scan', 'success');
        });
      })
      .catch((error) => {
        if (!current()) return;
        const issue =
          error instanceof Removed
            ? 'removed'
            : error instanceof AboveLimit
              ? 'limit'
              : 'offline';
        transaction(db, () => {
          if (issue === 'removed') {
            db.prepare('DELETE FROM library_albums WHERE source=?').run(source);
            db.prepare(
              "UPDATE library_sync SET machine='',player='',checked=NULL,hours=0,albums=0,indexed=0,changed=0 WHERE source=?",
            ).run(source);
          }
          db.prepare(
            'UPDATE library_sync SET revision=?,issue=?,attempted=? WHERE source=?',
          ).run(token(), issue, Date.now(), source);
          audit(source, actor, 'scan', 'failed');
        });
        if (issue === 'removed') remove(source);
      })
      .finally(() => {
        pending.delete(source);
        cancelling.delete(source);
      });
    pending.set(source, scan);
    // A storage failure must not create an unhandled promise rejection.
    void scan.catch(() =>
      console.error('{"event":"library_scan_storage_error"}'),
    );
  }
  function tick() {
    if (pending.size || contexts.get(db) !== context) return;
    for (const source of providers) {
      const share = setup.share(source);
      const row = share && active(db, source, share);
      if (
        share &&
        row?.hours &&
        (!row.attempted || Date.now() - row.attempted >= row.hours * hour)
      ) {
        start(source, share, row, '@worker', false);
        return;
      }
    }
  }
  const timer = setInterval(() => {
    try {
      tick();
    } catch {
      console.error('{"event":"library_schedule_unavailable"}');
    }
  }, 60000);
  timer.unref();
  app.addHook('onClose', async () => {
    clearInterval(timer);
    contexts.delete(db);
    await Promise.allSettled(pending.values());
  });
  app.get(base, async (req) => {
    authorize(req, 'admin');
    return status();
  });
  app.post(
    base,
    { config: { rateLimit: { max: 12, timeWindow: 60000 } } },
    async (req) => {
      const user = authorize(req, 'recent');
      const input = body(req, 'source', 'revision', 'mode', 'hours', 'player');
      const source = providers.find((p) => p === input.source);
      const player = source && playerBase(source, input.player);
      if (
        !source ||
        player === undefined ||
        !['0', '1', '6', '24'].includes(input.hours) ||
        !['save', 'scan', 'full', 'cancel'].includes(input.mode)
      )
        throw new ApiError(
          400,
          'Check the library, scan schedule and HTTPS player address.',
        );
      const share = setup.share(source);
      const row = share && active(db, source, share);
      if (player && share && !share.scanner.safePlayer(player))
        throw new ApiError(400, 'Keep credentials out of the player URL.');
      if (
        !share ||
        revision(row) !== input.revision ||
        row?.issue === 'removed'
      )
        throw new ApiError(
          409,
          'Library settings changed. Refresh and check the shared libraries.',
        );
      if (input.mode === 'cancel') {
        if (!row || !pending.has(source) || cancelling.has(source))
          throw new ApiError(409, 'This scan is no longer running.');
        transaction(db, () => {
          // A running read may finish. The changed revision prevents any
          // subsequent page or commit for the cancelled scan.
          db.prepare(
            'UPDATE library_sync SET revision=?,attempted=? WHERE source=?',
          ).run(token(), Date.now(), source);
          audit(source, user.username, 'cancel-scan', 'success');
        });
        cancelling.add(source);
        return status();
      }
      if (pending.size)
        throw new ApiError(409, 'A library scan is already running.');
      if (
        input.mode !== 'save' &&
        (player !== (row?.player ?? '') ||
          Number(input.hours) !== (row?.hours ?? 0))
      )
        throw new ApiError(409, 'Save the library settings before scanning.');
      transaction(db, () => {
        if (!row) {
          revokeLibrarySync(db, source);
          db.prepare(
            'INSERT INTO library_sync(source,binding,revision) VALUES (?,?,?)',
          ).run(source, share.key, token());
        }
        if (input.mode === 'save') {
          db.prepare(
            'UPDATE library_sync SET revision=?,player=?,hours=? WHERE source=?',
          ).run(token(), player, Number(input.hours), source);
          audit(source, user.username, 'schedule', 'success');
        }
      });
      if (input.mode !== 'save')
        start(
          source,
          share,
          stored(db, source)!,
          user.username,
          input.mode === 'full',
        );
      return status();
    },
  );
  app.get<{ Params: { ticket: string } }>(
    base + '/open/:ticket',
    { config: { rateLimit: { max: 30, timeWindow: 60000 } } },
    async (req, reply) => {
      const user = authorize(req, 'user');
      const link = context.links.get(req.params.ticket);
      const share = link && setup.share(link.source);
      const row = share && link && active(db, link.source, share);
      if (
        !row ||
        !link ||
        row.issue ||
        stale(row) ||
        link.revision !== row.revision ||
        user.id !== link.user ||
        link.expires <= Date.now()
      )
        throw new ApiError(
          404,
          'This player link has expired. Recheck the album.',
        );
      return reply.redirect(link.href);
    },
  );
  return { tick, idle: () => Promise.all(pending.values()) };
}
