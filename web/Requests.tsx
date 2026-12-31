import { useState, useMemo } from 'react';
import {
  ArrowPathIcon,
  CheckIcon,
  InboxIcon,
  QueueListIcon,
  FunnelIcon,
  PlusIcon,
  BellIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { Cover } from './Cover.tsx';
import { request } from './api.mts';
import { translate as t } from './locale.mts';
import { can } from '../shared/access.mts';
import {
  PresetPolicy,
  DeliveryOptions,
  EditDelivery,
} from './request-presets.tsx';
import {
  BatchReview,
  Schedule,
  WindowPolicy,
  ApprovalPolicy,
  OnBehalf,
  type Act,
  type PolicyAction,
} from './request-controls.tsx';
import {
  type Entry as RequestItem,
  type RequestDetails as RequestState,
  type RequestPage as RequestData,
  type ExtendedPolicy as RequestPolicy,
  type Budget,
} from '../shared/request-parity.mts';
import { notifyRequests, type OpenRequests } from './request-discovery.tsx';
export { RequestPicker, RequestShelf } from './request-discovery.tsx';
import {
  Button,
  ImportStatus,
  LoadingSpinner,
  Timestamp,
} from './components/Controls.tsx';
import { usePanel } from './Panel.tsx';
import type {
  Session,
  Quota,
  AlbumStatus,
  Music,
} from '../shared/contracts.mts';

type Props = { session: Session };
const labels = {
  mine: 'My Requests',
  review: 'Review queue',
  delivery: 'Delivery',
  history: 'All history',
  policy: 'Request policy',
};
type ListView = Exclude<keyof typeof labels, 'policy'>;
type PolicyProps = Props & { accountsChanged: () => void };
type Assistance = { openImports: (id?: number) => void };
export function Requests({
  session,
  accountsChanged,
  openImports,
  requestMusic,
  initialView = 'mine',
  initialRequest,
  openRequests,
}: PolicyProps &
  Assistance & {
    requestMusic: () => void;
    initialView?: ListView;
    initialRequest?: number;
    openRequests?: OpenRequests;
  }) {
  const sections = (Object.keys(labels) as (keyof typeof labels)[]).filter(
    (name) =>
      name === 'mine' ||
      (name === 'policy'
        ? session.user.role === 'admin'
        : can(session.user, name === 'review' ? 'review' : 'history')),
  );
  const [chosen, open] = useState<keyof typeof labels>(initialView);
  const tab = sections.includes(chosen) ? chosen : 'mine';
  const [lookup, selectId] = useState(initialRequest);
  return (
    <div className="request-page">
      <div className="discover-top">
        <h1>{t(labels[tab])}</h1>
        <Button className="primary" onClick={requestMusic}>
          <PlusIcon /> {t('Request music')}
        </Button>
      </div>
      {sections.length > 1 && (
        <div className="tabs" role="group" aria-label="Request views">
          {sections.map((name) => (
            <Button
              key={name}
              aria-pressed={tab === name}
              onClick={() => {
                open(name);
                selectId(undefined);
                if (name !== 'policy') openRequests?.(name);
              }}
            >
              {t(labels[name])}
            </Button>
          ))}
        </div>
      )}
      {tab === 'policy' ? (
        <Policy session={session} accountsChanged={accountsChanged} />
      ) : (
        <RequestList
          key={tab}
          session={session}
          view={tab}
          initialRequest={lookup}
          clearRequest={() => {
            selectId(undefined);
            openRequests?.(tab);
          }}
          openImports={openImports}
        />
      )}
    </div>
  );
}

function age(value: number) {
  const minutes = Math.floor((Date.now() - value) / 60000);
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return minutes + ' min ago';
  if (minutes < 1440) return Math.floor(minutes / 60) + ' hr ago';
  const days = Math.floor(minutes / 1440);
  return days === 1 ? '1 day ago' : days + ' days ago';
}

function allowance(q: Quota) {
  return q.limit === null
    ? 'Unlimited album requests'
    : q.remaining + ' of ' + q.limit + ' requests remaining · Rolling 7 days';
}
function Budgets({ budgets, reset }: { budgets: Budget[]; reset?: number }) {
  return (
    <>
      {reset && (
        <p className="hint">
          Next weekly slot <Timestamp value={reset} />
        </p>
      )}
      {budgets
        .filter((rule) => rule.limit !== null)
        .map((rule) => (
          <p key={rule.type}>
            {rule.type} · {rule.remaining} of {rule.limit} remaining in{' '}
            {rule.days} {rule.days === 1 ? 'day' : 'days'}
            {rule.reset && (
              <>
                {' '}
                · Next slot <Timestamp value={rule.reset} />
              </>
            )}
          </p>
        ))}
    </>
  );
}
function Paused() {
  return (
    <p className="request-paused">
      Delivery to Lidarr is paused. Approved requests stay queued.
    </p>
  );
}
export function AlbumAction({
  item,
  session,
  status,
}: Props & { item: Music; status: AlbumStatus }) {
  const fields = useMemo(
    () => ({
      source: 'Lidarr',
      id: item.id,
      group: item.mbid ?? '',
      artist: item.artistMbid ?? '',
    }),
    [item],
  );
  const { data, busy, feedback, change, error, reload } =
    usePanel<RequestState>(session, 'requests/status', { body: fields });
  if (!data || error) return <div className="album-action">{feedback}</div>;
  const { active, quota, configured, enabled } = data;
  const budget = data.budgets?.find(
    (rule) => rule.type.toLowerCase() === item.type?.toLowerCase(),
  );
  const available = budget?.remaining !== 0 && quota.remaining !== 0;
  const follow = active?.relation === 'other';
  const tracking = active && !follow;
  const eligible =
    configured &&
    status.profile === 'allowed' &&
    (status.state === 'partial' || status.state === 'missing');
  if (!tracking && (data.blocked || !can(session.user, 'request')))
    return (
      <div className="album-action" role="status">
        {data.blocked ||
          'Your account cannot request music. Ask an administrator.'}
      </div>
    );
  if (!active && configured && !eligible)
    return (
      <div className="album-action" role="status">
        {status.state === 'imported'
          ? 'This album is already in Lidarr.'
          : status.reason === 'ambiguous'
            ? 'Lidarr found conflicting releases. Ask staff to check the monitored edition.'
            : status.reason === 'identity'
              ? 'The artist and release group could not be matched in Lidarr.'
              : status.profile === 'excluded'
                ? 'Requests for this release are excluded by the Lidarr profile.'
                : status.profile === 'unsupported'
                  ? 'Only albums and EPs can be requested.'
                  : 'Request unavailable until Lidarr confirms the release and profile. Recheck or ask an administrator.'}
      </div>
    );
  if (!active && eligible) {
    const hint =
      data.allowEP === false && item.type?.toLowerCase() === 'ep'
        ? 'EP requests are turned off for this library.'
        : data.allowPartial === false && status.state === 'partial'
          ? 'Requests for partially imported albums are turned off. Ask staff to check the missing tracks.'
          : undefined;
    if (hint)
      return (
        <div className="album-action" role="status">
          {hint}
        </div>
      );
  }
  const action = follow
    ? 'Follow progress'
    : status.state === 'partial'
      ? 'Request completion'
      : 'Request album';
  return (
    <div className="album-action">
      <div role="status">
        {active && (
          <p>
            <b>{t(decisions[active.decision])}</b> ·{' '}
            {tracking
              ? active.relation === 'owner'
                ? 'Your request'
                : 'Following'
              : 'Already requested'}
          </p>
        )}
        {tracking ? (
          <p>
            <a href={'#requests/mine/' + active.id}>
              Track progress in My Requests
            </a>
          </p>
        ) : follow ? (
          <p>Following this request uses no allowance.</p>
        ) : !configured ? (
          <p>
            {session.user.role === 'admin' ? (
              <>
                <a href="#setup">Finish Lidarr setup</a> to enable requests.
              </>
            ) : (
              'Ask an administrator to finish Lidarr setup to enable requests.'
            )}
          </p>
        ) : (
          eligible && (
            <p>
              {allowance(quota)}
              {quota.automatic ? ' · Auto-approval enabled' : ''}
              {!available && ' · Your request limit has been reached.'}
            </p>
          )
        )}
        {!active && eligible && (
          <Budgets reset={data.reset} budgets={budget ? [budget] : []} />
        )}
        {!enabled && configured && (active || eligible) && <Paused />}
        {!active && eligible && status.state === 'partial' && (
          <p>
            Staff will need to check the existing files before another search.
          </p>
        )}
      </div>
      {!active && eligible && session.user.role === 'admin' && !busy && (
        <OnBehalf session={session} item={item} saved={reload} />
      )}
      {(follow || (!active && eligible && available)) && (
        <Button
          className="primary"
          disabled={busy}
          onClick={() =>
            void change(async () => {
              const saved = await request<RequestState>(
                'requests/create',
                session,
                {
                  ...fields,
                  follow: follow ? String(active.id) : '',
                },
              );
              notifyRequests();
              return saved;
            })
          }
        >
          {busy ? (
            <LoadingSpinner label="Saving…" />
          ) : (
            <>
              {follow ? <BellIcon /> : <PlusIcon />}
              {t(action)}
            </>
          )}
        </Button>
      )}
    </div>
  );
}

const decisions = {
  pending: 'Pending review',
  approved: 'Approved',
  declined: 'Declined',
  withdrawn: 'Withdrawn',
};
const progress = {
  queued: 'Queued',
  submitted: 'Submitted to Lidarr',
  checking: 'Checking status',
  searching: 'Searching',
  downloading: 'Downloading',
  processing: 'Processing files',
  waiting: 'Waiting for files',
  review: 'Needs staff review',
  hold: 'Import under review',
  finished: 'Finished',
};
const library = {
  unknown: 'Unknown',
  missing: 'Missing',
  partial: 'Partial import',
  imported: 'In Lidarr',
};
function Progress({ entry }: { entry: RequestItem }) {
  const check = entry.progress;
  const state =
    entry.processing === 'queued' && check?.state === 'checking'
      ? 'queued'
      : (check?.state ?? entry.processing);
  if (!state) return null;
  return (
    <div className="tracking">
      <dl>
        <div>
          <dt>Processing</dt>
          <dd>
            {state === 'hold' ? <ImportStatus state="hold" /> : progress[state]}
          </dd>
        </div>
        <div>
          <dt>Library</dt>
          <dd>
            {library[check?.library ?? 'unknown']}
            {check?.covered != null && check.expected != null && (
              <>
                {' '}
                · {check.covered} of {check.expected} tracks
              </>
            )}
          </dd>
        </div>
      </dl>
      {state === 'downloading' && (
        <div className="request-transfer">
          {entry.percent !== undefined && (
            <p>
              <progress
                aria-label="Download progress"
                max="100"
                value={entry.percent}
              />
              {entry.percent}%
            </p>
          )}
          {entry.eta && (
            <p>
              Estimated download finish <Timestamp value={entry.eta} />
            </p>
          )}
        </div>
      )}
      {check?.message &&
        check.state !== 'hold' &&
        check.message !== progress[state] && <p>{check.message}</p>}
      <p className="hint">
        {check?.checked ? (
          <>
            Last successful check <Timestamp value={check.checked} />
          </>
        ) : (
          'No successful progress check yet.'
        )}
      </p>
      {check?.stale && (
        <p className="request-paused">
          {check.state === 'hold' && 'Status may be out of date. '}
          Last attempt <Timestamp value={check.attempted} />.
        </p>
      )}
    </div>
  );
}
const historyLabels: Record<string, string> = {
  created: 'Requested',
  transferred: 'Request ownership transferred',
  scheduled: 'Scheduled delivery',
  options: 'Delivery options confirmed',
  retry: 'Staff authorized a new safety check',
  removed: 'Files no longer complete in Lidarr',
  ...decisions,
  ...progress,
};
function History({ entry }: { entry: RequestItem }) {
  return (
    <details className="request-history">
      <summary>History</summary>
      <ol>
        {entry.history.map((event, i) => (
          <li key={i}>
            <Timestamp value={event.time} />
            <span>{t(historyLabels[event.action] ?? 'Updated')}</span>
            {event.reason &&
              ['approved', 'declined', 'scheduled'].includes(event.action) && (
                <p>{event.reason}</p>
              )}
          </li>
        ))}
      </ol>
      {entry.transfers?.length && (
        <>
          <h3>Ownership changes</h3>
          <ol>
            {entry.transfers.map((change, i) => (
              <li key={i}>
                <Timestamp value={change.transferred} />
                <span>
                  {change.sender} → {change.recipient} · Changed by{' '}
                  {change.actor}
                </span>
              </li>
            ))}
          </ol>
        </>
      )}
    </details>
  );
}
function Review({
  entry,
  act,
  advanced,
  session,
}: {
  entry: RequestItem;
  act: Act;
  advanced: boolean;
  session: Session;
}) {
  const [decision, decide] = useState<'approved' | 'declined'>();
  const [reason, explain] = useState('');
  if (!decision)
    return (
      <div className="request-actions">
        <Button onClick={() => decide('declined')}>
          <XMarkIcon />
          {t('Decline')}
        </Button>
        <Button
          disabled={!!entry.blocked}
          className="primary"
          onClick={() => decide('approved')}
        >
          <CheckIcon />
          {t('Approve')}
        </Button>
      </div>
    );
  const decline = decision === 'declined';
  return (
    <form
      className="request-decision"
      onSubmit={(e) => {
        e.preventDefault();
        const fields = new FormData(e.currentTarget);
        act(
          'decide',
          {
            id: String(entry.id),
            decision,
            reason: reason.trim(),
            ...(!decline &&
              advanced && {
                delay: String(fields.get('delay')),
                preset: String(fields.get('preset') ?? ''),
                strict: fields.has('strict') ? '1' : '0',
              }),
          },
          decline ? 'Request declined.' : 'Request approved.',
        );
      }}
    >
      {!decline && advanced && <Schedule />}
      {!decline && advanced && (
        <DeliveryOptions session={session} entry={entry} />
      )}
      {!decline && <p>Approve this release group for delivery to Lidarr?</p>}
      <label>
        {decline ? 'Reason for declining' : 'Approval note (optional)'}
        <input
          autoFocus
          required={decline}
          value={reason}
          placeholder={decline ? 'Reason for declining' : 'Approval note'}
          maxLength={240}
          aria-describedby={'note-' + entry.id}
          onChange={(e) => explain(e.target.value)}
        />
        <span id={'note-' + entry.id}>
          Visible to the requester and followers. Up to 240 characters. Omit
          links, markup, contact details, paths and credentials.
        </span>
      </label>
      <div className="request-actions">
        <Button
          onClick={() => {
            decide(undefined);
            explain('');
          }}
        >
          Cancel
        </Button>
        <Button
          className={decline ? 'request-danger' : 'primary'}
          type="submit"
          disabled={decline && !reason.trim()}
        >
          {decline ? 'Confirm decline' : 'Confirm approval'}
        </Button>
      </div>
    </form>
  );
}
function RequestCard({
  entry,
  session,
  view,
  act,
  admin,
  advanced,
  canInspect,
  openImports,
  filterRequester,
}: {
  entry: RequestItem;
  session: Session;
  view: ListView;
  act: Act;
  admin: boolean;
  advanced: boolean;
  canInspect: boolean;
  filterRequester?: (id: number) => void;
} & Assistance) {
  const staff = view !== 'mine';
  const following = entry.relation === 'following';
  const reason = entry.history.find((h) => h.action === entry.decision)?.reason;
  return (
    <article className="request-card">
      <div className="request-line">
        <div className="request-emblem">
          <Cover
            item={{
              kind: 'album',
              id: String(entry.id),
              mbid: entry.group,
              title: entry.title,
              art: entry.art,
            }}
          />
        </div>
        <div>
          <small>
            {[
              entry.type || 'Album',
              ...(staff ? ['Request #' + entry.id] : []),
              staff
                ? 'Requested by ' + (entry.requester || 'former member')
                : following
                  ? 'Following'
                  : 'Your request',
            ].join(' · ')}
          </small>
          <h2>
            {entry.artistMbid ? (
              <a href={'#discover/' + entry.artistMbid + '/' + entry.group}>
                {entry.title}
              </a>
            ) : (
              entry.title
            )}
          </h2>
          <p>{entry.artist}</p>
        </div>
        <div className="request-stage">
          <strong className={entry.decision}>
            {t(decisions[entry.decision])}
          </strong>
        </div>
      </div>
      <p className="request-when">
        {staff && <>{age(entry.created)} · </>}Requested{' '}
        <Timestamp value={entry.created} />
      </p>
      <p className="request-when">
        <a href={'#requests/' + view + '/' + entry.id}>Request #{entry.id}</a> ·
        Lidarr
        {entry.onBehalfBy && <> · Added by {entry.onBehalfBy}</>}
      </p>
      {filterRequester && entry.requesterId && entry.requester && (
        <Button onClick={() => filterRequester(entry.requesterId!)}>
          History for {entry.requester}
        </Button>
      )}
      {entry.scheduled && (
        <p>
          Earliest delivery <Timestamp value={entry.scheduled} />
        </p>
      )}
      {entry.blocked && <p className="request-paused">{entry.blocked}</p>}
      <Progress entry={entry} />
      {staff && (
        <div className="request-target">
          {!entry.progress && (
            <p>
              Last album check <Timestamp value={entry.observedAt} />
            </p>
          )}
          <p>
            MusicBrainz release group <code>{entry.group}</code>
          </p>
          {entry.release && (
            <p>
              {entry.requireEdition
                ? 'Required edition'
                : 'Edition when requested'}{' '}
              <code>{entry.release}</code>
            </p>
          )}
          {entry.preset && <p>Delivery preset · {entry.preset}</p>}
          {entry.preflight && (
            <p className="request-paused">{entry.preflight}</p>
          )}
        </div>
      )}
      {reason && <p className={'request-reason ' + entry.decision}>{reason}</p>}
      {view === 'mine' &&
        !following &&
        entry.decision === 'pending' &&
        !entry.canWithdraw && (
          <p>Shared requests cannot be withdrawn while others follow them.</p>
        )}
      <History entry={entry} />
      {entry.edit && (
        <EditDelivery
          key={entry.edit.version}
          session={session}
          entry={entry}
          act={act}
        />
      )}
      {entry.decision === 'approved' &&
        (admin ||
          (canInspect && staff && entry.progress?.state === 'hold')) && (
          <div className="request-actions">
            {canInspect && staff && entry.progress?.state === 'hold' && (
              <Button onClick={() => openImports(entry.id)}>
                <QueueListIcon />
                {t('Review import')}
              </Button>
            )}
            {admin && (
              <Button
                title="Read the latest status without submitting another search."
                onClick={() =>
                  act(
                    'recheck',
                    { id: String(entry.id) },
                    'Progress check requested. No new search was submitted.',
                  )
                }
              >
                <ArrowPathIcon />
                Recheck progress
              </Button>
            )}
          </div>
        )}
      {view === 'delivery' || view === 'history' ? (
        entry.canRetry ? (
          <div className="request-actions">
            <p>
              Preflight failed before any Lidarr write. Check the service and
              profile first.
            </p>
            <Button
              onClick={() => {
                if (
                  confirm(
                    'Retry preflight once? If it passes, Lidarr can make the approved changes.',
                  )
                )
                  act('retry', { id: String(entry.id) }, 'One retry queued.');
              }}
            >
              Retry preflight once
            </Button>
          </div>
        ) : (
          (entry.progress?.state ?? entry.processing) === 'review' && (
            <p className="request-paused">
              Check Lidarr’s queue, history and monitoring settings before
              intervening. Repeating the submission could start a duplicate
              search.
            </p>
          )
        )
      ) : view === 'review' ? (
        <Review entry={entry} act={act} advanced={advanced} session={session} />
      ) : following ? (
        <div className="request-actions">
          <Button
            onClick={() =>
              act(
                'unfollow',
                { id: String(entry.id) },
                'You stopped following this request.',
              )
            }
          >
            Unfollow
          </Button>
        </div>
      ) : (
        entry.canWithdraw && (
          <div className="request-actions">
            <Button
              onClick={() => {
                if (
                  confirm(
                    'Withdraw this pending request? It will still count toward your seven-day allowance.',
                  )
                )
                  act(
                    'withdraw',
                    { id: String(entry.id) },
                    'Request withdrawn.',
                  );
              }}
            >
              Withdraw request
            </Button>
          </div>
        )
      )}
    </article>
  );
}
type Filters = {
  query: string;
  kind: string;
  state: string;
  sort: string;
  page: string;
  id: string;
  requester?: string;
};
type ListProps = Props &
  Assistance & {
    view: ListView;
    initialRequest?: number;
    clearRequest: () => void;
  };
function RequestList(props: ListProps) {
  const { view, initialRequest, clearRequest } = props;
  const initial: Filters = {
    query: '',
    kind: '',
    state: '',
    sort: view === 'review' ? 'oldest' : 'newest',
    page: '1',
    id: '',
  };
  const [filters, set] = useState<Filters>(initial);
  const [query, type] = useState('');
  const update = (patch: Partial<Filters>) =>
    set({ ...filters, page: '1', ...patch });
  return (
    <>
      {initialRequest ? (
        <div className="request-actions">
          <span>Request #{initialRequest}</span>
          <Button onClick={clearRequest}>Show all</Button>
        </div>
      ) : (
        <details className="request-filter-menu">
          <summary>
            <FunnelIcon />
            {t('Filters')}
            {(filters.query ||
              filters.requester ||
              filters.state ||
              filters.kind ||
              filters.sort !== initial.sort) &&
              ' • Active'}
          </summary>
          <form
            className="request-filters"
            onSubmit={(e) => {
              e.preventDefault();
              update({ query: query.trim() });
            }}
          >
            {filters.requester && (
              <Button onClick={() => update({ requester: '' })}>
                Clear member #{filters.requester} filter
              </Button>
            )}
            <label>
              {t('Find requests')}
              <input
                type="search"
                maxLength={100}
                placeholder={
                  view === 'mine'
                    ? 'Album, artist or ID'
                    : 'Album, artist, requester or ID'
                }
                value={query}
                onChange={(e) => type(e.target.value)}
              />
            </label>
            <label>
              Release
              <select
                value={filters.kind}
                onChange={(e) => update({ kind: e.target.value })}
              >
                <option value="">All</option>
                <option value="Album">Albums</option>
                <option value="EP">EPs</option>
              </select>
            </label>
            {view !== 'review' && (
              <label>
                Status
                <select
                  value={filters.state}
                  onChange={(e) => update({ state: e.target.value })}
                >
                  <option value="">All statuses</option>
                  {Object.entries({ ...decisions, ...progress })
                    .filter(
                      ([value]) => view !== 'delivery' || !(value in decisions),
                    )
                    .map(([value, label]) => (
                      <option key={value} value={value}>
                        {t(label)}
                      </option>
                    ))}
                </select>
              </label>
            )}
            <label>
              Sort
              <select
                value={filters.sort}
                onChange={(e) => update({ sort: e.target.value })}
              >
                <option value="newest">Newest first</option>
                <option value="oldest">Oldest first</option>
                <option value="title">Album</option>
                <option value="artist">Artist</option>
                {view !== 'mine' && (
                  <option value="requester">Requester</option>
                )}
                {view !== 'review' && <option value="state">Status</option>}
              </select>
            </label>
            <Button type="submit">{t('Search')}</Button>
            <Button
              onClick={() => {
                type('');
                set(initial);
              }}
            >
              {t('Reset')}
            </Button>
          </form>
        </details>
      )}
      <Results
        {...props}
        key={JSON.stringify([filters, initialRequest])}
        filters={
          initialRequest ? { ...initial, id: String(initialRequest) } : filters
        }
        filtered={
          !!(
            filters.query ||
            filters.state ||
            filters.kind ||
            filters.requester
          )
        }
        filterRequester={
          view === 'history' && !initialRequest && !filters.requester
            ? (id) => {
                type('');
                set({ ...initial, requester: String(id) });
              }
            : undefined
        }
        go={(page) => update({ page: String(page) })}
      />
    </>
  );
}
function Results({
  session,
  view,
  openImports,
  initialRequest,
  filters,
  filtered,
  go,
  filterRequester,
}: ListProps & {
  filters: Filters;
  filtered: boolean;
  go: (page: number) => void;
  filterRequester?: (id: number) => void;
}) {
  const body = useMemo(() => ({ ...filters, view }), [filters, view]);
  const plain =
    !filtered &&
    !initialRequest &&
    filters.page === '1' &&
    filters.sort === (view === 'review' ? 'oldest' : 'newest');
  const route = plain
    ? view === 'mine'
      ? 'requests'
      : 'requests/' + view
    : 'requests/query';
  const payload = plain ? undefined : body;
  const { data, busy, feedback, reload, change, error } = usePanel<RequestData>(
    session,
    route,
    { body: payload, poll: plain },
  );
  const [ids, choose] = useState<number[]>([]);
  const advanced = can(session.user, 'advanced');
  const canInspect = session.user.role !== 'listener';
  const act: Act = (path, fields, note) =>
    void change(async () => {
      await request('requests/' + path, session, fields);
      choose([]);
      notifyRequests();
      return request<RequestData>(route, session, payload);
    }, note);
  const entries = data?.items ?? [];
  return (
    <>
      {feedback}
      {data && (
        <>
          {error && (
            <p className="request-paused">
              Showing the last saved status. Refresh before taking another
              action.
            </p>
          )}
          <div className="request-summary">
            <div>
              <p>
                {data.total} {data.total === 1 ? 'request' : 'requests'}
                {view === 'review'
                  ? ' pending'
                  : view === 'delivery'
                    ? ' approved'
                    : ''}
                {filters.query ? ' matching “' + filters.query + '”' : ''}
              </p>
              {view === 'mine' ? (
                <>
                  <details className="request-limits">
                    <summary>{allowance(data.quota)}</summary>
                    <Budgets budgets={data.budgets} reset={data.reset} />
                    <p>
                      Withdrawn and declined requests count until their windows
                      expire. Following is free.
                    </p>
                  </details>
                </>
              ) : view === 'review' ? (
                <p>Lidarr checks the approved album again before delivery.</p>
              ) : (
                <p>Rechecking progress never starts a new search.</p>
              )}
              {!data.enabled && <Paused />}
            </div>
            {view !== 'mine' && canInspect && (
              <Button onClick={() => openImports()}>
                <QueueListIcon />
                Import Assistance
              </Button>
            )}
            {!error && (
              <Button disabled={busy} onClick={reload}>
                <ArrowPathIcon />
                {t('Refresh')}
              </Button>
            )}
          </div>
          {busy && <LoadingSpinner label="Updating requests…" />}
          {!entries.length ? (
            <article className="empty">
              <InboxIcon />
              <h2>
                {initialRequest
                  ? 'Request unavailable'
                  : filtered
                    ? 'No matching requests'
                    : view === 'delivery'
                      ? 'No deliveries'
                      : view === 'review'
                        ? 'No pending requests'
                        : 'No requests yet'}
              </h2>
              <p>
                {initialRequest
                  ? 'The request may have moved to a different view or may not be shared with you.'
                  : filtered
                    ? 'Reset filters to see more requests.'
                    : view === 'mine'
                      ? 'Choose Request music to find an album or follow an existing request.'
                      : 'New work will appear here.'}
              </p>
            </article>
          ) : (
            <fieldset disabled={busy || !!error} aria-label={t(labels[view])}>
              {view === 'review' && entries.length > 1 && (
                <>
                  <label className="request-select">
                    <input
                      type="checkbox"
                      checked={entries.every((r) => ids.includes(r.id))}
                      onChange={(e) =>
                        choose(e.target.checked ? entries.map((r) => r.id) : [])
                      }
                    />
                    Select this page
                  </label>
                  <BatchReview
                    selected={entries.filter((r) => ids.includes(r.id))}
                    act={act}
                    advanced={advanced}
                  />
                </>
              )}
              {entries.map((entry) => (
                <div className="request-entry-card" key={entry.id}>
                  {view === 'review' && entries.length > 1 && (
                    <label className="request-select">
                      <input
                        type="checkbox"
                        checked={ids.includes(entry.id)}
                        onChange={(e) =>
                          choose(
                            e.target.checked
                              ? [...ids, entry.id]
                              : ids.filter((id) => id !== entry.id),
                          )
                        }
                      />
                      Select #{entry.id} · {entry.title}
                    </label>
                  )}
                  <RequestCard
                    entry={entry}
                    session={session}
                    filterRequester={filterRequester}
                    view={view}
                    act={act}
                    advanced={advanced}
                    admin={session.user.role === 'admin'}
                    canInspect={canInspect}
                    openImports={openImports}
                  />
                </div>
              ))}
            </fieldset>
          )}
          {data.pages > 1 && (
            <div className="request-actions" aria-label="Request pages">
              <Button
                disabled={busy || data.page <= 1}
                onClick={() => go(data.page - 1)}
              >
                Previous
              </Button>
              <span>
                Page {data.page} of {data.pages}
              </span>
              <Button
                disabled={busy || data.page >= data.pages}
                onClick={() => go(data.page + 1)}
              >
                Next
              </Button>
            </div>
          )}
        </>
      )}
    </>
  );
}
export { Policy as RequestPolicyPanel };
function Policy({ session, accountsChanged }: PolicyProps) {
  const { data, busy, feedback, change, error } = usePanel<RequestPolicy>(
    session,
    'requests/policy',
  );
  const save: PolicyAction = (path, fields, message, logout) =>
    void change(async () => {
      const next = await request<RequestPolicy>(
        'requests/' + path,
        session,
        fields,
      );
      if (logout) accountsChanged();
      return next;
    }, message);
  return (
    <>
      {feedback}
      {data && !error && (
        <fieldset disabled={busy} aria-label="Request policy">
          <p className="request-policy-note">
            Changing request policy requires signing in within the last five
            minutes.
          </p>
          <article>
            <h2>Rolling seven-day limit</h2>
            <p>
              Set the default for members without a personal limit in Users.
              Leave it blank for unlimited requests or use zero to pause new
              requests. Existing requests can still be followed.
            </p>
            <form
              className="row"
              onSubmit={(e) => {
                e.preventDefault();
                const limit = String(
                  new FormData(e.currentTarget).get('limit') ?? '',
                );
                void change(
                  () =>
                    request<RequestPolicy>('requests/quota', session, {
                      limit,
                      revision: data.revision,
                    }),
                  'Request limit saved.',
                );
              }}
            >
              <label>
                Default requests per member
                <input
                  key={String(data.limit)}
                  defaultValue={data.limit ?? ''}
                  type="number"
                  name="limit"
                  min={0}
                  max={1000}
                  step={1}
                  placeholder="Unlimited"
                />
              </label>
              <Button className="primary" type="submit">
                Save limit
              </Button>
            </form>
          </article>
          <WindowPolicy
            key={'windows' + data.revision}
            data={data}
            save={save}
          />
          <ApprovalPolicy
            key={'approval' + data.revision}
            data={data}
            save={save}
            session={session}
          />
          <PresetPolicy session={session} />
        </fieldset>
      )}
    </>
  );
}
