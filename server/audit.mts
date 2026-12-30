import { providers } from '../shared/channels.mts';
import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ApiError, body } from './auth.mts';
import { digest } from './database.mts';

const day = 86400000;
const route = '/api/v1/events';
const categories = {
  access: [
    'join',
    'permissions',
    'member-created',
    'invite',
    'revoke',
    'disable',
    'password-change',
    'administrator-recovery',
    'grant-admin',
    'grant-moderator',
    'grant-listener',
    'request-grant-auto',
    'request-revoke-auto',
    'member-quota',
  ],
  configuration: [
    'request-preset',
    'maintenance-run',
    'maintenance-cancel',
    'maintenance-schedule',
    'release-check',
    'block-create',
    'block-remove',
    'finish-setup',
    'channel.save',
    'channel.test',
    'push.subscribe',
    'push.unsubscribe',
    'metadata.save',
    'metadata.test',
    'preferences',
    'clear-cache',
    'request-quota',
    'staff-alerts',
    ...['Lidarr', 'Plex', 'Jellyfin', 'Navidrome'].flatMap((source) =>
      [
        'test',
        'configure',
        'rotate',
        'disconnect',
        'schedule',
        'scan',
        'cancel-scan',
      ].map((action) => action + '-' + source),
    ),
  ],
  requests: [
    'request-transfer',
    'request-options',
    'request-scheduled',
    'request-retry',
    'request-on-behalf',
    'issue-create',
    'issue-edit',
    'issue-comment',
    'issue-link',
    'issue-resolve',
    'issue-reopen',
    'request-created',
    'request-approved',
    'request-auto-approved',
    'request-declined',
    'request-withdrawn',
    'request-follow',
    'request-unfollow',
    'request-review',
    'album-submission',
  ],
  imports: ['scan', 'detect', 'recheck', 'progress-check'],
};
const actions = new Map(
  Object.entries(categories).flatMap(([category, names]) =>
    names.map((name) => [name, category] as const),
  ),
);
const outcomes = new Set([
  'success',
  'failed',
  'stale',
  'busy',
  'unavailable',
  'requested',
  'conflict',
  'complete',
  'partial',
  'enabled',
  'disabled',
  'inherit',
  'unlimited',
  'checking',
  'searching',
  'downloading',
  'processing',
  'waiting',
  'review',
  'hold',
  'submitted',
  'finished',
  'imported',
  'unknown',
  'none',
  'path',
  'unmatched',
  'missing',
  'metadata',
  'similarity',
  'multiple',
]);
// Old builds called the monitor "worker". Keep ambiguous legacy rows for the
// full audit period if a real account could have performed the action.
const automated = `(actor='@worker' OR (actor='worker' AND NOT EXISTS
  (SELECT 1 FROM users WHERE username='worker')))`;
const operational = `(${automated} AND action IN ('progress-check','detect','recheck','scan-Plex','scan-Jellyfin','scan-Navidrome'))`;
const errors = ['failed', 'unavailable'];
const warnings = [
  'hold',
  'stale',
  'busy',
  'conflict',
  'review',
  'unknown',
  'partial',
  'missing',
  'unmatched',
  'path',
  'similarity',
  'multiple',
  'metadata',
];
function windows(now: number) {
  return { audit: now - 90 * day, operations: now - 30 * day };
}
export function pruneEvents(db: DatabaseSync, now: number) {
  db.prepare(
    `DELETE FROM events WHERE time<@audit
    OR (time<@operations AND ${operational})`,
  ).run(windows(now));
}

type Row = {
  seq: number;
  actor: string;
  action: string | null;
  outcome: string | null;
  time: number;
  key: string | null;
  linked: number | null;
  hold: string | null;
  automatic: number;
};
type Filter = {
  category: string;
  actor: string;
  request: string;
  before: string;
  severity?: string;
  query?: string;
};
const all: Filter = { category: '', actor: '', request: '', before: '' };
function decimal(s: string) {
  return /^[1-9]\d*$/.test(s) && Number.isSafeInteger(Number(s));
}

