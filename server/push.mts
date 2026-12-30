import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  generateVAPIDKeys,
  sendNotification,
  type VapidKeys,
  type PushSubscription,
} from 'web-push';
import type { ChannelEvent } from '../shared/channels.mts';
import type { User } from '../shared/contracts.mts';
import { channelMessage } from './channel-adapters.mts';
import { ApiError, body } from './auth.mts';
import { transaction } from './database.mts';
import {
  loadPrivate,
  savePrivate,
  removePrivate,
} from './connection-store.mts';

const route = '/api/v1/push';
const limits = { config: { rateLimit: { max: 10, timeWindow: 60000 } } };
export function validatePush(sub: PushSubscription) {
  // A subscription is a capability URL. Only browser push services may receive the payload.
  if (
    typeof sub.endpoint !== 'string' ||
    sub.endpoint.length > 2048 ||
    !/^https:\/\/(?:fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|(?:[a-z0-9-]+\.)?push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)\/[a-zA-Z0-9_~%+./:=-]+$/.test(
      sub.endpoint,
    ) ||
    new URL(sub.endpoint).href !== sub.endpoint ||
    !/^B[\w-]{86}$/.test(sub.keys.p256dh) ||
    !/^[\w-]{22}$/.test(sub.keys.auth)
  )
    throw new ApiError(400, 'Unsupported browser push subscription.');
}
export function pushKeys(
  db: DatabaseSync,
  dir: string,
  create = false,
): VapidKeys | undefined {
  const row = db.prepare('SELECT credential FROM push_key WHERE id=1').get();
  if (row)
    return JSON.parse(loadPrivate(dir, 'push:vapid', String(row.credential)));
  if (!create) return;
  const next = generateVAPIDKeys();
  const saved = savePrivate(dir, 'push:vapid', JSON.stringify(next));
  try {
    db.prepare('INSERT INTO push_key VALUES(1,?)').run(saved.credential);
  } catch (err) {
    saved.rollback();
    throw err;
  }
  saved.committed();
  return next;
}
export function registerPush(
  app: FastifyInstance,
  db: DatabaseSync,
  authorize: (req: FastifyRequest, level: 'admin' | 'recent') => User,
  dir: string | undefined,
  origin: string,
  send = sendNotification,
) {
  if (!dir) return;
  const purpose = (id: number) => 'push:subscription:' + id;
  const existing = (id: number) =>
    db.prepare('SELECT * FROM push_subscriptions WHERE userId=?').get(id);
  const keys = () => pushKeys(db, dir);
  function audit(user: User, action: string) {
    db.prepare("INSERT INTO events VALUES('push',?,?,?,'success')").run(
      Date.now(),
      user.username,
      action,
    );
  }
  app.get(route, async (req) => ({
    subscribed: existing(authorize(req, 'admin').id)?.active === 1,
  }));
  app.post(route + '/key', limits, async (req) => {
    authorize(req, 'recent');
    body(req);
    return { publicKey: pushKeys(db, dir, true)!.publicKey };
  });
  app.post(route + '/subscribe', limits, async (req) => {
    const user = authorize(req, 'recent');
    const { endpoint, p256dh, auth, publicKey } = body(
      req,
      'endpoint',
      'p256dh',
      'auth',
      'publicKey',
    );
    if (!publicKey || keys()?.publicKey !== publicKey)
      throw new ApiError(409, 'Refresh and subscribe again.');
    const sub = { endpoint, keys: { p256dh, auth } };
    validatePush(sub);
    const saved = savePrivate(
      dir,
      purpose(user.id),
      JSON.stringify(sub),
      existing(user.id)?.credential as string | undefined,
    );
    try {
      transaction(db, () => {
        db.prepare(
          'INSERT OR REPLACE INTO push_subscriptions VALUES(?,?,1)',
        ).run(user.id, saved.credential);
        audit(user, 'push.subscribe');
      });
    } catch (err) {
      saved.rollback();
      throw err;
    }
    saved.committed();
    return { subscribed: true };
  });
  app.post(route + '/unsubscribe', limits, async (req) => {
    const user = authorize(req, 'recent');
    body(req);
    const previous = existing(user.id);
    if (previous) {
      const cleanup = removePrivate(
        dir,
        purpose(user.id),
        String(previous.credential),
      );
      transaction(db, () => {
        db.prepare('DELETE FROM push_subscriptions WHERE userId=?').run(
          user.id,
        );
        audit(user, 'push.unsubscribe');
      });
      cleanup();
    }
    return { subscribed: false };
  });
  return async (event: ChannelEvent | 'test') => {
    const key = keys();
    const rows = db
      .prepare(
        "SELECT userId,credential FROM push_subscriptions JOIN users ON users.id=userId WHERE active=1 AND enabled=1 AND role='admin'",
      )
      .all();
    if (!key || !rows.length) throw Error('No Web Push subscriptions.');
    const results = await Promise.allSettled(
      rows.map(async (row) => {
        const sub: PushSubscription = JSON.parse(
          loadPrivate(dir, purpose(Number(row.userId)), String(row.credential)),
        );
        validatePush(sub);
        try {
          await send(sub, channelMessage(event), {
            vapidDetails: {
              ...key,
              subject: origin.startsWith('https:')
                ? origin
                : 'mailto:admin@localhost.invalid',
            },
            TTL: 300,
            timeout: 8000,
          });
          return true;
        } catch (err) {
          if (
            [404, 410].includes(
              Number((err as { statusCode?: unknown })?.statusCode),
            )
          )
            db.prepare(
              'UPDATE push_subscriptions SET active=0 WHERE credential=?',
            ).run(row.credential);
          return false;
        }
      }),
    );
    if (results.some((x) => x.status === 'rejected' || !x.value))
      throw Error('Incomplete Web Push delivery.');
  };
}
