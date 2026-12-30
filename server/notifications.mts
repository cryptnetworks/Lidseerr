import { queuePersonal } from './member-schema.mts';
import { queueChannels } from './channels.mts';
import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type {
  Inbox,
  NotificationSettings,
  User,
} from '../shared/contracts.mts';
import { ApiError, body } from './auth.mts';
import { digest, transaction } from './database.mts';
import { secret } from './remote.mts';

type Event = Inbox['items'][number]['event'];
type Authorize = (
  req: FastifyRequest,
  level?: 'user' | 'staff' | 'admin' | 'recent',
) => User;
const route = '/api/v1/notifications';
const cancel =
  "UPDATE discord_delivery SET state='cancelled' WHERE state='queued'";

export function createNotificationTables(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE notification_settings(
      id INTEGER PRIMARY KEY CHECK(id=1),
      webhook TEXT, grace INTEGER NOT NULL DEFAULT 15 CHECK(grace BETWEEN 0 AND 1440)
    ) STRICT;
    INSERT INTO notification_settings(id) VALUES(1);
    CREATE TABLE notification_events(
      id INTEGER PRIMARY KEY, requestId INTEGER NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
      event TEXT NOT NULL CHECK(event IN ('approved','declined','hold','finished','recovered')),
      episode TEXT NOT NULL, firstSeen INTEGER NOT NULL, published INTEGER,
      UNIQUE(requestId,event,episode)
    ) STRICT;
    CREATE UNIQUE INDEX notification_completion ON notification_events(requestId)
      WHERE event IN ('finished','recovered');
    CREATE TABLE notification_inbox(
      id INTEGER PRIMARY KEY, userId INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      eventId INTEGER NOT NULL REFERENCES notification_events(id) ON DELETE CASCADE,
      seen INTEGER NOT NULL DEFAULT 0 CHECK(seen IN (0,1)), UNIQUE(userId,eventId)
    ) STRICT;
    CREATE INDEX notification_owner ON notification_inbox(userId,id);
    CREATE TABLE discord_delivery(
      eventId INTEGER PRIMARY KEY REFERENCES notification_events(id) ON DELETE CASCADE,
      destination TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','sending','sent','failed','uncertain','cancelled')),
      attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 5), due INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX discord_pending ON discord_delivery(state,due);
  `);
}

// Compare the complete operator-supplied string before URL parsing can
// normalize authority, path segments, escaped separators or query parameters.
function validate(url: string) {
  if (
    !/^https:\/\/discord\.com\/api\/webhooks\/[1-9]\d{16,19}\/[A-Za-z0-9_-]{32,128}$/.test(
      url,
    )
  )
    throw Error('Invalid Discord webhook configuration.');
  return digest(url);
}

export function loadWebhook(file: string) {
  try {
    const url = secret(file);
    validate(url);
    return url;
  } catch {
    throw Error('Check the owner-only Discord webhook file.');
  }
}

function config(db: DatabaseSync) {
  return db
    .prepare('SELECT grace,webhook FROM notification_settings WHERE id=1')
    .get() as {
    grace: number;
    webhook: string | null;
  };
}

// The caller's transaction owns both the request transition and the local
// inbox. Only the first publication captures recipients and queues delivery.
function publish(
  db: DatabaseSync,
  id: number,
  event: Event,
  now: number,
  episode = '',
) {
  const settings = config(db);
  db.prepare(
    `INSERT INTO notification_events(requestId,event,episode,firstSeen)
    VALUES(?,?,?,?) ON CONFLICT DO NOTHING`,
  ).run(id, event, episode, now);
  const at = event === 'hold' ? now - settings.grace * 60000 : now;
  const notice = db
    .prepare(
      `UPDATE notification_events SET published=?
    WHERE requestId=? AND event=? AND episode=? AND firstSeen<=? AND published IS NULL
    RETURNING id`,
    )
    .get(now, id, event, episode, at);
  if (!notice) return;
  db.prepare(
    `INSERT INTO notification_inbox(userId,eventId)
    SELECT id,? FROM users WHERE enabled=1 AND id IN (
      SELECT owner FROM requests WHERE id=? UNION SELECT userId FROM followers WHERE requestId=?)`,
  ).run(notice.id, id, id);
  for (const entry of db
    .prepare('SELECT id,userId FROM notification_inbox WHERE eventId=?')
    .all(notice.id))
    queuePersonal(
      db,
      Number(entry.userId),
      event,
      Number(entry.id),
      Number(notice.id),
      now,
    );
  queueChannels(db, Number(notice.id), event, now);
  if (settings.webhook && (event === 'hold' || event === 'recovered')) {
    // A recovery message belongs only to an alert actually sent to staff.
    if (
      event === 'recovered' &&
      !db
        .prepare(
          `SELECT 1 FROM discord_delivery d
      JOIN notification_events n ON n.id=d.eventId
      WHERE n.requestId=? AND n.episode=? AND n.event='hold' AND d.state IN ('sending','sent') AND d.destination=?`,
        )
        .get(id, episode, settings.webhook)
    )
      return;
    db.prepare(
      'INSERT INTO discord_delivery(eventId,due,destination) VALUES(?,?,?)',
    ).run(notice.id, now, settings.webhook);
  }
}

export function notifyDecision(
  db: DatabaseSync,
  id: number,
  event: 'approved' | 'declined',
  now: number,
) {
  publish(db, id, event, now);
}

export function notifyProgress(
  db: DatabaseSync,
  id: number,
  event: 'hold' | 'finished',
  now: number,
  holdKey?: string,
) {
  if (
    db
      .prepare(
        "SELECT 1 FROM notification_events WHERE requestId=? AND event IN ('finished','recovered')",
      )
      .get(id)
  )
    return;
  const episode = holdKey ? digest(holdKey) : '';
  if (event === 'hold') {
    if (episode) publish(db, id, 'hold', now, episode);
    return;
  }
  db.prepare(
    `${cancel} AND eventId IN (
      SELECT id FROM notification_events WHERE requestId=? AND event='hold')`,
  ).run(id);
  publish(db, id, episode ? 'recovered' : 'finished', now, episode);
}

function inbox(db: DatabaseSync, userId: number): Inbox {
  const visible = `FROM notification_inbox i
      JOIN notification_events n ON n.id=i.eventId
      JOIN requests r ON r.id=n.requestId JOIN album_snapshots s ON s.id=r.snapshotId
      WHERE i.userId=@user AND (r.owner=@user OR EXISTS (
        SELECT 1 FROM followers WHERE userId=@user AND requestId=r.id))`;
  const unread = db
    .prepare('SELECT count(*) AS n ' + visible + ' AND i.seen=0')
    .get({ user: userId })!.n;
  const rows = db
    .prepare(
      `SELECT i.id,s.title,s.artist,n.event,n.published AS time,i.seen
    ${visible} ORDER BY i.id DESC LIMIT 100`,
    )
    .all({ user: userId }) as (Omit<Inbox['items'][number], 'read'> & {
    seen: number;
  })[];
  return {
    unread: Number(unread),
    items: rows.map(({ seen, ...row }) => ({ ...row, read: !!seen })),
  };
}

type Outcome = 'sent' | 'failed' | 'uncertain' | 'queued';
async function dispatch(
  url: string,
  event: 'hold' | 'recovered',
  attempt: number,
  send: typeof fetch,
): Promise<{ state: Outcome; delay?: number }> {
  const content =
    event === 'hold'
      ? 'Lidseerr detected a persistent album matching issue. Check Import Assistance.'
      : 'Lidseerr verified an import after an album matching issue.';
  try {
    const response = await send(url, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
    });
    void response.body?.cancel().catch(() => {});
    if (response.ok) return { state: 'sent' };
    // Only an explicit rate-limit refusal proves it is safe to retry.
    if (response.status === 429) {
      const wait = Number(response.headers.get('retry-after') ?? 0);
      if (attempt === 5 || !Number.isFinite(wait) || wait < 0 || wait > 86400)
        return { state: 'failed' };
      return {
        state: 'queued',
        delay: Math.ceil(Math.max(wait * 1000, 5000 * 2 ** (attempt - 1))),
      };
    }
    if (
      response.status >= 400 &&
      response.status < 500 &&
      response.status !== 408
    )
      return { state: 'failed' };
  } catch {
    // URLs, exceptions and responses may contain credentials.
  }
  return { state: 'uncertain' };
}

// Single-process worker. Persist 'sending' first, so a crash cannot replay an
// ambiguous delivery. The remote operation runs outside all SQLite locks.
export async function deliverNotification(
  db: DatabaseSync,
  url: string,
  send: typeof fetch = fetch,
  clock = Date.now,
) {
  const hook = validate(url);
  const job = transaction(db, () => {
    if (config(db).webhook !== hook) return;
    const row = db
      .prepare(
        `SELECT n.id,n.event,n.requestId,n.episode,d.attempts FROM discord_delivery d
      JOIN notification_events n ON n.id=d.eventId
      WHERE d.state='queued' AND d.destination=? AND d.due<=? ORDER BY d.due,d.eventId LIMIT 1`,
      )
      .get(hook, clock()) as
      | {
          id: number;
          event: 'hold' | 'recovered';
          requestId: number;
          episode: string;
          attempts: number;
        }
      | undefined;
    if (!row) return;
    if (
      row.event === 'recovered' &&
      !db
        .prepare(
          `SELECT 1 FROM discord_delivery d
      JOIN notification_events n ON n.id=d.eventId
      WHERE n.requestId=? AND n.episode=? AND n.event='hold' AND d.state='sent'`,
        )
        .get(row.requestId, row.episode)
    ) {
      db.prepare(
        "UPDATE discord_delivery SET state='cancelled' WHERE eventId=?",
      ).run(row.id);
      return;
    }
    db.prepare(
      "UPDATE discord_delivery SET state='sending',attempts=attempts+1 WHERE eventId=?",
    ).run(row.id);
    return row;
  });
  if (!job) return 'idle';
  const result = await dispatch(url, job.event, job.attempts + 1, send);
  return transaction(db, () => {
    const stale =
      config(db).webhook !== hook ||
      (job.event === 'hold' &&
        db
          .prepare(
            "SELECT 1 FROM notification_events WHERE requestId=? AND event IN ('finished','recovered')",
          )
          .get(job.requestId));
    const state =
      stale && result.state === 'queued' ? 'cancelled' : result.state;
    db.prepare(
      "UPDATE discord_delivery SET state=?,due=? WHERE eventId=? AND state='sending'",
    ).run(state, clock() + (result.delay ?? 0), job.id);
    return state;
  });
}

export function registerNotifications(
  app: FastifyInstance,
  db: DatabaseSync,
  authorize: Authorize,
  webhook?: string,
  send: typeof fetch = fetch,
) {
  const hook = webhook ? validate(webhook) : null;
  function disable() {
    db.exec(`UPDATE notification_settings SET webhook=NULL;
      ${cancel};
      UPDATE discord_delivery SET state='uncertain' WHERE state='sending'`);
  }
  transaction(db, () => {
    db.exec(
      "UPDATE discord_delivery SET state='uncertain' WHERE state='sending'",
    );
    if (!hook || config(db).webhook !== hook) disable();
  });

  function settings(): NotificationSettings {
    const { grace, webhook } = config(db);
    const counts = db
      .prepare(
        `SELECT
      count(*) FILTER (WHERE state IN ('queued','sending')) AS queued,
      count(*) FILTER (WHERE state='failed') AS failed,
      count(*) FILTER (WHERE state='uncertain') AS uncertain
      FROM discord_delivery`,
      )
      .get() as Pick<NotificationSettings, 'queued' | 'failed' | 'uncertain'>;
    return {
      configured: !!hook,
      enabled: !!hook && hook === webhook,
      grace,
      ...counts,
    };
  }
  app.get(route, async (req) => inbox(db, authorize(req).id));
  app.post(route + '/open', async (req) => {
    const actor = authorize(req);
    const { id } = body(req, 'id');
    if (!/^[1-9]\d*$/.test(id))
      throw new ApiError(400, 'Choose a notification.');
    const entry = db
      .prepare(
        `SELECT n.requestId FROM notification_inbox i JOIN notification_events n ON n.id=i.eventId JOIN requests r ON r.id=n.requestId WHERE i.id=? AND i.userId=? AND (r.owner=? OR EXISTS (SELECT 1 FROM followers WHERE requestId=r.id AND userId=?))`,
      )
      .get(id, actor.id, actor.id, actor.id);
    if (!entry) throw new ApiError(404, 'Request no longer available.');
    return entry;
  });
  app.post(route + '/read', async (req) =>
    transaction(db, () => {
      const actor = authorize(req);
      const { id } = body(req, 'id');
      if (id === 'all')
        db.prepare(
          'UPDATE notification_inbox SET seen=1 WHERE userId=? AND seen=0',
        ).run(actor.id);
      else if (
        !/^[1-9]\d*$/.test(id) ||
        !Number.isSafeInteger(Number(id)) ||
        !db
          .prepare(
            'UPDATE notification_inbox SET seen=1 WHERE userId=? AND id=?',
          )
          .run(actor.id, Number(id)).changes
      )
        throw new ApiError(404, 'Notification unavailable.');
      return inbox(db, actor.id);
    }),
  );
  app.get(route + '/settings', async (req) => {
    authorize(req, 'admin');
    return settings();
  });
  app.post(route + '/settings', async (req) =>
    transaction(db, () => {
      const actor = authorize(req, 'recent');
      const { enabled, grace } = body(req, 'enabled', 'grace');
      if (
        !['0', '1'].includes(enabled) ||
        !/^(0|[1-9]\d{0,3})$/.test(grace) ||
        Number(grace) > 1440
      )
        throw new ApiError(
          400,
          'Choose a grace period from 0 to 1440 minutes.',
        );
      if (enabled === '1' && !hook)
        throw new ApiError(
          409,
          'Configure the staff webhook on the server first.',
        );
      if (enabled === '0') disable();
      db.prepare(
        'UPDATE notification_settings SET webhook=?,grace=? WHERE id=1',
      ).run(enabled === '1' ? hook : null, Number(grace));
      db.prepare(
        "INSERT INTO events VALUES('notifications',?,?,'staff-alerts',?)",
      ).run(
        Date.now(),
        actor.username,
        enabled === '1' ? 'enabled' : 'disabled',
      );
      return settings();
    }),
  );

  if (!webhook) return;
  let running: Promise<unknown> | undefined;
  let timer: ReturnType<typeof setInterval>;
  app.addHook('onReady', async () => {
    timer = setInterval(() => {
      if (!running)
        running = deliverNotification(db, webhook, send)
          .catch(() =>
            console.error('{"event":"notification_worker_unavailable"}'),
          )
          .finally(() => {
            running = undefined;
          });
    }, 5000);
    timer.unref();
  });
  app.addHook('preClose', async () => {
    clearInterval(timer);
    await running;
  });
}
