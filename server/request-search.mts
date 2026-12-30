import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { User, RequestItem } from '../shared/contracts.mts';
import type {
  Entry,
  RecentRequests,
  RequestPage,
  RequestView,
} from '../shared/request-parity.mts';
import { allowed } from './access.mts';
import { ApiError, body, deny } from './auth.mts';
import { progressFor } from './progress.mts';
import { preferences } from './preferences.mts';
import { allowance, editableRequest } from './request-extensions.mts';
import { requestBlocked } from './list-policy.mts';
import { preflightPhases, type PreflightPhase } from './submission.mts';

const path = '/api/v1/requests';
const states = ['pending', 'approved', 'declined', 'withdrawn'];
const phases = [
  'queued',
  'review',
  'submitted',
  'waiting',
  'finished',
  'hold',
  'checking',
  'searching',
  'downloading',
  'processing',
];
const order = {
  newest: 'r.created DESC,r.id DESC',
  oldest: 'r.created,r.id',
  title: 's.title COLLATE NOCASE, r.id DESC',
  artist: 's.artist COLLATE NOCASE, r.id DESC',
  requester: 'u.username COLLATE NOCASE,r.id DESC',
  state: 'r.decision,coalesce(p.state,r.processing),r.id DESC',
};
const scope = {
  mine: '(r.owner=@me OR f.userId IS NOT NULL)',
  review: "r.decision='pending'",
  delivery: "r.decision='approved'",
  history: '1',
};
const joins = ` FROM requests r
  JOIN album_snapshots s ON s.id=r.snapshotId AND s.releaseGroup=r.releaseGroup
  JOIN request_context c ON c.requestId=r.id
  LEFT JOIN followers f ON f.requestId=r.id AND f.userId=@me
  LEFT JOIN users u ON u.id=r.owner
  LEFT JOIN request_progress p ON p.requestId=r.id`;
