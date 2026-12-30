import type { DatabaseSync } from 'node:sqlite';
import type { User } from '../shared/contracts.mts';
import type {
  Budget,
  RequestKind,
  WindowRule,
} from '../shared/request-parity.mts';
import { ApiError } from './auth.mts';
import { weeklyLimit } from './member-policy.mts';

export function createRequestExtensions(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE request_windows(
      type TEXT PRIMARY KEY CHECK(type IN ('Album','EP')),
      days INTEGER NOT NULL CHECK(days BETWEEN 1 AND 365),
      quota INTEGER CHECK(quota BETWEEN 0 AND 1000)
    ) STRICT;
    INSERT INTO request_windows VALUES('Album',7,NULL),('EP',7,NULL);
    CREATE TABLE request_auto_type(
      userId INTEGER PRIMARY KEY REFERENCES auto_approval(userId) ON DELETE CASCADE,
      type TEXT NOT NULL CHECK(type IN ('Album','EP'))
    ) STRICT;
    CREATE TABLE request_presets(
      id INTEGER PRIMARY KEY,
      scope TEXT NOT NULL,revision INTEGER NOT NULL,
      name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 60),
      root INTEGER NOT NULL CHECK(root>0),quality INTEGER NOT NULL CHECK(quality>0),
      metadata INTEGER NOT NULL CHECK(metadata>0),tag INTEGER NOT NULL CHECK(tag>=0),
      priority INTEGER NOT NULL DEFAULT 0 CHECK(priority BETWEEN 0 AND 20),
      applies TEXT NOT NULL DEFAULT 'off' CHECK(applies IN ('off','both','Album','EP')),
      fingerprint TEXT NOT NULL,active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1))
    ) STRICT;
    CREATE UNIQUE INDEX request_preset_name ON request_presets(scope,revision,name COLLATE NOCASE) WHERE active=1;
    CREATE TABLE request_options(
      requestId INTEGER PRIMARY KEY REFERENCES requests(id) ON DELETE CASCADE,
      createdBy INTEGER REFERENCES users(id) ON DELETE SET NULL,
      release TEXT,expected INTEGER,
      requireEdition INTEGER NOT NULL DEFAULT 0 CHECK(requireEdition IN (0,1)),
      presetId INTEGER REFERENCES request_presets(id),
      version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),
      delay INTEGER NOT NULL DEFAULT 0 CHECK(delay IN (0,1,24,72)),
      CHECK(requireEdition=0 OR (release IS NOT NULL AND expected IS NOT NULL AND expected>0))
    ) STRICT;
    CREATE TABLE request_preflight_failures(
      requestId INTEGER PRIMARY KEY REFERENCES requests(id) ON DELETE CASCADE,
      failed INTEGER NOT NULL,
      phase TEXT NOT NULL
    ) STRICT;
    CREATE TABLE request_transfers(
      requestId INTEGER PRIMARY KEY REFERENCES requests(id) ON DELETE CASCADE,
      percent INTEGER CHECK(percent BETWEEN 0 AND 100),
      eta INTEGER CHECK(eta>0)
    ) STRICT;
    CREATE INDEX requests_by_follower ON followers(userId,requestId);
    CREATE INDEX request_by_decision ON requests(decision,id);
  `);
}

// The queue row has already been uniquely correlated with the pinned
// download. Do not retain its filename, location, total size or client ID.
export function transferEstimate(
  row: Record<string, unknown>,
  now = Date.now(),
) {
  const { size, sizeleft, estimatedCompletionTime, timeleft } = row;
  const percent =
    typeof size === 'number' &&
    Number.isFinite(size) &&
    size > 0 &&
    typeof sizeleft === 'number' &&
    sizeleft >= 0 &&
    sizeleft <= size
      ? Math.floor(100 * (1 - sizeleft / size))
      : undefined;
  let eta = 0;
  if (
    typeof estimatedCompletionTime === 'string' &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?(?:Z|[+-]\d\d:\d\d)$/.test(
      estimatedCompletionTime,
    )
  ) {
    eta = Date.parse(estimatedCompletionTime);
  } else if (typeof timeleft === 'string') {
    const parts =
      /^(?:(\d{1,2})\.)?(\d{1,2}):([0-5]\d):([0-5]\d)(?:\.\d{1,7})?$/.exec(
        timeleft,
      );
    if (parts)
      eta =
        now +
        (((Number(parts[1] ?? 0) * 24 + Number(parts[2])) * 60 +
          Number(parts[3])) *
          60 +
          Number(parts[4])) *
          1000;
  }
  return { percent, eta: eta > now && eta <= now + 30 * day ? eta : undefined };
}

export function recordTransfer(
  db: DatabaseSync,
  id: number,
  transfer?: ReturnType<typeof transferEstimate>,
) {
  if (transfer?.percent !== undefined || transfer?.eta !== undefined)
    db.prepare('INSERT OR REPLACE INTO request_transfers VALUES(?,?,?)').run(
      id,
      transfer.percent ?? null,
      transfer.eta ?? null,
    );
  else db.prepare('DELETE FROM request_transfers WHERE requestId=?').run(id);
}

export function windows(db: DatabaseSync) {
  return db
    .prepare(
      'SELECT type, days, quota AS "limit" FROM request_windows ORDER BY type',
    )
    .all() as WindowRule[];
}

// Never edit a job after a lease, command, queue correlation or import hold.
// An approved delivery can be revised while it is still completely untouched.
export function editableRequest(db: DatabaseSync, id: number) {
  return db
    .prepare(
      `SELECT r.owner,c.scope,c.revision,c.type,o.version,o.presetId,o.delay,o.requireEdition
    FROM requests r JOIN request_context c ON c.requestId=r.id
    JOIN request_options o ON o.requestId=r.id
    JOIN jobs j ON j.requestId=r.id AND j.kind='submit' AND j.generation=1
    LEFT JOIN request_progress p ON p.requestId=r.id
    WHERE r.id=? AND r.decision='approved' AND r.processing='queued' AND j.state='queued' AND j.attempts=0
      AND p.holdKey IS NULL AND p.download IS NULL AND coalesce(p.state,'checking')='checking'
      AND NOT EXISTS (SELECT 1 FROM submission_steps WHERE requestId=r.id)`,
    )
    .get(id) as
    | {
        owner: number;
        scope: string;
        revision: number;
        type: string;
        version: number;
        presetId: number | null;
        delay: number;
        requireEdition: number;
      }
    | undefined;
}

export function automatic(db: DatabaseSync, userId: number, type?: string) {
  return !!db
    .prepare(
      `SELECT 1 FROM auto_approval a LEFT JOIN request_auto_type t USING(userId)
    WHERE a.userId=? AND (t.type IS NULL OR t.type=? COLLATE NOCASE)`,
    )
    .get(userId, type ?? '');
}

const day = 86400000;
export function allowance(
  db: DatabaseSync,
  actor: User,
  type?: string,
  existingId = 0,
) {
  const now = Date.now();
  function usage(
    limit: number | null,
    days: number,
    kind?: RequestKind,
  ): { remaining: number | null; reset?: number } {
    if (limit === null) return { remaining: null };
    if (limit === 0) return { remaining: 0 };
    // Neither reassignment nor reactivation erases a charge. The original
    // owner pays at creation, each recipient at acceptance. A request
    // returning to an earlier owner renews that one charge. After a limit
    // drops, the Nth most recent charge determines when a slot opens.
    const recent = db
      .prepare(
        `WITH charges(requestId,charged) AS (
          SELECT r.id,r.created FROM requests r WHERE r.owner=@user AND r.created>@start
          AND NOT EXISTS(SELECT 1 FROM transfers WHERE requestId=r.id)
          UNION ALL
          SELECT t.requestId,r.created FROM transfers t JOIN requests r ON t.requestId=r.id
          WHERE t.sender=@user AND r.created>@start AND t.id=(SELECT min(id) FROM transfers WHERE requestId=r.id)
          UNION ALL
          SELECT requestId,transferred FROM transfers WHERE recipient=@user AND transferred>@start)
        SELECT max(q.charged) AS created FROM charges q
        ${kind ? 'JOIN request_context c ON c.requestId=q.requestId' : ''}
        WHERE q.requestId<>@existing ${kind ? 'AND c.type=@kind COLLATE NOCASE' : ''}
        GROUP BY q.requestId ORDER BY created DESC,q.requestId DESC LIMIT @cap`,
      )
      .all({
        user: actor.id,
        start: now - days * day,
        existing: existingId,
        ...(kind ? { kind } : {}),
        cap: limit,
      });
    return {
      remaining: limit - recent.length,
      ...(recent.length && {
        reset: Number(recent.at(-1)!.created) + days * day,
      }),
    };
  }
  const limit = weeklyLimit(db, actor.id);
  const { remaining, reset } = usage(limit, 7);
  const budgets: Budget[] = windows(db).map((rule) => ({
    ...rule,
    ...usage(rule.limit, rule.days, rule.type),
  }));
  return {
    quota: { limit, remaining, automatic: automatic(db, actor.id, type) },
    reset,
    budgets,
  };
}

export function checkQuota(
  db: DatabaseSync,
  actor: User,
  type: string,
  existingId = 0,
) {
  const { quota, budgets } = allowance(db, actor, type, existingId);
  if (quota.remaining === 0)
    throw new ApiError(429, 'No requests left in the last seven days.');
  const budget = budgets.find(
    (b) => b.type.toLowerCase() === type.toLowerCase(),
  );
  if (!budget || budget.remaining === 0)
    throw new ApiError(
      429,
      'The request limit for this release type has been reached.',
    );
  return quota;
}
