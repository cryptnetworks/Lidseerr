import { useState, useMemo } from 'react';
import {
  ArrowPathIcon,
  CheckIcon,
  InboxIcon,
  QueueListIcon,
  MusicalNoteIcon,
  PlusIcon,
  BellIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { request } from './api.mts';
import {
  Button,
  ImportStatus,
  LoadingSpinner,
  Timestamp,
} from './components/Controls.tsx';
import { usePanel } from './Panel.tsx';
import type {
  Session,
  RequestItem,
  RequestList as RequestData,
  RequestState,
  RequestPolicy,
  Quota,
  AlbumStatus,
  Music,
} from '../shared/contracts.mts';

type Props = { session: Session };
const labels = {
  mine: 'My Requests',
  review: 'Review queue',
  delivery: 'Delivery',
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
}: PolicyProps & Assistance & { requestMusic: () => void }) {
  const [tab, open] = useState<keyof typeof labels>('mine');
  const sections = (Object.keys(labels) as (keyof typeof labels)[]).filter(
    (name) =>
      name === 'mine' ||
      session.user.role === 'admin' ||
      ((name === 'review' || name === 'delivery') &&
        session.user.role === 'moderator'),
  );
  return (
    <div className="request-page">
      <div className="discover-top">
        <h1>{labels[tab]}</h1>
        <Button className="primary" onClick={requestMusic}>
          <PlusIcon /> Request music
        </Button>
      </div>
      {sections.length > 1 && (
        <div className="tabs" role="group" aria-label="Request views">
          {sections.map((name) => (
            <Button
              key={name}
              aria-pressed={tab === name}
              onClick={() => open(name)}
            >
              {labels[name]}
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
  const { data, busy, feedback, change, error } = usePanel<RequestState>(
    session,
    'requests/status',
    { body: fields },
  );
  if (!data || error) return <div className="album-action">{feedback}</div>;
  const { active, quota, configured, enabled } = data;
  const follow = active?.relation === 'other';
  const tracking = active && !follow;
  const eligible =
    configured &&
    status.profile === 'allowed' &&
    (status.state === 'partial' || status.state === 'missing');
  if (!active && configured && !eligible)
    return (
      <div className="album-action" role="status">
        {status.profile === 'excluded'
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
            <b>
              {active.decision === 'approved' ? 'Approved' : 'Pending review'}
            </b>{' '}
            ·{' '}
            {tracking
              ? active.relation === 'owner'
                ? 'Your request'
                : 'Following'
              : 'Already requested'}
          </p>
        )}
        {tracking ? (
          <p>Track progress in My Requests.</p>
        ) : follow ? (
          <p>Following this request uses no allowance.</p>
        ) : !configured ? (
          <p>Finish Lidarr setup to enable requests.</p>
        ) : (
          eligible && (
            <p>
              {allowance(quota)}
              {quota.automatic ? ' · Auto-approval enabled' : ''}
              {quota.remaining === 0 &&
                ' · Your request limit has been reached.'}
            </p>
          )
        )}
        {!enabled && configured && (active || eligible) && <Paused />}
        {!active && eligible && status.state === 'partial' && (
          <p>
            Staff will need to check the existing files before another search.
          </p>
        )}
      </div>
      {(follow || (!active && eligible && quota.remaining !== 0)) && (
        <Button
          className="primary"
          disabled={busy}
          onClick={() =>
            void change(() =>
              request<RequestState>('requests/create', session, {
                ...fields,
                follow: follow ? String(active.id) : '',
              }),
            )
          }
        >
          {busy ? (
            <LoadingSpinner label="Saving…" />
          ) : (
            <>
              {follow ? <BellIcon /> : <PlusIcon />}
              {action}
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
            <span>{historyLabels[event.action] ?? 'Updated'}</span>
            {event.reason &&
              (event.action === 'approved' || event.action === 'declined') && (
                <p>{event.reason}</p>
              )}
          </li>
        ))}
      </ol>
    </details>
  );
}
type Act = (path: string, fields: Record<string, string>, note: string) => void;
function Review({ entry, act }: { entry: RequestItem; act: Act }) {
  const [decision, decide] = useState<'approved' | 'declined'>();
  const [reason, explain] = useState('');
  if (!decision)
    return (
      <div className="request-actions">
        <Button onClick={() => decide('declined')}>
          <XMarkIcon />
          Decline
        </Button>
        <Button className="primary" onClick={() => decide('approved')}>
          <CheckIcon />
          Approve
        </Button>
      </div>
    );
  const decline = decision === 'declined';
  return (
    <form
      className="request-decision"
      onSubmit={(e) => {
        e.preventDefault();
        act(
          'decide',
          {
            id: String(entry.id),
            decision,
            reason: reason.trim(),
          },
          decline ? 'Request declined.' : 'Request approved.',
        );
      }}
    >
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
  view,
  act,
  admin,
  openImports,
}: {
  entry: RequestItem;
  view: ListView;
  act: Act;
  admin: boolean;
} & Assistance) {
  const staff = view !== 'mine';
  const following = entry.relation === 'following';
  const reason = entry.history.find((h) => h.action === entry.decision)?.reason;
  return (
    <article className="request-card">
      <div className="request-line">
        <div className="request-emblem">
          <MusicalNoteIcon />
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
          <h2>{entry.title}</h2>
          <p>{entry.artist}</p>
        </div>
        <div className="request-stage">
          <strong className={entry.decision}>
            {decisions[entry.decision]}
          </strong>
        </div>
      </div>
      <p className="request-when">
        {staff && <>{age(entry.created)} · </>}Requested{' '}
        <Timestamp value={entry.created} />
      </p>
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
      {entry.decision === 'approved' &&
        (admin || (staff && entry.progress?.state === 'hold')) && (
          <div className="request-actions">
            {staff && entry.progress?.state === 'hold' && (
              <Button onClick={() => openImports(entry.id)}>
                <QueueListIcon />
                Review import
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
      {view === 'delivery' ? (
        (entry.progress?.state ?? entry.processing) === 'review' && (
          <p className="request-paused">
            Check Lidarr’s queue, history and monitoring settings before
            intervening. Repeating the submission could start a duplicate
            search.
          </p>
        )
      ) : view === 'review' ? (
        <Review entry={entry} act={act} />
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
function RequestList({
  session,
  view,
  openImports,
}: Props & Assistance & { view: ListView }) {
  const route = view === 'mine' ? 'requests' : 'requests/' + view;
  const { data, busy, feedback, reload, change, error } = usePanel<RequestData>(
    session,
    route,
    { poll: view !== 'review' },
  );
  const act: Act = (path, fields, note) =>
    void change(async () => {
      await request('requests/' + path, session, fields);
      return request<RequestData>(route, session);
    }, note);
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
              {view === 'delivery' ? (
                <p>
                  Approved requests · Rechecking progress reads Lidarr without
                  starting a new search.
                </p>
              ) : view === 'review' ? (
                <p>
                  {data.items.length} pending · Approved albums are checked
                  again before submission.
                </p>
              ) : (
                <>
                  <p>{allowance(data.quota)}</p>
                  <p>
                    New requests count for seven days, even after withdrawal or
                    decline. Following is free.
                  </p>
                </>
              )}
              {!data.enabled && <Paused />}
            </div>
            {view !== 'mine' && (
              <Button onClick={() => openImports()}>
                <QueueListIcon />
                Import Assistance
              </Button>
            )}
            {!error && (
              <Button disabled={busy} onClick={reload}>
                <ArrowPathIcon />
                Refresh
              </Button>
            )}
          </div>
          {busy && <LoadingSpinner label="Updating requests…" />}
          {!data.items.length ? (
            <article className="empty">
              <InboxIcon />
              <h2>
                {view === 'delivery'
                  ? 'No active deliveries'
                  : view === 'review'
                    ? 'No pending requests'
                    : 'No requests yet'}
              </h2>
              <p>
                {view === 'delivery'
                  ? 'Approved requests will appear here while delivery is in progress.'
                  : view === 'review'
                    ? 'Requests that need a decision will appear here.'
                    : 'Choose Request music to find an album or follow an existing request.'}
              </p>
            </article>
          ) : (
            <fieldset disabled={busy || !!error} aria-label={labels[view]}>
              {data.items.map((entry) => (
                <RequestCard
                  key={entry.id}
                  entry={entry}
                  view={view}
                  act={act}
                  admin={session.user.role === 'admin'}
                  openImports={openImports}
                />
              ))}
            </fieldset>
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
              Set the default for members without a personal limit in People.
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
          <article>
            <h2>Automatic approval</h2>
            <p>
              Off by default for every role. Eligible requests still count
              toward each member’s limit. Changing this permission signs the
              member out.
            </p>
            {data.members.map((member) => (
              <div className="approval-member" key={member.id}>
                <b>
                  {member.username}
                  {member.id === session.user.id ? ' (you)' : ''}
                </b>
                <Button
                  aria-label={'Automatic approval for ' + member.username}
                  aria-pressed={member.automatic}
                  onClick={() => {
                    if (
                      !confirm(
                        (member.automatic ? 'Disable' : 'Enable') +
                          ' automatic approval for ' +
                          member.username +
                          ' and sign them out?',
                      )
                    )
                      return;
                    void change(async () => {
                      const policy = await request<RequestPolicy>(
                        'requests/auto',
                        session,
                        {
                          userId: String(member.id),
                          enabled: member.automatic ? '0' : '1',
                        },
                      );
                      if (member.id === session.user.id) accountsChanged();
                      return policy;
                    }, 'Automatic approval updated.');
                  }}
                >
                  {member.automatic ? 'Enabled' : 'Disabled'}
                </Button>
              </div>
            ))}
          </article>
        </fieldset>
      )}
    </>
  );
}
