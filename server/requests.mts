import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type {
  AlbumStatus,
  Music,
  Quota,
  RequestItem,
  RequestList,
  RequestPolicy,
  RequestState,
  User,
} from '../shared/contracts.mts';
import { ApiError, body, deny } from './auth.mts';
import { transaction } from './database.mts';
import { notifyDecision } from './notifications.mts';
import { progressFor } from './progress.mts';
import { enqueue } from './jobs.mts';

type Destination = { scope: string; revision: number };
type Services = {
  resolve(input: Record<string, string>): Music;
  verify(item: Music): Promise<AlbumStatus>;
  config(): Destination | undefined;
  enabled: boolean;
};
type Authorize = (
  req: FastifyRequest,
  level?: 'user' | 'staff' | 'admin' | 'recent',
) => User;
const week = 7 * 86400000;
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

  function weeklyLimit() {
    return db.prepare('SELECT weeklyLimit FROM settings WHERE id=1').get()!
      .weeklyLimit as number | null;
  }

  function quota(actor: User): Quota {
    const max = weeklyLimit();
    const count = db
      .prepare('SELECT count(*) AS n FROM requests WHERE owner=? AND created>?')
      .get(actor.id, Date.now() - week)!.n as number;
    return {
      limit: max,
      remaining: max === null ? null : Math.max(0, max - count),
      automatic: !!db
        .prepare('SELECT 1 FROM auto_approval WHERE userId=?')
        .get(actor.id),
    };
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

  function status(actor: User, group: string): RequestState {
    return {
      active: active(actor, group),
      quota: quota(actor),
      configured: !!services.config(),
      enabled: services.enabled,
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
    if (approved && !enqueue(db, 'submit', id, 1)) throw changed();
  }

  app.post(path + '/status', async (req) => {
    const actor = authorize(req);
    const item = services.resolve(body(req, ...keys));
    if (item.kind !== 'album' || !item.mbid)
      throw new ApiError(400, 'Select a Lidarr album.');
    return status(actor, item.mbid);
  });

  app.post(
    path + '/create',
    { config: { rateLimit: { max: 60, timeWindow: 60000 } } },
    async (req) => {
      const actor = authorize(req);
      const { follow, ...selection } = body(req, ...keys, 'follow');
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
        if (authorize(req).id !== actor.id) deny();
        const existing = active(actor, group);
        if (requested && requested !== existing?.id) throw changed();
        if (existing) {
          if (existing.relation === 'other') {
            db.prepare(
              'INSERT INTO followers(requestId,userId,created) VALUES(?,?,?)',
            ).run(existing.id, actor.id, Date.now());
            audit(actor, 'request:' + existing.id, 'request-follow');
          }
          return status(actor, group);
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
        const allowance = quota(actor);
        if (allowance.remaining === 0)
          throw new ApiError(429, 'No requests left in the last seven days.');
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
            .run(group, snapshot, actor.id, Date.now()).lastInsertRowid,
        );
        db.prepare(
          'INSERT INTO request_context(requestId,scope,revision,type) VALUES(?,?,?,?)',
        ).run(id, config.scope, config.revision, type);
        record(actor, id, 'created');
        if (allowance.automatic) decide(actor, id, 'approved', '', true);
        return status(actor, group);
      });
    },
  );

  function list(
    actor: User,
    page: 'mine' | 'review' | 'delivery',
  ): RequestList {
    const review = page !== 'mine';
    const rows = db
      .prepare(
        `
      SELECT r.id,s.title,s.artist,r.releaseGroup AS "group",c.type,r.created,
        s.observed AS observedAt,r.decision,r.processing,
        CASE WHEN r.owner=@me THEN 'owner' WHEN f.userId IS NOT NULL THEN 'following' ELSE 'other' END AS relation,
        CASE WHEN @review THEN u.username END AS requester,
        (r.owner=@me AND r.decision='pending' AND NOT EXISTS
          (SELECT 1 FROM followers WHERE requestId=r.id)) AS canWithdraw
      FROM requests r JOIN album_snapshots s ON s.id=r.snapshotId
      JOIN request_context c ON c.requestId=r.id
      LEFT JOIN followers f ON f.requestId=r.id AND f.userId=@me
      LEFT JOIN users u ON u.id=r.owner
      WHERE CASE WHEN @delivery THEN r.decision='approved'
        WHEN @review THEN r.decision='pending'
        ELSE r.owner=@me OR f.userId IS NOT NULL END
      ORDER BY CASE WHEN @review THEN r.id ELSE -r.id END
    `,
      )
      .all({
        me: actor.id,
        review: Number(review),
        delivery: Number(page === 'delivery'),
      }) as (Omit<
      RequestItem,
      'history' | 'canWithdraw' | 'requester' | 'progress'
    > & {
      canWithdraw: number;
      requester: string | null;
    })[];
    const history = db.prepare(
      'SELECT time,action,reason FROM request_history WHERE requestId=? ORDER BY rowid',
    );
    const items = rows.map(({ canWithdraw, requester, ...item }) => ({
      ...item,
      canWithdraw: !!canWithdraw,
      ...(review && requester ? { requester } : {}),
      ...(item.decision === 'approved'
        ? { progress: progressFor(db, item.id, item.processing) }
        : {}),
      history: history.all(item.id) as RequestItem['history'],
    }));
    return { items, quota: quota(actor), enabled: services.enabled };
  }

  app.get(path, async (req) => list(authorize(req), 'mine'));
  app.get(path + '/review', async (req) =>
    list(authorize(req, 'staff'), 'review'),
  );
  app.get(path + '/delivery', async (req) =>
    list(authorize(req, 'staff'), 'delivery'),
  );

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

  app.post(path + '/decide', async (req) =>
    transaction(db, () => {
      const actor = authorize(req, 'staff');
      const input = body(req, 'id', 'decision', 'reason');
      const id = positive(input.id);
      const decision = input.decision;
      if (decision !== 'approved' && decision !== 'declined')
        throw new ApiError(400, 'Approve or decline the request.');
      const reason = note(input.reason, decision === 'declined');
      if (decision === 'approved') {
        const context = db
          .prepare(
            `SELECT c.scope,c.revision FROM requests r
        JOIN request_context c ON c.requestId=r.id JOIN users u ON u.id=r.owner
        WHERE r.id=? AND r.decision='pending' AND u.enabled=1`,
          )
          .get(id) as Destination | undefined;
        if (!context) throw changed();
        destination(services.config(), context);
      }
      decide(actor, id, decision, reason);
      return { ok: true };
    }),
  );

  function policy(): RequestPolicy {
    const members = db
      .prepare(
        `SELECT u.id,u.username,a.userId IS NOT NULL AS automatic
      FROM users u LEFT JOIN auto_approval a ON a.userId=u.id
      WHERE u.enabled=1 ORDER BY u.username`,
      )
      .all() as { id: number; username: string; automatic: number }[];
    return {
      limit: weeklyLimit(),
      members: members.map(({ id, username, automatic }) => ({
        id,
        username,
        automatic: !!automatic,
      })),
    };
  }

  app.get(path + '/policy', async (req) => {
    authorize(req, 'admin');
    return policy();
  });
  app.post(path + '/quota', async (req) =>
    transaction(db, () => {
      const actor = authorize(req, 'recent');
      const { limit } = body(req, 'limit');
      if (limit !== '' && !/^(0|[1-9]\d{0,2}|1000)$/.test(limit))
        throw new ApiError(400, 'Enter 0–1000, or leave blank for unlimited.');
      db.prepare('UPDATE settings SET weeklyLimit=? WHERE id=1').run(
        limit === '' ? null : Number(limit),
      );
      audit(actor, 'requests', 'request-quota', limit || 'unlimited');
      return policy();
    }),
  );
  app.post(path + '/auto', async (req) =>
    transaction(db, () => {
      const actor = authorize(req, 'recent');
      const { userId, enabled } = body(req, 'userId', 'enabled');
      const id = positive(userId);
      if (enabled !== '0' && enabled !== '1')
        throw new ApiError(400, 'Invalid grant.');
      if (!db.prepare('SELECT 1 FROM users WHERE id=? AND enabled=1').get(id))
        deny();
      const change =
        enabled === '1'
          ? db.prepare(
              'INSERT INTO auto_approval(userId) VALUES(?) ON CONFLICT(userId) DO NOTHING',
            )
          : db.prepare('DELETE FROM auto_approval WHERE userId=?');
      if (change.run(id).changes) {
        db.prepare('DELETE FROM sessions WHERE userId=?').run(id);
        audit(
          actor,
          'user:' + id,
          enabled === '1' ? 'request-grant-auto' : 'request-revoke-auto',
        );
      }
      return policy();
    }),
  );
}
