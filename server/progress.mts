import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type {
  AlbumStatus,
  Preferences,
  Progress,
  RequestItem,
  User,
} from '../shared/contracts.mts';
import { albumStatus } from './album-status.mts';
import { recordTransfer, transferEstimate } from './request-extensions.mts';
import { ApiError, body } from './auth.mts';
import { digest, transaction } from './database.mts';
import { fields, rows } from './media.mts';
import { notifyProgress } from './notifications.mts';
import { preferences } from './preferences.mts';
import { canonicalNamedAddress, serviceIdentity } from './remote.mts';
import { assistance, type Read, type Hold, type Queue } from './service.mts';

function interval(schedule: Preferences, finished: boolean) {
  return finished
    ? schedule.libraryHours * 3600_000
    : schedule.pollMinutes * 60_000;
}

type Processing = RequestItem['processing'];
type Snapshot = {
  id: number;
  processing: Processing;
  groupId: string;
  artist: string;
  scope: string;
  revision: number;
  localId: number | null;
  receiptId: number | null;
  requiredEdition: string | null;
  expectedTracks: number | null;
};
type Previous = {
  attempted: number;
  checked: number | null;
  failed: number;
  state: Progress['state'];
  library: Progress['library'];
  expected: number | null;
  covered: number | null;
  albumId: number | null;
  download: string | null;
  holdKey: string | null;
};
type Config = () => { scope: string; revision: number } | undefined;
type Observation = {
  albumId: number | null;
  download: string | null;
  status: AlbumStatus;
  state: Progress['state'];
  hold?: Hold;
  confirmed?: boolean;
  incomplete?: boolean;
  transfer?: ReturnType<typeof transferEstimate>;
};
function previous(db: DatabaseSync, id: number) {
  return db
    .prepare('SELECT * FROM request_progress WHERE requestId=?')
    .get(id) as Previous | undefined;
}

const messages: Record<Progress['state'], string> = {
  checking: 'Waiting for the first library check.',
  searching: 'The album search was submitted. Waiting for results.',
  downloading: 'Download in progress.',
  processing: 'Lidarr is processing the download.',
  waiting: 'Waiting for files. No active download was found.',
  review: 'Staff need to check this request before proceeding.',
  hold: 'Import under review',
  finished: 'All expected tracks were verified in Lidarr.',
};

// Deliberately construct the public projection. Private hold keys, evidence,
// upstream diagnostics and destination never enter the listener response.
export function progressFor(
  db: DatabaseSync,
  id: number,
  processing: Processing,
  schedule = preferences(db),
): Progress {
  const p = previous(db, id);
  const finished = processing === 'finished';
  const state = finished
    ? 'finished'
    : (p?.state ??
      (processing === 'review'
        ? 'review'
        : processing === 'submitted'
          ? 'searching'
          : 'checking'));
  const stale =
    !!p &&
    (!!p.failed ||
      !p.checked ||
      Date.now() - p.checked > 2 * interval(schedule, finished));
  const library = p?.library ?? 'unknown';
  let message = messages[state];
  if (state !== 'hold') {
    if (stale)
      message =
        'The last check is out of date. Staff can retry the library check.';
    else if (finished && library !== 'imported' && library !== 'unknown')
      message =
        'Files are no longer complete. You can make a new request in Discover.';
    else if (library === 'partial')
      message =
        'Some tracks are still missing. Staff can check the import in Lidarr.';
  }
  return {
    state,
    library,
    message,
    stale,
    attempted: p?.attempted ?? 0,
    ...(p?.checked ? { checked: p.checked } : {}),
    ...(state !== 'hold' &&
    typeof p?.expected === 'number' &&
    typeof p.covered === 'number'
      ? { expected: p.expected, covered: p.covered }
      : {}),
  };
}