function entity(db: DatabaseSync, row: Row, action: string) {
  const key = typeof row.key === 'string' ? row.key : '';
  if (
    action === 'detect' ||
    action === 'recheck' ||
    action === 'progress-check'
  ) {
    const hold = action === 'progress-check' ? row.hold : key;
    const episode =
      typeof hold === 'string' && hold
        ? 'Hold ' + digest('episode:' + hold).slice(0, 10)
        : '';
    const id = action === 'progress-check' ? requestNumber(key) : row.linked;
    return (
      [id ? 'Request #' + id : '', episode].filter(Boolean).join(' · ') ||
      'Import'
    );
  }
  if (action === 'scan') return 'Import queue';
  if (action === 'request-preset')
    return key.startsWith('preset:') && decimal(key.slice(7))
      ? 'Preset #' + key.slice(7)
      : 'Preset';
  if (action.startsWith('maintenance-')) return 'Housekeeping';
  if (action === 'release-check') return 'Installation';
  if (action === 'invite' || action === 'revoke') return 'Invitation';
  if (
    action.startsWith('channel.') &&
    providers.some((provider) => provider === key)
  )
    return key;
  if (action === 'staff-alerts') return 'Staff alerts';
  if (action === 'request-quota') return 'Weekly limit';
  if (actions.get(action) === 'configuration') return 'Setup';
  if (actions.get(action) === 'access') {
    const id = key.replace(/^user:/, '');
    const account = decimal(id)
      ? db.prepare('SELECT username FROM users WHERE id=?').get(Number(id))
      : undefined;
    const name = account?.username;
    return username(name) ? 'Account · ' + name : 'Account';
  }
  if (actions.get(action) === 'requests') {
    const id = requestNumber(key);
    return id ? 'Request #' + id : 'Request';
  }
  return 'System';
}

function username(name: unknown): name is string {
  return typeof name === 'string' && /^[a-z0-9_.-]{3,40}$/i.test(name);
}
function requestNumber(key: string) {
  return key.startsWith('request:') && decimal(key.slice(8))
    ? Number(key.slice(8))
    : undefined;
}

function project(db: DatabaseSync, row: Row) {
  const action = row.action && actions.has(row.action) ? row.action : 'other';
  const category = row.automatic
    ? 'operations'
    : (actions.get(action) ?? 'other');
  const quota = ['request-quota', 'member-quota'].includes(action);
  const raw = typeof row.outcome === 'string' ? row.outcome : '';
  const actor =
    row.actor === '@worker' || username(row.actor) ? row.actor : 'Unknown';
  const outcome =
    action !== 'other' &&
    (outcomes.has(raw) || (quota && /^(0|[1-9]\d{0,2}|1000)$/.test(raw)))
      ? raw
      : 'redacted';
  return {
    time: row.time,
    actor,
    action,
    outcome,
    category,
    severity: errors.includes(outcome)
      ? 'error'
      : warnings.includes(outcome)
        ? 'warning'
        : 'info',
    entity: entity(db, row, action),
  };
}

