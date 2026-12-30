import type { DatabaseSync } from 'node:sqlite';
import type { Role, User } from '../shared/contracts.mts';
import { can, type Permission } from '../shared/access.mts';
import { overrides } from './access.mts';
import { ApiError, deny } from './auth.mts';

export function createMemberPolicyTables(db: DatabaseSync) {
  // No row is required for a new or existing member. A custom NULL limit is
  // unlimited, distinct from inheriting the installation's current limit.
  db.exec(`
    CREATE TABLE member_policy(
      userId INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL CHECK(revision > 0),
      custom INTEGER NOT NULL CHECK(custom IN (0,1)),
      weeklyLimit INTEGER CHECK(weeklyLimit BETWEEN 0 AND 1000),
      CHECK(custom=1 OR weeklyLimit IS NULL)
    ) STRICT;
  `);
}

export function weeklyLimit(db: DatabaseSync, userId: number | null = null) {
  return db
    .prepare(
      `
    SELECT CASE WHEN p.custom=1 THEN p.weeklyLimit ELSE s.weeklyLimit END AS quota
    FROM settings s LEFT JOIN member_policy p ON p.userId=?
    WHERE s.id=1`,
    )
    .get(userId)!.quota as number | null;
}

const memberQuery = `
  SELECT u.id,u.username,u.role,u.enabled,
    a.userId IS NOT NULL AS automatic,coalesce(p.revision,0) AS revision,
    CASE WHEN p.custom=1 THEN p.weeklyLimit ELSE 'inherit' END AS "limit"
  FROM users u LEFT JOIN member_policy p ON p.userId=u.id
  LEFT JOIN auto_approval a ON a.userId=u.id`;

export function listMembers(db: DatabaseSync) {
  return db
    .prepare(memberQuery + ' ORDER BY u.id')
    .all()
    .map((row) => ({ ...row, automatic: !!row.automatic }));
}

export function parseLimit(value: string) {
  if (!/^(0|[1-9]\d{0,2}|1000)$/.test(value))
    throw new ApiError(400, 'Enter a weekly limit from 0 to 1000.');
  return Number(value);
}

// Invalidate work immediately so a later re-enable or grant cannot revive it.
// Clearing a live or expired lease also prevents any subsequent dispatch step.
export function suspendApprovals(
  db: DatabaseSync,
  actor: User,
  id: number,
  loss: {
    owner?: boolean;
    review?: boolean;
    advanced?: boolean;
    automatic?: boolean;
    keepAutoType?: string;
  },
) {
  if (!loss.owner && !loss.review && !loss.advanced && !loss.automatic) return;
  const affected = db
    .prepare(
      `
    UPDATE requests SET processing='review'
    WHERE decision='approved' AND processing='queued' AND (
      (owner=@id AND @owner) OR id IN (
        SELECT c.requestId FROM request_context c LEFT JOIN request_options o ON o.requestId=c.requestId
        WHERE c.approvedBy=@id AND (
          (c.automatic=0 AND (@review OR (@advanced AND (o.presetId IS NOT NULL OR o.requireEdition=1 OR o.delay>0))))
          OR (c.automatic=1 AND @automatic AND (@keep IS NULL OR c.type<>@keep COLLATE NOCASE))
        )
      )
    ) RETURNING id`,
    )
    .all({
      id,
      owner: Number(!!loss.owner),
      review: Number(!!loss.review),
      advanced: Number(!!loss.advanced),
      automatic: Number(!!loss.automatic),
      keep: loss.keepAutoType ?? null,
    });
  if (!affected.length) return;
  const stop = db.prepare(`
    UPDATE jobs SET state='review',lease=NULL,expires=NULL
    WHERE kind='submit' AND requestId=? AND state IN ('queued','leased')`);
  const progress = db.prepare(`
    UPDATE request_progress SET state='review',due=0 WHERE requestId=? AND state='checking'`);
  const history = db.prepare(
    "INSERT INTO request_history(requestId,time,action) VALUES(?,?,'review')",
  );
  const event = db.prepare(
    "INSERT INTO events VALUES(?,?,?,'request-review','success')",
  );
  for (const row of affected) {
    const now = Date.now();
    stop.run(row.id);
    progress.run(row.id);
    history.run(row.id, now);
    event.run('request:' + row.id, now, actor.username);
  }
}