function requireEvidence(value: unknown): asserts value {
  if (!value) throw Error('Unconfirmed evidence');
}
function positive(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
}
function target(db: DatabaseSync, id: number) {
  return db
    .prepare(
      `SELECT r.id,r.processing,r.releaseGroup AS groupId,s.artistMbid AS artist,s.lidarrAlbumId AS localId,
    c.scope,c.revision,step.albumId AS receiptId,
    o.release AS requiredEdition,o.expected AS expectedTracks
    FROM requests r JOIN album_snapshots s ON r.snapshotId=s.id AND s.releaseGroup=r.releaseGroup
    JOIN request_context c ON c.requestId=r.id
    LEFT JOIN request_options o ON o.requestId=r.id AND o.requireEdition=1
    LEFT JOIN submission_steps step ON r.id=step.requestId AND step.step='command'
    WHERE r.id=? AND r.decision='approved' AND r.processing IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM jobs WHERE kind='submit' AND requestId=r.id AND state='leased')`,
    )
    .get(id) as Snapshot | undefined;
}

async function observe(
  db: DatabaseSync,
  read: Read,
  base: string,
  item: Snapshot,
  p: Previous | undefined,
  loadQueue: () => Promise<Queue>,
): Promise<Observation> {
  const finished = item.processing === 'finished';
  const service = assistance(db, read, base, '@worker');
  const albums = rows(await read('album', { foreignAlbumId: item.groupId }));
  requireEvidence(albums.length <= 1);
  const album = albums[0];
  const pinned = p?.albumId ?? item.receiptId ?? item.localId;
  if (album) {
    requireEvidence(
      positive(album.id) &&
        album.foreignAlbumId === item.groupId &&
        fields(album.artist).foreignArtistId === item.artist &&
        [pinned, item.localId, item.receiptId].every(
          (id) => !id || id === album.id,
        ),
    );
  } else requireEvidence(!pinned);
  const albumId = album ? Number(album.id) : null;
  // Within one check, both the normal coverage proof and the stricter recovery
  // proof must evaluate exactly the same tracks and files.
  const cache = new Map<string, Promise<unknown>>();
  const snapshot: Read = async (route, params) => {
    if (route === 'album') return albums;
    if (route === 'metadataprofile') return [];
    const key = JSON.stringify([route, params]);
    if (!cache.has(key)) cache.set(key, read(route, params));
    return cache.get(key);
  };
  const status = await albumStatus(snapshot, {
    kind: 'album',
    title: '',
    id: item.groupId,
    artistMbid: item.artist,
    mbid: item.groupId,
    ...(albumId ? { localId: String(albumId) } : {}),
  });
  const prior = p?.download ?? null;
  if (
    album &&
    item.requiredEdition &&
    (status.releaseMbid !== item.requiredEdition ||
      status.expected !== item.expectedTracks)
  ) {
    // Never convert a different monitored edition into a completed strict
    // request. Preserve any existing import hold until a verified match.
    requireEvidence(!p?.holdKey && !finished);
    return {
      albumId,
      status: {
        state: 'unknown',
        profile: 'unknown',
        reason: 'ambiguous',
        tracks: [],
      },
      state: 'review',
      download: prior,
    };
  }
  if (finished) {
    requireEvidence(status.state !== 'unknown');
    return { albumId, status, state: 'finished', download: prior };
  }
  const q = await loadQueue();
  const matches = albumId ? q.records.filter((r) => r.albumId === albumId) : [];
  requireEvidence(matches.length <= 1);
  const row = matches[0];
  if (row) {
    requireEvidence(
      (row.artistId == null || row.artistId === album.artistId) &&
        typeof row.downloadId === 'string' &&
        row.downloadId.trim() &&
        row.downloadId.length <= 512 &&
        q.records.filter((r) => r.downloadId === row.downloadId).length === 1 &&
        (!prior || prior === service.fingerprint(row)),
    );
  } else if (prior && albumId) {
    requireEvidence(
      !q.records.some(
        (other) =>
          service.fingerprint({ albumId, downloadId: other.downloadId }) ===
          prior,
      ),
    );
  }
  const download = row ? service.fingerprint(row) : prior;
  const failed =
    row?.status === 'completed' &&
    (row.trackedDownloadState === 'importFailed' ||
      row.trackedDownloadState === 'importBlocked');
  // A staff scan may have recorded a hold for the same pinned download
  // just before the queue was cleared. Keep that target across this race.
  if (p?.holdKey || failed || (prior && service.stored(prior))) {
    requireEvidence(albumId && download && album);
    const saved = service.stored(download);
    requireEvidence(!p?.holdKey || saved?.key === p.holdKey);
    requireEvidence(
      !saved ||
        (saved.albumId === albumId &&
          (!saved.target || saved.target.group === item.groupId) &&
          !db
            .prepare(
              'SELECT 1 FROM request_progress WHERE holdKey=? AND requestId<>?',
            )
            .get(saved.key, item.id)),
    );
    const draft: Hold = saved ?? {
      key: randomUUID(),
      title: 'Album ' + albumId,
      artist: '',
      albumId,
      checked: Date.now(),
      finding: 'unknown',
      guidance: 'Inspect the import in Lidarr.',
    };
    const inspector = assistance(db, snapshot, base, '@worker');
    let hold: Hold;
    try {
      hold = await inspector.inspect(draft, q, row, album);
    } catch {
      // A failed preview must not erase a confirmed queue rejection. Keep the
      // original download pinned even if it disappears before the next poll.
      return {
        albumId,
        download,
        state: 'hold',
        hold: draft,
        status,
        incomplete: true,
      };
    }
    if (hold.finding === 'imported') {
      requireEvidence(
        status.state === 'imported' &&
          hold.target &&
          hold.covered === status.expected,
      );
      return { albumId, download, state: 'finished', status, hold };
    }
    return {
      albumId,
      download,
      state: 'hold',
      hold,
      confirmed: failed,
      status:
        status.state === 'imported' ? { ...status, state: 'unknown' } : status,
    };
  }
  requireEvidence(status.state !== 'unknown');
  let state: Progress['state'] = 'waiting';
  if (status.state === 'imported') state = 'finished';
  else if (row?.status === 'downloading') state = 'downloading';
  else if (
    row?.status === 'completed' &&
    ['importing', 'importPending'].includes(String(row.trackedDownloadState))
  )
    state = 'processing';
  else if (row || item.processing === 'review') state = 'review';
  else if (item.processing === 'queued') state = 'checking';
  return {
    albumId,
    download,
    state,
    status,
    ...(state === 'downloading' && { transfer: transferEstimate(row) }),
  };
}

