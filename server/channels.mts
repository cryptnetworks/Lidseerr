import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  channelEvents,
  providers,
  type ChannelEvent,
  type ChannelState,
  type Provider,
} from '../shared/channels.mts';
import type { User } from '../shared/contracts.mts';
import { ApiError, body } from './auth.mts';
import { transaction } from './database.mts';
import { loadPrivate, savePrivate } from './connection-store.mts';
import {
  RateLimited,
  sendChannel,
  validateChannel,
} from './channel-adapters.mts';

type Settings = Record<string, string>;
type Channel = {
  provider: Provider;
  revision: number;
  enabled: number;
  events: string;
  credential: string | null;
};
type Job = Channel & { eventId: number; event: ChannelEvent; attempts: number };
const path = '/api/v1/channels';
const invalidate = `UPDATE channel_delivery SET state=CASE WHEN state='sending' THEN 'uncertain' ELSE 'cancelled' END
 WHERE state IN ('sending','queued')`;

export function createChannelTables(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE channels(
      provider TEXT PRIMARY KEY, revision INTEGER NOT NULL CHECK(revision>0),
      enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
      events TEXT NOT NULL CHECK(json_valid(events) AND json_type(events)='array'),
      credential TEXT UNIQUE,
      CHECK((provider='Web Push' AND credential IS NULL) OR
        (provider<>'Web Push' AND credential IS NOT NULL AND length(credential)=64))
    ) STRICT;
    CREATE TABLE channel_delivery(
      eventId INTEGER NOT NULL REFERENCES notification_events(id) ON DELETE CASCADE,
      provider TEXT NOT NULL REFERENCES channels(provider), revision INTEGER NOT NULL,
      state TEXT NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','sending','sent','failed','uncertain','cancelled')),
      attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 5),
      due INTEGER NOT NULL, PRIMARY KEY(eventId,provider)
    ) STRICT;
    CREATE INDEX channel_pending ON channel_delivery(state,due);
    CREATE INDEX channel_counts ON channel_delivery(provider,state);
  `);
}

// Called in the same transaction as first publication to the local inbox.
export function queueChannels(
  db: DatabaseSync,
  eventId: number,
  event: ChannelEvent,
  now: number,
) {
  if (event === 'finished' || event === 'recovered') {
    db.prepare(
      `${invalidate} AND eventId IN (
      SELECT id FROM notification_events WHERE event='hold' AND requestId=(
        SELECT requestId FROM notification_events WHERE id=?))`,
    ).run(eventId);
  }
  db.prepare(
    `INSERT INTO channel_delivery(eventId,provider,revision,due)
    SELECT n.id,c.provider,c.revision,? FROM channels c JOIN notification_events n
      ON n.id=? AND n.event=? AND n.published IS NOT NULL
    WHERE c.enabled=1 AND EXISTS (SELECT 1 FROM json_each(c.events) WHERE value=n.event)
    ON CONFLICT(eventId,provider) DO NOTHING`,
  ).run(now, eventId, event);
}

function selected(raw: string): ChannelEvent[] {
  try {
    const values: unknown = JSON.parse(raw);
    if (
      Array.isArray(values) &&
      new Set(values).size === values.length &&
      values.every((v) => channelEvents.includes(v))
    )
      return values;
  } catch {
    /* Parser errors may include submitted data. */
  }
  throw new ApiError(400, 'Choose valid notification events.');
}

function settings(raw: string, provider: Provider): Settings {
  try {
    if (Buffer.byteLength(raw) <= 8192) {
      const value: unknown = JSON.parse(raw);
      if (
        value &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        Object.values(value).every((v) => typeof v === 'string')
      ) {
        const config = value as Settings;
        if (!Object.keys(config).length) return config;
        validateChannel(provider, config);
        return config;
      }
    }
  } catch {
    /* Never echo credentials or provider diagnostics. */
  }
  throw new ApiError(400, 'Check the notification settings.');
}

function current(db: DatabaseSync, fields: Settings) {
  const provider = providers.find((p) => p === fields.provider);
  if (!provider) throw new ApiError(400, 'Choose a notification channel.');
  const row = db
    .prepare('SELECT * FROM channels WHERE provider=?')
    .get(provider) as Channel | undefined;
  const revision = row?.revision ?? 0;
  if (String(revision) !== fields.revision)
    throw new ApiError(409, 'This channel changed. Refresh and try again.');
  return { provider, revision, credential: row?.credential };
}

function snapshot(db: DatabaseSync): ChannelState {
  const rows = db
    .prepare(
      `SELECT c.provider,c.enabled,c.revision,c.events,
    count(*) FILTER(WHERE d.state IN ('queued','sending')) queued,
    count(*) FILTER(WHERE d.state='sent') sent,
    count(*) FILTER(WHERE d.state='failed') failed,
    count(*) FILTER(WHERE d.state='uncertain') uncertain
    FROM channels c LEFT JOIN channel_delivery d USING(provider) GROUP BY c.provider`,
    )
    .all();
  return {
    channels: providers.map((provider) => {
      const row = rows.find((r) => r.provider === provider);
      return {
        provider,
        revision: Number(row?.revision ?? 0),
        configured: !!row,
        enabled: row?.enabled === 1,
        events: row ? selected(String(row.events)) : ['hold', 'recovered'],
        queued: Number(row?.queued ?? 0),
        sent: Number(row?.sent ?? 0),
        failed: Number(row?.failed ?? 0),
        uncertain: Number(row?.uncertain ?? 0),
      };
    }),
  };
}

function saved(
  dir: string | undefined,
  provider: Provider,
  credential?: string | null,
): Settings {
  if (provider === 'Web Push') return {};
  if (dir && credential) {
    try {
      const config = settings(
        loadPrivate(dir, 'channel:' + provider, credential),
        provider,
      );
      if (Object.keys(config).length) return config;
    } catch {
      /* Missing, inaccessible or invalid private file. */
    }
  }
  throw new ApiError(503, 'Check the saved notification settings.');
}

export function registerChannels(
  app: FastifyInstance,
  db: DatabaseSync,
  authorize: (req: FastifyRequest, level: 'admin' | 'recent') => User,
  dir?: string,
  push?: (event: ChannelEvent | 'test') => Promise<void>,
  send: typeof sendChannel = sendChannel,
) {
  const testing = new Set<Provider>();
  function dispatch(provider: Provider, credential?: string | null) {
    if (provider === 'Web Push') {
      if (!push) throw new ApiError(503, 'Web Push is unavailable.');
      return push;
    }
    const config = saved(dir, provider, credential);
    return (event: ChannelEvent | 'test') => send(provider, config, event);
  }
  function audit(
    user: User,
    provider: Provider,
    action: 'channel.save' | 'channel.test',
    outcome: string,
  ) {
    db.prepare(
      'INSERT INTO events(key,time,actor,action,outcome) VALUES(?,?,?,?,?)',
    ).run(provider, Date.now(), user.username, action, outcome);
  }
  app.get(path, async (req) => {
    authorize(req, 'admin');
    return snapshot(db);
  });
  app.post(path + '/save', { bodyLimit: 24576 }, async (req) => {
    const actor = authorize(req, 'recent');
    const fields = body(
      req,
      'provider',
      'revision',
      'enabled',
      'events',
      'settings',
    );
    const events = selected(fields.events);
    if (
      !['0', '1'].includes(fields.enabled) ||
      (!events.length && fields.enabled === '1')
    )
      throw new ApiError(400, 'Enabled channels require at least one event.');
    const enabled = Number(fields.enabled);
    let staged: ReturnType<typeof savePrivate> | undefined;
    try {
      transaction(db, () => {
        const { provider, revision, credential } = current(db, fields);
        const config = settings(fields.settings, provider);
        if (provider === 'Web Push' && enabled && !push)
          throw new ApiError(503, 'Web Push is unavailable.');
        if (provider !== 'Web Push') {
          if (Object.keys(config).length) {
            if (!dir)
              throw new ApiError(
                503,
                'Private notification storage is unavailable.',
              );
            staged = savePrivate(
              dir,
              'channel:' + provider,
              JSON.stringify(config),
              credential ?? undefined,
            );
          } else if (!credential)
            throw new ApiError(400, 'Provide notification settings first.');
          else if (enabled) saved(dir, provider, credential);
        }
        db.prepare(
          `INSERT INTO channels(provider,revision,enabled,events,credential) VALUES(?,?,?,?,?)
          ON CONFLICT(provider) DO UPDATE SET revision=excluded.revision, enabled=excluded.enabled,
          events=excluded.events, credential=excluded.credential`,
        ).run(
          provider,
          revision + 1,
          enabled,
          JSON.stringify(events),
          staged?.credential ?? credential ?? null,
        );
        db.prepare(invalidate + ' AND provider=?').run(provider);
        audit(
          actor,
          provider,
          'channel.save',
          enabled ? 'enabled' : 'disabled',
        );
      });
    } catch (error) {
      staged?.rollback();
      if (error instanceof ApiError) throw error;
      throw new ApiError(503, 'Could not save notification settings.');
    }
    staged?.committed();
    return snapshot(db);
  });

  app.post(
    path + '/test',
    { config: { rateLimit: { max: 10, timeWindow: 60000 } } },
    async (req) => {
      const actor = authorize(req, 'recent');
      const fields = body(req, 'provider', 'revision');
      const { provider, revision, credential } = current(db, fields);
      if (!revision) throw new ApiError(409, 'Save this channel first.');
      if (testing.has(provider))
        throw new ApiError(409, 'A test is already in progress.');
      const deliver = dispatch(provider, credential);
      audit(actor, provider, 'channel.test', 'requested');
      testing.add(provider);
      let success = false;
      try {
        await deliver('test');
        success = true;
      } catch {
        /* Do not forward provider response bodies. */
      } finally {
        testing.delete(provider);
      }
      audit(actor, provider, 'channel.test', success ? 'success' : 'failed');
      if (authorize(req, 'recent').id !== actor.id)
        throw new ApiError(403, 'Access denied.');
      current(db, fields);
      if (!success)
        throw new ApiError(
          502,
          'Delivery was not confirmed. Check the destination before trying again.',
        );
      return snapshot(db);
    },
  );

  // A process exit after dispatch cannot prove whether the provider accepted it.
  db.exec(`${invalidate} AND (state='sending' OR NOT EXISTS
    (SELECT 1 FROM channels c WHERE c.provider=channel_delivery.provider
      AND c.revision=channel_delivery.revision AND c.enabled=1))`);
  let running = false;
  async function tick(at?: number) {
    if (running) return;
    running = true;
    const clock = at === undefined ? Date.now : () => at;
    try {
      const job = transaction(db, () => {
        const row = db
          .prepare(
            `SELECT c.*, d.eventId,d.attempts,n.event FROM channel_delivery d
          JOIN channels c ON c.provider=d.provider AND c.revision=d.revision AND c.enabled=1
          JOIN notification_events n ON n.id=d.eventId
          WHERE d.state='queued' AND d.due<=? AND d.attempts<5
          ORDER BY d.due,d.eventId LIMIT 1`,
          )
          .get(clock()) as Job | undefined;
        if (row)
          db.prepare(
            `UPDATE channel_delivery SET state='sending',attempts=attempts+1
          WHERE eventId=? AND provider=?`,
          ).run(row.eventId, row.provider);
        return row;
      });
      if (!job) return;
      const { eventId, provider, revision, credential, event, attempts } = job;
      let state = 'failed',
        due = clock();
      try {
        const deliver = dispatch(provider, credential);
        state = 'uncertain';
        await deliver(event);
        state = 'sent';
      } catch (error) {
        // An explicit refusal is the only safe reason to retry a dispatched alert.
        if (error instanceof RateLimited) {
          const delay = Math.max(
            5 * 2 ** attempts,
            error.retryAfterSeconds ?? 0,
          );
          state = attempts < 4 && delay <= 86400 ? 'queued' : 'failed';
          due = clock() + delay * 1000;
        }
      }
      db.prepare(
        `UPDATE channel_delivery SET state=?,due=? WHERE state='sending'
        AND eventId=? AND provider=? AND revision=?`,
      ).run(state, due, eventId, provider, revision);
    } finally {
      running = false;
    }
  }
  return { tick };
}
