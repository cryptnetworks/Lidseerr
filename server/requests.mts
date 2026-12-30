import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AlbumStatus, Music, User } from '../shared/contracts.mts';
import { ApiError, body, deny } from './auth.mts';
import { transaction, digest } from './database.mts';
import type { Read } from './service.mts';
import {
  requestDelays,
  type RequestDetails as RequestState,
  type ExtendedPolicy as RequestPolicy,
} from '../shared/request-parity.mts';
import { allowed } from './access.mts';
import {
  assertAllowed,
  assertRequestAllowed,
  isBlocked,
  rememberTags,
} from './list-policy.mts';
import {
  allowance,
  checkQuota,
  windows,
  editableRequest,
} from './request-extensions.mts';
import {
  registerPresets,
  verifyOverride,
  presetFor,
} from './request-presets.mts';
import { registerRequestSearch } from './request-search.mts';
import { notifyDecision } from './notifications.mts';

import { preferences } from './preferences.mts';
import {
  editMember,
  parseLimit,
  weeklyLimit,
  suspendApprovals,
} from './member-policy.mts';
import { enqueue } from './jobs.mts';

type Destination = { scope: string; revision: number };
type Services = {
  requestCovers?: () => Map<string, string>;
  resolve(input: Record<string, string>): Music;
  verify(item: Music): Promise<AlbumStatus>;
  config(): Destination | undefined;
  enabled: boolean;
  read?: Read;
};
type Authorize = (
  req: FastifyRequest,
  level?: 'user' | 'staff' | 'admin' | 'recent',
) => User;

const path = '/api/v1/requests';
const keys = ['source', 'id', 'group', 'artist'];
const changed = () =>
  new ApiError(409, 'This request changed. Refresh and try again.');

function positive(value: string) {
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value)))
    throw new ApiError(400, 'Invalid identifier.');
  return Number(value);
}

function note(raw: string, required: boolean) {
  const text = raw.normalize('NFKC').trim();
  if (required && !text)
    throw new ApiError(400, 'Enter a reason for declining.');
  // Reasons are shared with followers. Keep technical details in private logs.
  if (
    raw.length > 240 ||
    text.length > 240 ||
    /[\p{C}\p{Zl}\p{Zp}<>@/\\=]/u.test(raw.normalize('NFKC')) ||
    /\b(?:api[-_ ]?key|password|token|bearer|authorization|cookie|localhost)\b|[a-z0-9_-]{32}|(?:\d{1,3}\.){3}\d{1,3}|\w\.[a-z]{2,}\b/i.test(
      text,
    )
  )
    throw new ApiError(
      400,
      'Use a short public note without links, paths or credentials.',
    );
  return text;
}

function destination(config: Destination | undefined, expected: Destination) {
  if (
    !config ||
    config.scope !== expected.scope ||
    config.revision !== expected.revision
  )
    throw new ApiError(
      409,
      'Lidarr settings changed. Review this request again.',
    );
}