function record(
  db: DatabaseSync,
  item: Snapshot,
  p: Previous | undefined,
  result: Observation | undefined,
  now: number,
) {
  const wasFinished = item.processing === 'finished';
  recordTransfer(db, item.id, result?.transfer);
  const state =
    result?.state ??
    p?.state ??
    (wasFinished
      ? 'finished'
      : item.processing === 'review'
        ? 'review'
        : 'checking');
  const finished = state === 'finished';
  const status = result?.incomplete ? undefined : result?.status;
  const hold = result?.hold;
  const processing = finished
    ? 'finished'
    : state === 'hold' || state === 'review'
      ? 'review'
      : state === 'checking'
        ? item.processing
        : 'waiting';
  db.prepare(
    `INSERT INTO request_progress(requestId,attempted,checked,due,failed,state,library,covered,expected,albumId,download,holdKey)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(requestId) DO UPDATE SET
    attempted=excluded.attempted,checked=excluded.checked,due=excluded.due,failed=excluded.failed,
    state=excluded.state,library=excluded.library,covered=excluded.covered,expected=excluded.expected,
    albumId=excluded.albumId,download=excluded.download,holdKey=excluded.holdKey`,
  ).run(
    item.id,
    now,
    result && !result.incomplete ? now : (p?.checked ?? null),
    now + interval(preferences(db), finished),
    Number(!result || !!result.incomplete),
    state,
    status?.state ?? p?.library ?? 'unknown',
    status ? (status.covered ?? null) : (p?.covered ?? null),
    status ? (status.expected ?? null) : (p?.expected ?? null),
    result?.albumId ?? p?.albumId ?? null,
    result?.download ?? p?.download ?? null,
    hold?.key ?? p?.holdKey ?? null,
  );
  if (!result) return;
  function history(action: string) {
    db.prepare(
      'INSERT INTO request_history(requestId,time,action) VALUES(?,?,?)',
    ).run(item.id, now, action);
  }
  if (processing !== item.processing) {
    db.prepare('UPDATE requests SET processing=? WHERE id=?').run(
      processing,
      item.id,
    );
    if (item.processing === 'queued') {
      db.prepare(
        "UPDATE jobs SET state=? WHERE requestId=? AND kind='submit' AND state='queued'",
      ).run(finished ? 'complete' : 'review', item.id);
    }
    if (state !== 'hold' && processing) history(processing);
  }
  if (hold && !finished) {
    if (!p?.holdKey) history('hold');
    if (result.confirmed) notifyProgress(db, item.id, 'hold', now, hold.key);
  } else if (finished && !wasFinished)
    notifyProgress(db, item.id, 'finished', now, hold?.key);
  else if (
    wasFinished &&
    status?.state !== 'imported' &&
    (!p || p.library === 'imported')
  )
    history('removed');
}