export function registerRequestSearch(
  app: FastifyInstance,
  db: DatabaseSync,
  authorize: (req: FastifyRequest) => User,
  enabled: boolean,
  requestCovers?: () => Map<string, string>,
) {
  app.get('/api/v1/navigation', async (req) => {
    const user = authorize(req);
    return {
      ...(allowed(db, user, 'request') && { quota: allowance(db, user).quota }),
      ...(allowed(db, user, 'review') && {
        pending: Number(
          db
            .prepare('SELECT count(*) n' + joins + ' WHERE ' + scope.review)
            .get({ me: user.id })!.n,
        ),
      }),
      ...(allowed(db, user, 'manageIssues') && {
        issues: Number(
          db
            .prepare('SELECT count(*) n FROM music_issues WHERE resolved=0')
            .get()!.n,
        ),
      }),
    };
  });
  app.get(path + '/shelf', async (req): Promise<RecentRequests> => {
    const actor = authorize(req);
    const recent = allowed(db, actor, 'recent')
      ? (db
          .prepare(
            `SELECT r.id,s.title,s.artist,s.artistMbid,r.releaseGroup AS "group",r.decision,r.processing
      ${joins} WHERE ${scope.mine} ORDER BY r.created DESC,r.id DESC LIMIT 5`,
          )
          .all({ me: actor.id }) as (RecentRequests['recent'][number] & {
          artistMbid: string;
        })[])
      : [];
    const covers = recent.length ? requestCovers?.() : undefined;
    return {
      recent: recent.map(({ artistMbid, ...item }) => ({
        ...item,
        art: covers?.get(artistMbid + ':' + item.group),
      })),
      ...(allowed(db, actor, 'review') && {
        pending: Number(
          db
            .prepare('SELECT count(*) n' + joins + ' WHERE ' + scope.review)
            .get({ me: actor.id })!.n,
        ),
      }),
      ...(allowed(db, actor, 'history') && {
        delivery: Number(
          db
            .prepare(
              'SELECT count(*) n' +
                joins +
                ' WHERE ' +
                scope.delivery +
                " AND r.processing IS NOT 'finished'",
            )
            .get({ me: actor.id })!.n,
        ),
      }),
    };
  });
  function page(
    actor: User,
    view: RequestView,
    input?: Record<string, string>,
  ): RequestPage {
    if (!Object.hasOwn(scope, view))
      throw new ApiError(400, 'Unknown request view.');
    const staff = view !== 'mine';
    if (staff && !allowed(db, actor, view === 'review' ? 'review' : 'history'))
      deny();
    const {
      query = '',
      state = '',
      kind = '',
      sort = view === 'review' ? 'oldest' : 'newest',
      page = '1',
      id = '',
      requester = '',
    } = input ?? {};
    if (
      !Object.hasOwn(order, sort) ||
      (sort === 'requester' && !staff) ||
      !/^[1-9]\d{0,7}$/.test(page) ||
      (id && (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id)))) ||
      (requester &&
        (view !== 'history' ||
          !/^[1-9]\d*$/.test(requester) ||
          !Number.isSafeInteger(Number(requester)))) ||
      query.length > 100 ||
      /\p{C}/u.test(query) ||
      !['', 'Album', 'EP'].includes(kind) ||
      !['', ...states, ...phases].includes(state)
    )
      throw new ApiError(400, 'Invalid request filters.');
    const filters = [scope[view]];
    const params: Record<string, string | number> = { me: actor.id };
    if (id) {
      filters.push('r.id=@id');
      params.id = Number(id);
    }
    if (requester) {
      filters.push('r.owner=@requester');
      params.requester = Number(requester);
    }
    if (query.trim()) {
      params.query = query.trim();
      filters.push(`(instr(lower(s.title),lower(@query)) OR instr(lower(s.artist),lower(@query))
        OR CAST(r.id AS TEXT)=@query ${staff ? ' OR instr(lower(u.username),lower(@query))' : ''})`);
    }
    if (kind) {
      filters.push('c.type=@kind COLLATE NOCASE');
      params.kind = kind;
    }
    if (state) {
      filters.push(
        states.includes(state)
          ? 'r.decision=@state'
          : state === 'submitted'
            ? "r.decision='approved' AND r.processing=@state"
            : `r.decision='approved' AND CASE WHEN r.processing='finished' THEN 'finished'
      WHEN r.processing='queued' AND coalesce(p.state,'checking')='checking' THEN 'queued'
      WHEN p.state IS NULL AND r.processing='submitted' THEN 'searching'
      ELSE coalesce(p.state,r.processing) END=@state`,
      );
      params.state = state;
    }
    const from = joins + ' WHERE ' + filters.join(' AND ');
    const total = Number(db.prepare('SELECT count(*) n' + from).get(params)!.n);
    const size = 20,
      pages = Math.max(1, Math.ceil(total / size)),
      current = Math.min(Number(page), pages);
    const rows = db
      .prepare(
        `
      SELECT r.id,s.title,s.artist,r.releaseGroup AS "group",s.artistMbid,c.type,r.created,
        s.observed AS observedAt,r.decision,r.processing,
        CASE WHEN r.owner=@me THEN 'owner' WHEN f.userId IS NOT NULL THEN 'following' ELSE 'other' END AS relation,
        CASE WHEN @staff THEN u.username END AS requester,
        CASE WHEN @staff THEN u.id END AS requesterId,
        CASE WHEN @staff AND o.createdBy<>coalesce((SELECT sender FROM transfers WHERE requestId=r.id ORDER BY id LIMIT 1),r.owner)
          THEN creator.username END AS onBehalfBy,
        CASE WHEN @staff THEN o.release END AS release,
        CASE WHEN @staff THEN a.name END AS preset,
        CASE WHEN @staff AND r.processing='review' THEN x.phase END AS preflightPhase,
        t.percent,t.eta,
        o.requireEdition, s.lidarrAlbumId IS NOT NULL AS local,
        CASE WHEN r.processing='queued' AND o.delay>0 THEN j.due END AS scheduled,
        (r.owner=@me AND r.decision='pending' AND NOT EXISTS
          (SELECT 1 FROM followers WHERE requestId=r.id)) AS canWithdraw,
        (r.processing='review' AND j.attempts=1 AND j.state='review' AND p.holdKey IS NULL
          AND p.download IS NULL AND (o.presetId IS NULL OR a.active=1)
          AND coalesce(p.state,'review') IN ('review','checking') AND
          x.requestId IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM submission_steps WHERE requestId=r.id)) AS retry
      ${joins}
      LEFT JOIN request_options o ON o.requestId=r.id
      LEFT JOIN request_transfers t ON t.requestId=r.id
      LEFT JOIN request_preflight_failures x ON x.requestId=r.id
      LEFT JOIN request_presets a ON a.id=o.presetId
      LEFT JOIN users creator ON creator.id=o.createdBy
      LEFT JOIN jobs j ON j.requestId=r.id AND j.kind='submit' AND j.generation=1
      WHERE ${filters.join(' AND ')}
      ORDER BY ${order[sort as keyof typeof order]} LIMIT @size OFFSET @offset
    `,
      )
      .all({
        ...params,
        staff: Number(staff),
        size,
        offset: (current - 1) * size,
      }) as (Omit<
      RequestItem,
      'history' | 'canWithdraw' | 'requester' | 'progress'
    > & {
      artistMbid: string;
      canWithdraw: number;
      requester: string | null;
      requesterId: number | null;
      onBehalfBy: string | null;
      retry: number;
      preflightPhase: PreflightPhase | null;
      percent: number | null;
      eta: number | null;
      scheduled: number | null;
      release: string | null;
      preset: string | null;
      local: number;
      requireEdition: number | null;
    })[];
    const covers = rows.length ? requestCovers?.() : undefined;
    const history = db.prepare(
      'SELECT time,action,reason FROM request_history WHERE requestId=? ORDER BY rowid',
    );
    const transfers =
      view === 'history'
        ? db.prepare(`SELECT s.username AS sender, r.username AS recipient, a.username AS actor,t.transferred
      FROM transfers t JOIN users s ON t.sender=s.id JOIN users r ON t.recipient=r.id JOIN users a ON t.actor=a.id
      WHERE t.requestId=? ORDER BY t.id`)
        : undefined;
    const schedule = preferences(db);
    const items: Entry[] = rows.map(
      ({
        canWithdraw,
        requester,
        requesterId,
        onBehalfBy,
        retry,
        preflightPhase,
        percent,
        eta,
        scheduled,
        release,
        preset,
        local,
        requireEdition,
        ...item
      }) => {
        const progress =
          item.decision === 'approved'
            ? progressFor(db, item.id, item.processing, schedule)
            : undefined;
        const active = progress?.state === 'downloading' && !progress.stale;
        const chain = transfers?.all(item.id) as Entry['transfers'];
        const editable =
          staff &&
          actor.role === 'admin' &&
          item.processing === 'queued' &&
          editableRequest(db, item.id);
        return {
          ...item,
          art: covers?.get(item.artistMbid + ':' + item.group),
          ...(chain?.length && { transfers: chain }),
          ...(editable && {
            edit: {
              version: editable.version,
              delay: editable.delay,
              presetId: editable.presetId,
            },
          }),
          ...(preflightPhase &&
            Object.hasOwn(preflightPhases, preflightPhase) && {
              preflight: preflightPhases[preflightPhase],
            }),
          ...(active && percent !== null && { percent }),
          ...(active && eta !== null && eta > Date.now() && { eta }),
          canWithdraw: !!canWithdraw,
          ...(requester && { requester }),
          ...(requesterId && view === 'history' && { requesterId }),
          ...(onBehalfBy && { onBehalfBy }),
          ...(staff && { local: !!local, requireEdition: !!requireEdition }),
          ...(release && { release }),
          ...(preset && { preset }),
          ...(scheduled && scheduled > Date.now() && { scheduled }),
          ...(staff &&
            retry &&
            enabled &&
            !requestBlocked(db, item.id) &&
            actor.role === 'admin' && { canRetry: true }),
          ...(view === 'review' &&
            requestBlocked(db, item.id) && {
              blocked: 'This release is blocked by library policy.',
            }),
          ...(progress && { progress }),
          history: history.all(item.id) as RequestItem['history'],
        };
      },
    );
    return {
      items,
      total,
      page: current,
      pages,
      enabled,
      ...allowance(db, actor),
    };
  }
  app.get(path, async (req) => page(authorize(req), 'mine'));
  for (const view of ['review', 'delivery', 'history'] as const)
    app.get(path + '/' + view, async (req) => page(authorize(req), view));
  app.post(path + '/query', async (req) => {
    const actor = authorize(req);
    const { view, ...filters } = body(
      req,
      'view',
      'sort',
      'state',
      'kind',
      'query',
      'page',
      'id',
      ...(Object.hasOwn(req.body ?? {}, 'requester') ? ['requester'] : []),
    );
    return page(actor, view as RequestView, filters);
  });
}