export function registerRequests(
  app: FastifyInstance,
  db: DatabaseSync,
  authorize: Authorize,
  services: Services,
) {
  const limit = app.createRateLimit({
    max: 12,
    timeWindow: 60000,
    keyGenerator: (req) => 'requests-' + authorize(req).id,
  });

  function audit(
    actor: User,
    key: string,
    action: string,
    outcome = 'success',
  ) {
    db.prepare(
      'INSERT INTO events(key,time,actor,action,outcome) VALUES(?,?,?,?,?)',
    ).run(key, Date.now(), actor.username, action, outcome);
  }

  function record(
    actor: User,
    id: number,
    action: string,
    reason = '',
    automatic = false,
  ) {
    db.prepare(
      'INSERT INTO request_history(requestId,time,action,reason) VALUES(?,?,?,?)',
    ).run(id, Date.now(), action, reason);
    audit(
      actor,
      'request:' + id,
      automatic ? 'request-auto-approved' : 'request-' + action,
    );
  }

  function member(id: number) {
    const user = db
      .prepare('SELECT id,username,role FROM users WHERE enabled=1 AND id=?')
      .get(id) as User | undefined;
    if (!user || !allowed(db, user, 'request')) throw changed();
    return user;
  }
  function reviewer(req: FastifyRequest) {
    const actor = authorize(req);
    if (!allowed(db, actor, 'review')) deny();
    return actor;
  }
  function many(ids: string) {
    const values = ids.split(',').map(positive);
    if (values.length > 20 || new Set(values).size !== values.length)
      throw new ApiError(400, 'Choose up to 20 different items.');
    return values;
  }

  function active(actor: User, group: string) {
    return db
      .prepare(
        "SELECT r.id,r.decision,CASE WHEN r.owner=? THEN 'owner' WHEN f.userId IS NOT NULL THEN 'following' ELSE 'other' END AS relation " +
          'FROM requests r LEFT JOIN followers f ON f.requestId=r.id AND f.userId=? ' +
          "WHERE r.releaseGroup=? AND r.decision IN ('pending','approved') AND r.processing IS NOT 'finished'",
      )
      .get(actor.id, actor.id, group) as RequestState['active'];
  }

  function status(actor: User, item: Music): RequestState {
    const { allowEP, allowPartial } = preferences(db);
    const blocked = isBlocked(db, item)
      ? 'This release is blocked by library policy.'
      : !allowed(db, actor, 'request')
        ? 'Your account cannot request music. Ask an administrator.'
        : undefined;
    return {
      active: active(actor, item.mbid!),
      ...allowance(db, actor, item.type),
      configured: !!services.config(),
      enabled: services.enabled,
      allowEP,
      allowPartial,
      ...(blocked && { blocked }),
    };
  }

  function decide(
    actor: User,
    id: number,
    decision: 'approved' | 'declined',
    reason: string,
    automatic = false,
  ) {
    const approved = decision === 'approved';
    if (
      !db
        .prepare(
          "UPDATE requests SET decision=?,processing=? WHERE id=? AND decision='pending'",
        )
        .run(decision, approved ? 'queued' : null, id).changes
    )
      throw changed();
    if (
      !db
        .prepare(
          'UPDATE request_context SET approvedBy=?,automatic=?,reason=? WHERE requestId=?',
        )
        .run(approved ? actor.id : null, Number(automatic), reason, id).changes
    )
      throw changed();
    record(actor, id, decision, reason, automatic);
    notifyDecision(db, id, decision, Date.now());
    if (approved) {
      const delay = Number(
        db
          .prepare('SELECT delay FROM request_options WHERE requestId=?')
          .get(id)?.delay ?? 0,
      );
      if (!enqueue(db, 'submit', id, 1, Date.now() + delay * 3600000))
        throw changed();
    }
  }

  app.post(path + '/status', async (req) => {
    const actor = authorize(req);
    const item = services.resolve(body(req, ...keys));
    if (item.kind !== 'album' || !item.mbid)
      throw new ApiError(400, 'Select a Lidarr album.');
    return status(actor, item);
  });

  app.post(
    path + '/preview',
    { config: { rateLimit: { max: 30, timeWindow: 60000 } } },
    async (req) => {
      const actor = authorize(req);
      if (!allowed(db, actor, 'request')) deny();
      const item = services.resolve(body(req, ...keys));
      if (item.kind !== 'album' || !item.mbid || !item.artistMbid)
        throw new ApiError(400, 'Choose a verified album.');
      const result = status(actor, item);
      if (result.blocked || result.active) return result;
      if (!result.configured)
        return { ...result, blocked: 'Lidarr setup is incomplete.' };
      if (
        !item.title ||
        !item.artist ||
        !item.type ||
        !/^(album|ep)$/i.test(item.type)
      )
        return {
          ...result,
          blocked: 'Choose an album or EP with a confirmed artist.',
        };
      const config = services.config()!;
      const evidence = await services.verify(item);
      if (authorize(req).id !== actor.id) deny();
      destination(services.config(), config);
      const current = status(actor, item);
      if (current.blocked || current.active) return current;
      let blocked: string | undefined;
      if (evidence.state === 'imported') blocked = 'Already in Lidarr';
      else if (evidence.state === 'unknown' || evidence.profile !== 'allowed')
        blocked = 'Unavailable or excluded by the profile';
      else if (!current.allowEP && item.type?.toLowerCase() === 'ep')
        blocked = 'EP requests disabled';
      else if (!current.allowPartial && evidence.state === 'partial')
        blocked = 'Partial requests disabled';
      else if (
        (!current.quota.remaining && current.quota.limit !== null) ||
        current.budgets.some(
          (b) =>
            b.type.toLowerCase() === item.type?.toLowerCase() &&
            b.remaining === 0,
        )
      )
        blocked = 'No allowance remaining';
      return { ...current, blocked };
    },
  );

  for (const delegated of [false, true])
    app.post(
      path + (delegated ? '/for' : '/create'),
      { config: { rateLimit: { max: 60, timeWindow: 60000 } } },
      async (req) => {
        const actor = authorize(req, delegated ? 'recent' : 'user');
        if (
          (delegated && actor.role !== 'admin') ||
          !allowed(db, actor, 'request')
        )
          deny();
        const { follow, beneficiary, ...selection } = body(
          req,
          ...keys,
          'follow',
          ...(delegated ? ['beneficiary'] : []),
        );
        const owner = delegated ? member(positive(beneficiary)) : actor;
        if (delegated && (follow || owner.id === actor.id)) throw changed();
        const requested = follow ? positive(follow) : undefined;
        const item = services.resolve(selection);
        const { mbid: group, artistMbid, artist, title, type, localId } = item;
        if (
          item.kind !== 'album' ||
          !group ||
          !artistMbid ||
          !artist ||
          !title ||
          !type ||
          !/^(album|ep)$/i.test(type)
        )
          throw new ApiError(
            400,
            'Select an album or EP with verified identities.',
          );

        assertAllowed(db, item);
        const rate = await limit(req);
        if (!rate.isAllowed && rate.isExceeded)
          throw new ApiError(429, 'Too many requests. Try again in a minute.');

        // Check for duplicates before making a network call. Always recheck under
        // the write lock. A stale Follow must never turn into a paid submission.
        const config = services.config();
        const started = Date.now();
        const evidence =
          !requested && !active(actor, group) && config
            ? await services.verify(item)
            : undefined;

        return transaction(db, () => {
          if (
            authorize(req, delegated ? 'recent' : 'user').id !== actor.id ||
            !allowed(db, actor, 'request')
          )
            deny();
          member(owner.id);
          assertAllowed(db, item);
          const existing = active(actor, group);
          if (requested && requested !== existing?.id) throw changed();
          if (existing) {
            if (delegated)
              throw new ApiError(
                409,
                'This album already has a request. The member can follow it.',
              );
            if (existing.relation === 'other') {
              db.prepare(
                'INSERT INTO followers(requestId,userId,created) VALUES(?,?,?)',
              ).run(existing.id, actor.id, Date.now());
              audit(actor, 'request:' + existing.id, 'request-follow');
            }
            return status(actor, item);
          }

          if (!config) throw new ApiError(409, 'Finish Lidarr setup first.');
          destination(services.config(), config);
          if (
            !evidence ||
            !evidence.observedAt ||
            evidence.observedAt < started ||
            evidence.observedAt > Date.now() ||
            evidence.profile !== 'allowed' ||
            (evidence.state !== 'missing' && evidence.state !== 'partial')
          )
            throw new ApiError(
              409,
              'Album eligibility changed or could not be verified. Check again.',
            );
          // Re-read after the upstream check and duplicate resolution. Existing
          // requests may still be followed when new requests are restricted.
          const { allowEP, allowPartial } = preferences(db);
          if (!allowEP && type.toLowerCase() === 'ep')
            throw new ApiError(
              409,
              'EP requests are disabled for this library.',
            );
          if (!allowPartial && evidence.state === 'partial')
            throw new ApiError(
              409,
              'Requests for partially imported albums are disabled.',
            );
          const allowance = checkQuota(db, owner, type);
          rememberTags(db, item);
          const snapshot = db
            .prepare(
              'INSERT INTO album_snapshots(releaseGroup,artistMbid,lidarrAlbumId,artist,title,observed) VALUES(?,?,?,?,?,?)',
            )
            .run(
              group,
              artistMbid,
              localId === undefined ? null : positive(localId),
              artist,
              title,
              evidence.observedAt,
            ).lastInsertRowid;
          const id = Number(
            db
              .prepare(
                'INSERT INTO requests(releaseGroup,snapshotId,owner,created) VALUES(?,?,?,?)',
              )
              .run(group, snapshot, owner.id, Date.now()).lastInsertRowid,
          );
          db.prepare(
            'INSERT INTO request_context(requestId,scope,revision,type) VALUES(?,?,?,?)',
          ).run(id, config.scope, config.revision, type);
          db.prepare(
            'INSERT INTO request_options(requestId,createdBy,release,expected) VALUES(?,?,?,?)',
          ).run(
            id,
            actor.id,
            evidence.releaseMbid ?? null,
            evidence.expected ?? null,
          );
          record(actor, id, 'created');
          if (delegated) audit(actor, 'request:' + id, 'request-on-behalf');
          if (!delegated && allowance.automatic)
            decide(actor, id, 'approved', '', true);
          return status(actor, item);
        });
      },
    );

  registerRequestSearch(
    app,
    db,
    authorize,
    services.enabled,
    services.requestCovers,
  );
  registerPresets(app, db, services, authorize);

  app.post(path + '/withdraw', async (req) =>
    transaction(db, () => {
      const actor = authorize(req);
      const id = positive(body(req, 'id').id);
      if (
        !db
          .prepare(
            `UPDATE requests SET decision='withdrawn'
      WHERE id=? AND owner=? AND decision='pending'
        AND NOT EXISTS (SELECT 1 FROM followers WHERE requestId=requests.id)`,
          )
          .run(id, actor.id).changes
      )
        throw changed();
      record(actor, id, 'withdrawn');
      return { ok: true };
    }),
  );

  app.post(path + '/unfollow', async (req) =>
    transaction(db, () => {
      const actor = authorize(req);
      const id = positive(body(req, 'id').id);
      if (
        !db
          .prepare('DELETE FROM followers WHERE requestId=? AND userId=?')
          .run(id, actor.id).changes
      )
        throw changed();
      audit(actor, 'request:' + id, 'request-unfollow');
      return { ok: true };
    }),
  );

  for (const batch of [false, true])
    app.post(
      path + (batch ? '/batch' : '/decide'),
      { config: { rateLimit: { max: 50, timeWindow: 60000 } } },
      async (req) => {
        const actor = reviewer(req);
        const scheduled = Object.hasOwn(req.body ?? {}, 'delay');
        const options = !batch && Object.hasOwn(req.body ?? {}, 'preset');
        const input = body(
          req,
          batch ? 'ids' : 'id',
          'decision',
          'reason',
          ...(scheduled ? ['delay'] : []),
          ...(options ? ['preset', 'strict'] : []),
        );
        const ids = batch ? many(input.ids) : [positive(input.id)];
        const decision = input.decision;
        if (decision !== 'approved' && decision !== 'declined')
          throw new ApiError(400, 'Approve or decline the request.');
        const reason = note(input.reason, decision === 'declined');
        const advanced = () => {
          if (
            (scheduled || options) &&
            (!allowed(db, actor, 'advanced') || decision !== 'approved')
          )
            deny();
          if (
            (scheduled && !Object.hasOwn(requestDelays, input.delay)) ||
            (options && !['0', '1'].includes(input.strict))
          )
            throw new ApiError(400, 'Invalid delivery options.');
        };
        advanced();
        const presetId = input.preset ? positive(input.preset) : 0;
        const strict = input.strict === '1';
        if (presetId || strict) {
          assertRequestAllowed(db, ids[0]);
          await verifyOverride(db, services, ids[0], presetId, strict);
        }
        return transaction(db, () => {
          if (reviewer(req).id !== actor.id) deny();
          advanced();
          for (const id of ids) {
            if (decision === 'approved') {
              const context = db
                .prepare(
                  `SELECT c.scope,c.revision,r.owner,c.type FROM request_context c JOIN requests r ON r.id=c.requestId
          WHERE r.id=? AND r.decision='pending'`,
                )
                .get(id) as
                (Destination & { owner: number; type: string }) | undefined;
              if (!context) throw changed();
              const owner = member(context.owner);
              destination(services.config(), context);
              assertRequestAllowed(db, id);
              if (
                context.type.toLowerCase() === 'ep' &&
                !preferences(db).allowEP
              )
                throw changed();
              if (presetId || strict) {
                checkQuota(db, owner, context.type, id);
                if (presetId) presetFor(db, presetId, context);
                if (
                  !db
                    .prepare(
                      'UPDATE request_options SET presetId=?,requireEdition=? WHERE requestId=?',
                    )
                    .run(presetId || null, Number(strict), id).changes
                )
                  throw changed();
                record(actor, id, 'options');
              }
              if (scheduled && input.delay !== '0') {
                db.prepare(
                  'INSERT INTO request_options(requestId,delay) VALUES(?,?) ON CONFLICT(requestId) DO UPDATE SET delay=excluded.delay',
                ).run(id, Number(input.delay));
                record(
                  actor,
                  id,
                  'scheduled',
                  requestDelays[input.delay as keyof typeof requestDelays],
                );
              }
            }
            decide(actor, id, decision, reason);
          }
          return { ok: true };
        });
      },
    );

  app.post(
    path + '/options',
    { config: { rateLimit: { max: 10, timeWindow: 60000 } } },
    async (req) => {
      const actor = authorize(req, 'recent');
      const input = body(req, 'id', 'version', 'preset', 'strict', 'delay');
      const id = positive(input.id),
        version = positive(input.version);
      const presetId = input.preset ? positive(input.preset) : null;
      if (
        !['0', '1'].includes(input.strict) ||
        !Object.hasOwn(requestDelays, input.delay)
      )
        throw new ApiError(
          400,
          'Choose a delivery time and edition preference.',
        );
      const strict = Number(input.strict);
      const delay = Number(input.delay);
      function verify() {
        if (
          authorize(req, 'recent').id !== actor.id ||
          actor.role !== 'admin' ||
          !allowed(db, actor, 'advanced')
        )
          deny();
        const current = editableRequest(db, id);
        if (!current || current.version !== version) throw changed();
        if (
          current.delay === delay &&
          current.presetId === presetId &&
          current.requireEdition === strict
        )
          throw new ApiError(400, 'Choose a different delivery option first.');
        destination(services.config(), current);
        assertRequestAllowed(db, id);
        checkQuota(db, member(current.owner), current.type, id);
        if (current.type.toLowerCase() === 'ep' && !preferences(db).allowEP)
          throw changed();
        if (presetId) presetFor(db, presetId, current);
      }
      verify();
      await verifyOverride(db, services, id, presetId ?? 0, !!strict, true);
      return transaction(db, () => {
        verify();
        db.prepare(
          'UPDATE request_options SET version=version+1,presetId=?,requireEdition=?,delay=? WHERE requestId=?',
        ).run(presetId, strict, delay, id);
        db.prepare(
          'UPDATE request_context SET approvedBy=?,automatic=0 WHERE requestId=?',
        ).run(actor.id, id);
        db.prepare(
          "UPDATE jobs SET due=? WHERE requestId=? AND kind='submit' AND generation=1",
        ).run(Date.now() + delay * 3600000, id);
        record(actor, id, 'options');
        record(
          actor,
          id,
          'scheduled',
          requestDelays[input.delay as keyof typeof requestDelays],
        );
        return { ok: true };
      });
    },
  );
  app.post(path + '/retry', async (req) =>
    transaction(db, () => {
      const actor = authorize(req, 'recent');
      if (actor.role !== 'admin' || !allowed(db, actor, 'review')) deny();
      const id = positive(body(req, 'id').id);
      const row = db
        .prepare(
          `SELECT c.scope,c.revision,r.owner,c.type FROM requests r
      JOIN request_context c ON c.requestId=r.id JOIN request_preflight_failures f ON f.requestId=r.id
      LEFT JOIN request_progress p ON p.requestId=r.id
      LEFT JOIN request_options o ON o.requestId=r.id
      LEFT JOIN request_presets a ON a.id=o.presetId
      WHERE r.id=? AND r.decision='approved' AND r.processing='review' AND p.holdKey IS NULL
      AND p.download IS NULL AND (o.presetId IS NULL OR a.active=1)
      AND coalesce(p.state,'review') IN ('review','checking') AND NOT EXISTS(SELECT 1 FROM submission_steps WHERE requestId=r.id)`,
        )
        .get(id) as (Destination & { owner: number; type: string }) | undefined;
      if (!services.enabled || !row) throw changed();
      member(row.owner);
      destination(services.config(), row);
      assertRequestAllowed(db, id);
      if (row.type.toLowerCase() === 'ep' && !preferences(db).allowEP)
        throw changed();
      if (
        !db
          .prepare(
            `UPDATE jobs SET state='queued',due=? WHERE kind='submit' AND requestId=? AND generation=1 AND state='review' AND attempts=1`,
          )
          .run(Date.now(), id).changes
      )
        throw changed();
      db.prepare("UPDATE requests SET processing='queued' WHERE id=?").run(id);
      db.prepare(
        'UPDATE request_context SET approvedBy=?,automatic=0 WHERE requestId=?',
      ).run(actor.id, id);
      db.prepare(
        'DELETE FROM request_preflight_failures WHERE requestId=?',
      ).run(id);
      db.prepare(
        "UPDATE request_progress SET state='checking',due=0 WHERE requestId=?",
      ).run(id);
      record(actor, id, 'retry');
      return { ok: true };
    }),
  );

  function policy(): RequestPolicy {
    const rows = db
      .prepare(
        `SELECT u.id,u.username,coalesce(p.revision,0) revision,
      CASE WHEN a.userId IS NULL THEN 'off' ELSE coalesce(t.type,'both') END mode
      FROM users u LEFT JOIN auto_approval a ON a.userId=u.id LEFT JOIN request_auto_type t ON t.userId=u.id
      LEFT JOIN member_policy p ON p.userId=u.id WHERE u.enabled=1 ORDER BY u.username`,
      )
      .all() as {
      id: number;
      username: string;
      revision: number;
      mode: 'off' | 'both' | 'Album' | 'EP';
    }[];
    const rules = windows(db),
      limit = weeklyLimit(db);
    return {
      limit,
      rules,
      revision: digest(JSON.stringify([rules, limit, rows])),
      modes: Object.fromEntries(rows.map(({ id, mode }) => [id, mode])),
      members: rows.map(({ id, username, mode }) => ({
        id,
        username,
        automatic: mode !== 'off',
      })),
    };
  }
  app.post(path + '/windows', async (req) =>
    transaction(db, () => {
      const actor = authorize(req, 'recent');
      const input = body(req, 'revision', 'Album', 'AlbumDays', 'EP', 'EPDays');
      if (input.revision !== policy().revision) throw changed();
      for (const type of ['Album', 'EP']) {
        const days = positive(input[type + 'Days']);
        if (days > 365)
          throw new ApiError(400, 'Choose a window from 1 to 365 days.');
        const quota = input[type] === '' ? null : parseLimit(input[type]);
        db.prepare(
          'UPDATE request_windows SET days=?,quota=? WHERE type=?',
        ).run(days, quota, type);
      }
      audit(actor, 'requests', 'request-quota');
      return policy();
    }),
  );

  app.post(path + '/bulk-auto', async (req) =>
    transaction(db, () => {
      const actor = authorize(req, 'recent');
      const { revision, ids, mode } = body(req, 'revision', 'ids', 'mode');
      const initial = policy();
      if (initial.revision !== revision) throw changed();
      if (!['off', 'both', 'Album', 'EP'].includes(mode))
        throw new ApiError(400, 'Choose an approval rule.');
      for (const id of many(ids)) {
        const previous = initial.modes[id];
        if (!previous) deny();
        if (previous === mode) continue;
        editMember(db, actor, 'auto', {
          id: String(id),
          automatic: mode === 'off' ? '0' : '1',
        });
        if (mode === 'off') continue;
        if (previous !== 'off') {
          // Revoke only approvals outside the remaining release type.
          if (mode !== 'both')
            suspendApprovals(db, actor, id, {
              automatic: true,
              keepAutoType: mode,
            });
          db.prepare(
            'UPDATE member_policy SET revision=revision+1 WHERE userId=?',
          ).run(id);
          db.prepare('DELETE FROM sessions WHERE userId=?').run(id);
          audit(actor, 'user:' + id, 'request-grant-auto');
        }
        db.prepare('DELETE FROM request_auto_type WHERE userId=?').run(id);
        if (mode !== 'both')
          db.prepare('INSERT INTO request_auto_type VALUES(?,?)').run(id, mode);
      }
      return policy();
    }),
  );

  app.get(path + '/policy', async (req) => {
    authorize(req, 'admin');
    return policy();
  });
  app.post(path + '/quota', async (req) =>
    transaction(db, () => {
      const actor = authorize(req, 'recent');
      const guarded = Object.hasOwn(req.body ?? {}, 'revision');
      const { limit, revision } = body(
        req,
        'limit',
        ...(guarded ? ['revision'] : []),
      );
      if (guarded && revision !== policy().revision) throw changed();
      db.prepare('UPDATE settings SET weeklyLimit=? WHERE id=1').run(
        limit === '' ? null : parseLimit(limit),
      );
      audit(actor, 'requests', 'request-quota', limit || 'unlimited');
      return policy();
    }),
  );
  app.post(path + '/auto', async (req) =>
    transaction(db, () => {
      const actor = authorize(req, 'recent');
      const { userId, enabled } = body(req, 'userId', 'enabled');
      editMember(db, actor, 'auto', {
        id: String(positive(userId)),
        automatic: enabled,
      });
      return policy();
    }),
  );
}