type Integration = { read: Read; base: string; publicHost?: string };
export function progressMonitor(
  db: DatabaseSync,
  lidarr: Integration | undefined,
  config: Config,
) {
  const checking = new Set<number>();
  const valid = (item: Snapshot) => {
    const c = config();
    return (
      c &&
      lidarr &&
      item.scope === digest(serviceIdentity(lidarr)) &&
      item.scope === c.scope &&
      item.revision === c.revision
    );
  };
  function audit(id: number, actor: string, outcome: string) {
    db.prepare("INSERT INTO events VALUES(?,?,?,'progress-check',?)").run(
      'request:' + id,
      Date.now(),
      actor,
      outcome,
    );
  }
  function queueReader() {
    let shared: Promise<Queue> | undefined;
    return () => {
      requireEvidence(lidarr);
      return (shared ??= assistance(
        db,
        lidarr.read,
        serviceIdentity(lidarr),
        '@worker',
      ).queue());
    };
  }
  async function check(
    id: number,
    actor = '@worker',
    authorize?: () => void,
    queue = queueReader(),
  ) {
    const manual = !!authorize;
    if (manual) audit(id, actor, 'requested');
    const item = target(db, id);
    if (!item || checking.has(id)) {
      if (manual) audit(id, actor, 'conflict');
      return 'conflict';
    }
    checking.add(id);
    try {
      const before = previous(db, id);
      let result: Observation | undefined;
      if (lidarr && valid(item)) {
        try {
          result = await observe(
            db,
            lidarr.read,
            serviceIdentity(lidarr),
            item,
            before,
            queue,
          );
        } catch {
          // Only retained evidence and a normalized failure leave the adapter.
        }
      }
      authorize?.();
      return transaction(db, () => {
        if (JSON.stringify(target(db, id)) !== JSON.stringify(item)) {
          if (manual) audit(id, actor, 'conflict');
          return 'conflict';
        }
        if (!valid(item)) result = undefined;
        if (result?.hold && result.download && lidarr) {
          const store = assistance(
            db,
            lidarr.read,
            serviceIdentity(lidarr),
            actor,
          );
          store.save(
            result.download,
            result.hold,
            before?.holdKey ? 'recheck' : 'detect',
          );
        }
        record(db, item, before, result, Date.now());
        const outcome =
          result && !result.incomplete ? result.state : 'unavailable';
        const ok = outcome !== 'unavailable';
        if (
          manual ||
          !before ||
          !!before.failed === !!ok ||
          (ok && before.state !== outcome)
        )
          audit(id, actor, outcome);
        return ok ? 'ok' : 'unavailable';
      });
    } finally {
      checking.delete(id);
    }
  }
  async function poll(now = Date.now()) {
    if (!lidarr) return;
    const due = db
      .prepare(
        `SELECT r.id FROM requests r JOIN request_context c ON c.requestId=r.id
      LEFT JOIN request_progress p ON p.requestId=r.id
      WHERE r.decision='approved' AND r.processing IS NOT NULL AND coalesce(p.due,0)<=?
      AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.kind='submit' AND j.requestId=r.id AND j.state='leased')
      ORDER BY coalesce(p.due,0),r.id LIMIT 5`,
      )
      .all(now);
    const queue = queueReader();
    for (const row of due)
      await check(Number(row.id), '@worker', undefined, queue);
  }
  return { check, poll };
}