// Compare effective grants, including any personal overrides the role
// change trigger just cleared. A promotion alone never cancels work.
type Principal = Pick<User, 'id' | 'role' | 'grants' | 'denials'>;
export function revokeLostAccess(
  db: DatabaseSync,
  actor: User,
  before: Principal,
  after: Principal | undefined,
  lostAutomatic = false,
) {
  const lost = (permission: Permission) =>
    !after || (can(before, permission) && !can(after, permission));
  if (lost('accounts') || (before.role === 'admin' && after?.role !== 'admin'))
    db.prepare('DELETE FROM invitations WHERE issuer=?').run(before.id);
  suspendApprovals(db, actor, before.id, {
    owner: lost('request'),
    review: lost('review'),
    advanced: lost('advanced'),
    automatic: !after || lostAutomatic,
  });
}

// Called inside the same immediate transaction as recent-admin authorization.
// All three edit routes share the revision, revocations and audit trail.
export function editMember(
  db: DatabaseSync,
  actor: User,
  mode: 'access' | 'policy' | 'auto',
  input: Record<string, string>,
) {
  const id = Number(input.id);
  if (
    !/^[1-9]\d*$/.test(input.id) ||
    !Number.isSafeInteger(id) ||
    (mode !== 'auto' && actor.id === id)
  )
    deny();
  const old = db.prepare(memberQuery + ' WHERE u.id=?').get(id);
  if (!old) deny();
  if (mode === 'policy' && input.revision !== String(old.revision))
    throw new ApiError(409, 'Member settings changed. Refresh before editing.');
  const role = mode === 'auto' ? String(old.role) : input.role;
  const enabled = mode === 'auto' ? old.enabled : Number(input.enabled);
  if (
    !['listener', 'moderator', 'admin'].includes(role) ||
    (mode !== 'auto' && !['0', '1'].includes(input.enabled))
  )
    deny();
  if (mode === 'auto' && !old.enabled) deny();
  if (mode === 'access' && (!enabled || !old.enabled) && role !== old.role)
    throw new ApiError(
      400,
      'Enable the account separately before changing permissions.',
    );
  if (mode !== 'access' && !['0', '1'].includes(input.automatic))
    throw new ApiError(400, 'Invalid grant.');
  const automatic =
    mode === 'access'
      ? !!old.automatic && !!old.enabled && !!enabled
      : input.automatic === '1';
  let limit = old.limit;
  if (mode === 'policy') {
    limit =
      input.limit === 'inherit'
        ? 'inherit'
        : input.limit === 'unlimited'
          ? null
          : parseLimit(input.limit);
    if (
      (!enabled || !old.enabled) &&
      (automatic || role !== old.role || limit !== old.limit)
    )
      throw new ApiError(
        400,
        'Enable the account separately before changing permissions.',
      );
  }

  const accessChanged = enabled !== old.enabled || role !== old.role;
  const grantChanged = automatic !== !!old.automatic;
  const quotaChanged = limit !== old.limit;
  if (!accessChanged && !grantChanged && !quotaChanged) return;
  if (
    old.role === 'admin' &&
    old.enabled &&
    (!enabled || role !== 'admin') &&
    !db
      .prepare("SELECT 1 FROM users WHERE enabled=1 AND role='admin' AND id<>?")
      .get(id)
  )
    deny();

  function audit(key: string, action: string, outcome = 'success') {
    db.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(
      key,
      Date.now(),
      actor.username,
      action,
      outcome,
    );
  }
  const previous = { id, role: old.role as Role };
  const before = { ...previous, ...overrides(db, previous) };
  if (accessChanged) {
    db.prepare('UPDATE users SET role=?,enabled=? WHERE id=?').run(
      role,
      enabled,
      id,
    );
    audit(String(id), enabled ? 'grant-' + role : 'disable');
  }
  if (grantChanged) {
    if (automatic)
      db.prepare('INSERT INTO auto_approval(userId) VALUES(?)').run(id);
    else db.prepare('DELETE FROM auto_approval WHERE userId=?').run(id);
    audit(
      'user:' + id,
      automatic ? 'request-grant-auto' : 'request-revoke-auto',
    );
  }
  db.prepare(
    `
    INSERT INTO member_policy(userId,revision,custom,weeklyLimit) VALUES(?,1,?,?)
    ON CONFLICT(userId) DO UPDATE SET revision=revision+1,custom=excluded.custom,weeklyLimit=excluded.weeklyLimit
  `,
  ).run(id, Number(limit !== 'inherit'), limit === 'inherit' ? null : limit);
  if (quotaChanged)
    audit('user:' + id, 'member-quota', String(limit ?? 'unlimited'));
  db.prepare('DELETE FROM sessions WHERE userId=?').run(id);
  const next = { id, role: role as Role };
  revokeLostAccess(
    db,
    actor,
    before,
    enabled ? { ...next, ...overrides(db, next) } : undefined,
    grantChanged && !automatic,
  );
}
