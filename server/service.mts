import type { Card } from '../shared/contracts.mts';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { diagnose, recovery } from '../probes/lidarr/match.mts';

export type Read = (
  route: string,
  params?: Record<string, string>,
) => Promise<unknown>;
type Row = Record<string, unknown>;
export type Queue = { records: Row[]; totalRecords: number };
function row(x: unknown): x is Row {
  return !!x && typeof x === 'object' && !Array.isArray(x);
}
function rows(x: unknown): x is Row[] {
  return Array.isArray(x) && x.every(row);
}
function id(x: unknown): x is number {
  return typeof x === 'number' && Number.isSafeInteger(x) && x > 0;
}
function text(x: unknown) {
  return typeof x === 'string' &&
    !/[/\\]|[a-f0-9]{32}|(?:api[ _-]?key|password|token)\s*[:=]/i.test(x)
    ? // eslint-disable-next-line no-control-regex -- strip control characters before display
      x.replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, '').slice(0, 150)
    : '';
}
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
type Target = {
  group: string;
  release: string;
  releaseId: number;
  ids: number[];
};
export type Hold = Card & { albumId: number; target?: Target };
const uncertain = {
  finding: 'unknown',
  guidance:
    'Check the release and track list in Lidarr. The evidence is incomplete or has changed.',
};
function label(release: Row | undefined) {
  const s = text(release?.disambiguation).toLowerCase();
  return /^(standard|deluxe)( edition)?$/.test(s)
    ? s.split(' ')[0]
    : 'unspecified';
}