type Authorize = (req: FastifyRequest, level: 'admin' | 'staff') => User;
export function registerProgress(
  app: FastifyInstance,
  db: DatabaseSync,
  lidarr: Integration | undefined,
  config: Config,
  authorize: Authorize,
) {
  let monitor = progressMonitor(db, lidarr, config);
  let working: Promise<unknown> | undefined;
  let timer: ReturnType<typeof setInterval>;
  app.addHook('onReady', async () => {
    timer = setInterval(() => {
      if (!working)
        working = monitor
          .poll()
          .catch(() => console.error('{"event":"progress_unavailable"}'))
          .finally(() => {
            working = undefined;
          });
    }, 10_000);
    timer.unref();
  });
  app.addHook('preClose', async () => {
    clearInterval(timer);
    await working;
  });
  function snapshot(admin: boolean) {
    if (!lidarr) return { configured: false, cards: [] };
    const cards = assistance(
      db,
      lidarr.read,
      serviceIdentity(lidarr),
      'read',
    ).list();
    return {
      configured: true,
      cards,
      // A browser could resolve this service name on another network.
      ...(admin && !canonicalNamedAddress('Lidarr', lidarr.base)
        ? { lidarr: lidarr.base }
        : {}),
    };
  }
  app.get('/api/v1/holds', async (req) =>
    snapshot(authorize(req, 'staff').role === 'admin'),
  );
  async function exclusive<T>(task: () => Promise<T>) {
    if (working)
      throw new ApiError(409, 'Another check is running. Try again shortly.');
    try {
      working = task();
      return (await working) as T;
    } finally {
      working = undefined;
    }
  }
  async function recheck(req: FastifyRequest, id: number) {
    const user = authorize(req, 'admin');
    const outcome = await monitor.check(id, user.username, () => {
      authorize(req, 'admin');
    });
    if (outcome === 'conflict')
      throw new ApiError(
        409,
        'Check an approved request once submission is idle.',
      );
    if (outcome !== 'ok')
      throw new ApiError(
        503,
        'Check Lidarr and the saved connection. Previous progress was retained.',
      );
  }
  const limits = { config: { rateLimit: { max: 20, timeWindow: 60_000 } } };
  app.post('/api/v1/requests/recheck', limits, async (req) => {
    authorize(req, 'admin');
    const { id } = body(req, 'id');
    if (!/^[1-9]\d*$/.test(id) || !positive(Number(id)))
      throw new ApiError(400, 'Invalid request.');
    return exclusive(async () => {
      await recheck(req, Number(id));
      return { ok: true };
    });
  });
  app.post<{ Params: { action: string } }>(
    '/api/v1/holds/:action',
    limits,
    async (req) => {
      const user = authorize(req, 'admin');
      body(req);
      const active = lidarr;
      if (!active) throw new ApiError(409, 'Lidarr is not configured.');
      return exclusive(async () => {
        const service = assistance(
          db,
          active.read,
          serviceIdentity(active),
          user.username,
          () => {
            authorize(req, 'admin');
          },
        );
        const key = req.params.action;
        let errors = 0;
        if (key === 'scan') {
          errors = await service.scan();
          const candidates = db
            .prepare(
              `SELECT DISTINCT r.id FROM requests r
          JOIN album_snapshots s ON s.id=r.snapshotId
          JOIN request_context c ON c.requestId=r.id
          LEFT JOIN request_progress p ON p.requestId=r.id
          LEFT JOIN submission_steps step ON step.requestId=r.id AND step.step='command'
          JOIN holds h ON h.scope=c.scope AND json_extract(h.data,'$.albumId')=coalesce(p.albumId,step.albumId,s.lidarrAlbumId)
          WHERE c.scope=? AND r.decision='approved' AND r.processing<>'finished' AND p.holdKey IS NULL LIMIT 20`,
            )
            .all(config()?.scope ?? '');
          for (const row of candidates) {
            if (
              (await monitor.check(Number(row.id), user.username, () => {
                authorize(req, 'admin');
              })) !== 'ok'
            )
              errors++;
          }
        } else {
          const linked = db
            .prepare('SELECT requestId FROM request_progress WHERE holdKey=?')
            .get(key);
          if (linked) await recheck(req, Number(linked.requestId));
          else if (!(await service.recheck(key)))
            throw new ApiError(404, 'Hold not found.');
        }
        authorize(req, 'admin');
        return { ...snapshot(true), errors };
      });
    },
  );
  return {
    busy: () => !!working,
    replace(next?: Integration) {
      lidarr = next;
      monitor = progressMonitor(db, next, config);
    },
  };
}