function page(db: DatabaseSync, filter: Filter, size: number) {
  const {
    category,
    actor,
    request,
    before,
    severity = '',
    query = '',
  } = filter;
  if (
    (category &&
      category !== 'operations' &&
      !Object.hasOwn(categories, category)) ||
    (actor && !username(actor) && actor !== '@worker') ||
    (before && !decimal(before)) ||
    (request && !decimal(request)) ||
    !['', 'info', 'warning', 'error'].includes(severity) ||
    query.length > 64 ||
    /\p{C}/u.test(query)
  )
    throw new ApiError(
      400,
      'Use a valid activity filter and up to 64 search characters.',
    );
  const now = Date.now();
  // Search only known event codes and outcomes, never an upstream body,
  // private reference or arbitrary text from an unrecognized legacy event.
  const normalize = (value: string) =>
    value.toLowerCase().replace(/[._-]/g, ' ').trim();
  const term = normalize(query);
  const matches = (value: string) => normalize(value).includes(term);
  // Filter on the displayed principal, never an arbitrary legacy actor string.
  const rows = db
    .prepare(
      `
    WITH recent AS (
      SELECT rowid AS seq,key,time,actor,action,outcome,
        ${operational} AS automatic,
        CASE WHEN ${automated} OR (actor='worker' AND action='album-submission') THEN '@worker'
          WHEN action='administrator-recovery' AND actor='local-operator' THEN 'local-operator'
          ELSE (SELECT username FROM users WHERE username=events.actor) END AS principal
      FROM events WHERE time BETWEEN @audit AND @now AND (@before=0 OR rowid<@before)
    )
    SELECT e.seq,e.key,e.time,e.action,e.outcome,e.principal AS actor,e.automatic,
      episode.requestId AS linked,progress.holdKey AS hold
    FROM recent e
    LEFT JOIN request_progress episode ON e.action IN ('recheck','detect') AND episode.holdKey=e.key
    LEFT JOIN request_progress progress ON e.action='progress-check'
      AND progress.requestId=CAST(substr(e.key,9) AS INTEGER) AND e.key='request:'||progress.requestId
    WHERE (e.time>=@operations OR e.automatic IS NOT 1)
      AND (@category='' OR (@category='operations' AND e.automatic=1)
        OR (e.automatic IS NOT 1 AND e.action IN (SELECT value FROM json_each(@actions))))
      AND (@actor='' OR e.principal=@actor COLLATE NOCASE)
      AND (@request=0 OR e.key='request:'||CAST(@request AS INTEGER) OR episode.requestId=@request)
      AND (@term='' OR e.action IN (SELECT value FROM json_each(@matched))
        OR (e.action IN (SELECT value FROM json_each(@known)) AND e.outcome IN (SELECT value FROM json_each(@outcomes))))
      AND (@level='' OR @level=CASE
        WHEN e.action IS NULL OR e.action NOT IN (SELECT value FROM json_each(@known)) THEN 'info'
        WHEN e.outcome IN (SELECT value FROM json_each(@errors)) THEN 'error'
        WHEN e.outcome IN (SELECT value FROM json_each(@warnings)) THEN 'warning' ELSE 'info' END)
    ORDER BY e.seq DESC LIMIT @limit
  `,
    )
    .all({
      ...windows(now),
      now,
      before: Number(before),
      actor,
      request: Number(request),
      category,
      level: severity,
      term,
      errors: JSON.stringify(errors),
      warnings: JSON.stringify(warnings),
      known: JSON.stringify([...actions.keys()]),
      matched: JSON.stringify([...actions.keys()].filter(matches)),
      outcomes: JSON.stringify([...outcomes].filter(matches)),
      actions: JSON.stringify(
        categories[category as keyof typeof categories] ?? [],
      ),
      limit: size + 1,
    }) as Row[];
  return {
    items: rows.slice(0, size).map((row) => project(db, row)),
    next: rows.length > size ? String(rows[size - 1].seq) : '',
  };
}

export function registerAudit(
  app: FastifyInstance,
  db: DatabaseSync,
  authorize: (req: FastifyRequest, level: 'admin') => unknown,
) {
  app.get(route, async (req) => {
    authorize(req, 'admin');
    return page(db, all, 50).items.map(({ time, actor, action, outcome }) => ({
      time,
      actor,
      action,
      outcome,
    }));
  });
  function filtered(req: FastifyRequest, limit: number) {
    authorize(req, 'admin');
    const { category, actor, request, before, severity, query } = body(
      req,
      'category',
      'actor',
      'request',
      'before',
      ...['query', 'severity'].filter((key) =>
        Object.hasOwn(req.body ?? {}, key),
      ),
    );
    return page(
      db,
      { category, actor, request, before, severity, query },
      limit,
    );
  }
  app.post(route + '/filter', async (req) => filtered(req, 25));
  app.post(
    route + '/export',
    { config: { rateLimit: { max: 6, timeWindow: 60000 } } },
    async (req) => {
      const result = filtered(req, 250);
      return {
        truncated: !!result.next,
        events: result.items.map(
          ({ time, action, category, severity, outcome }) => ({
            time,
            category,
            severity,
            action,
            outcome,
          }),
        ),
      };
    },
  );
}