export function assistance(
  db: DatabaseSync,
  read: Read,
  base: string,
  actor: string,
  authorize?: () => void,
) {
  const scope = hash(base);
  function list(): Card[] {
    return db
      .prepare(
        `SELECT h.key,h.data,p.requestId,p.failed FROM holds h
        LEFT JOIN request_progress p ON p.holdKey=h.key WHERE h.scope=? ORDER BY h.rowid DESC`,
      )
      .all(scope)
      .map((r) => {
        // A restored hold may contain private evidence or legacy fields. Only
        // project the current staff view. The link comes from request progress.
        const saved = JSON.parse(String(r.data)) as Hold;
        const card: Card = {
          key: String(r.key),
          title: text(saved.title),
          artist: text(saved.artist),
          finding: text(saved.finding) || uncertain.finding,
          guidance: text(saved.guidance) || uncertain.guidance,
          checked: id(saved.checked) ? saved.checked : 0,
        };
        for (const field of ['edition', 'monitored'] as const) {
          if (typeof saved[field] === 'string')
            card[field] = text(saved[field]);
        }
        for (const field of ['mapped', 'expected', 'covered'] as const) {
          const count = saved[field];
          if (count === 0 || id(count)) card[field] = count;
        }
        if (id(r.requestId)) {
          card.requestId = r.requestId;
          card.stale = !!r.failed;
        }
        return card;
      });
  }
  function event(key: string, action: string, status: string) {
    authorize?.();
    db.prepare('INSERT INTO events VALUES (?,?,?,?,?)').run(
      key,
      Date.now(),
      actor,
      action,
      status,
    );
  }
  function save(fingerprint: string, h: Hold, action: string) {
    // An administrator may have signed out or lost access during a queue read.
    authorize?.();
    const outer = db.isTransaction;
    const changed =
      actor !== '@worker' || stored(fingerprint)?.finding !== h.finding;
    if (!outer) db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(
        'INSERT INTO holds VALUES(?,?,?,?) ON CONFLICT(scope,fingerprint) DO UPDATE SET data=excluded.data',
      ).run(scope, fingerprint, h.key, JSON.stringify(h));
      if (changed) event(h.key, action, h.finding);
      if (!outer) db.exec('COMMIT');
    } catch (e) {
      if (!outer) db.exec('ROLLBACK');
      throw e;
    }
  }
  async function queue() {
    const records: Row[] = [];
    let total = 0;
    for (let page = 1; page <= 10; page++) {
      const q = await read('queue', { page: String(page), pageSize: '100' });
      if (
        !row(q) ||
        !rows(q.records) ||
        typeof q.totalRecords !== 'number' ||
        !Number.isSafeInteger(q.totalRecords) ||
        q.totalRecords < 0 ||
        q.totalRecords > 1000 ||
        q.records.length > 100 ||
        (page > 1 && total !== q.totalRecords)
      )
        throw Error();
      total = q.totalRecords;
      records.push(...q.records);
      if (
        records.length === total &&
        new Set(records.map((r) => r.id)).size === total
      )
        return { records, totalRecords: total };
      if (!q.records.length) break;
    }
    throw Error();
  }
  const fingerprint = (r: Row) =>
    hash(JSON.stringify([r.albumId, r.downloadId]));
  function stored(fp: string) {
    const prior = db
      .prepare('SELECT data FROM holds WHERE scope=? AND fingerprint=?')
      .get(scope, fp);
    return prior ? (JSON.parse(String(prior.data)) as Hold) : undefined;
  }
  async function inspect(
    h: Hold,
    q: Awaited<ReturnType<typeof queue>>,
    item?: Row,
    knownAlbum?: Row,
  ) {
    const { albumId, target } = h;
    const current: Hold = {
      key: h.key,
      albumId,
      target,
      checked: Date.now(),
      artist: h.artist,
      title: h.title,
      ...uncertain,
    };
    const album = knownAlbum ?? (await read('album/' + albumId));
    if (
      !row(album) ||
      album.id !== albumId ||
      !rows(album.releases) ||
      !text(album.foreignAlbumId)
    )
      throw Error();
    if (target && target.group !== album.foreignAlbumId) return current;
    current.title = text(album.title) || 'Untitled album';
    current.artist = row(album.artist) ? text(album.artist.artistName) : '';
    const releases = album.releases;
    const selected = releases.filter((r) => r.monitored === true);
    current.monitored = label(selected.length === 1 ? selected[0] : undefined);
    const downloadId = item?.downloadId;
    const valid =
      typeof downloadId === 'string' &&
      downloadId.trim() &&
      q.records.filter((r) => r.downloadId === downloadId).length === 1;
    const data = { albumId, downloadId, queue: q };
    const basic = valid ? diagnose(data) : null;
    const held = basic?.listener === 'Import under review';
    async function filesForReview() {
      if (!held) return [];
      const rowsFromLidarr = await read('manualimport', {
        downloadId: String(downloadId),
        replaceExistingFiles: 'false',
      });
      if (!rows(rowsFromLidarr)) throw Error();
      return rowsFromLidarr;
    }
    // A completed import may remove the queued files. Read library evidence first.
    const preview = target ? null : await filesForReview();
    const releaseId = target?.releaseId ?? preview?.[0]?.albumReleaseId;
    if (!id(releaseId)) {
      if (held && basic.staff)
        Object.assign(current, {
          finding: basic.staff.finding,
          guidance: basic.staff.guidance,
        });
      return current;
    }
    const release = releases.find((r) => r.id === releaseId);
    if (
      !release ||
      releases.filter((r) => r.id === releaseId).length !== 1 ||
      !text(release.foreignReleaseId) ||
      (target && release.foreignReleaseId !== target.release)
    )
      return current;
    const tracks = await read('track', { albumReleaseId: String(releaseId) });
    if (!rows(tracks)) throw Error();
    const catalog = { albumId, releases, trackReleaseId: releaseId, tracks };
    if (target) {
      if (item && !valid) return current;
      const files = await read('trackfile', { albumId: String(albumId) });
      const check = recovery({
        ...catalog,
        releaseId,
        expectedIds: target.ids,
        files,
      });
      current.edition = label(release);
      current.expected = target.ids.length;
      if ('covered' in check) current.covered = check.covered;
      if (check.state === 'imported')
        return {
          ...current,
          finding: 'imported',
          guidance: 'Every expected track has a file in Lidarr.',
        };
      if (
        tracks.length !== target.ids.length ||
        tracks.some((t) => !id(t.id) || !target.ids.includes(t.id))
      )
        return current;
    }
    if (!held) return current;
    const manual = preview ?? (await filesForReview());
    const result = diagnose({ ...data, ...catalog, manual });
    const staff = result.staff;
    if (!staff || !('edition' in staff)) {
      if (staff)
        Object.assign(current, {
          finding: staff.finding,
          guidance: staff.guidance,
        });
      return current;
    }
    const e = staff.edition;
    if (
      !row(e) ||
      typeof e.name !== 'string' ||
      !id(e.expectedTracks) ||
      typeof e.mappedTracks !== 'number'
    )
      return current;
    current.target = target ?? {
      group: String(album.foreignAlbumId),
      release: String(release.foreignReleaseId),
      releaseId,
      ids: tracks.map((t) => Number(t.id)),
    };
    return {
      ...current,
      finding: staff.finding,
      guidance: staff.guidance,
      edition: e.name,
      mapped: e.mappedTracks,
      expected: e.expectedTracks,
    };
  }
  async function scan() {
    const q = await queue();
    authorize?.();
    let errors = 0;
    for (const r of q.records) {
      if (
        !id(r.albumId) ||
        typeof r.downloadId !== 'string' ||
        !r.downloadId.trim() ||
        r.status !== 'completed' ||
        !['importFailed', 'importBlocked'].includes(
          String(r.trackedDownloadState),
        )
      )
        continue;
      const fp = fingerprint(r);
      if (
        db
          .prepare('SELECT 1 FROM holds WHERE scope=? AND fingerprint=?')
          .get(scope, fp)
      )
        continue;
      const draft = {
        albumId: r.albumId,
        key: randomUUID(),
        checked: 0,
        title: 'Album ' + r.albumId,
        artist: '',
        ...uncertain,
      };
      try {
        save(fp, await inspect(draft, q, r), 'detect');
      } catch {
        errors++;
        event(draft.key, 'detect', 'unavailable');
      }
    }
    event('queue', 'scan', errors ? 'partial' : 'complete');
    return errors;
  }
  async function recheck(key: string) {
    const stored = db
      .prepare('SELECT * FROM holds WHERE scope=? AND key=?')
      .get(scope, key);
    if (!stored) return false;
    const hold = JSON.parse(String(stored.data)) as Hold;
    if (hold.finding === 'imported') {
      event(key, 'recheck', 'imported');
      return true;
    }
    try {
      const q = await queue();
      authorize?.();
      const item = q.records.find((x) => fingerprint(x) === stored.fingerprint);
      save(String(stored.fingerprint), await inspect(hold, q, item), 'recheck');
      return true;
    } catch {
      event(key, 'recheck', 'unavailable');
      throw Error();
    }
  }
  return { list, scan, recheck, queue, fingerprint, inspect, stored, save };
}
