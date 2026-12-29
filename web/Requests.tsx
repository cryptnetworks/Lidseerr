import { useEffect, useState, useMemo } from 'react';
import {
  ArrowPathIcon,
  CheckCircleIcon,
  CheckIcon,
  InboxIcon,
  MusicalNoteIcon,
  PlusIcon,
  BellIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { request } from './api.mts';
import { Alert, Button, LoadingSpinner } from './components/Controls.tsx';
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
export function Requests({ session, accountsChanged }: PolicyProps) {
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
      <h1>{labels[tab]}</h1>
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
        <RequestList key={tab} session={session} view={tab} />
      )}
    </div>
  );
}

function Timestamp({ value }: { value: number }) {
  const date = new Date(value);
  return <time dateTime={date.toISOString()}>{date.toLocaleString()}</time>;
}

function age(value: number) {
  const minutes = Math.floor((Date.now() - value) / 60000);
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return minutes + ' min ago';
  if (minutes < 1440) return Math.floor(minutes / 60) + ' hr ago';
  const days = Math.floor(minutes / 1440);
  return days === 1 ? '1 day ago' : days + ' days ago';
}

function errorText(error: unknown) {
  return error instanceof Error && !(error instanceof TypeError)
    ? error.message
    : 'Connection interrupted. Refresh to check the latest status.';
}

// Keep the response scoped to this screen and session. A failed write can have
// reached the server, so reload before permitting another action.
function usePanel<T>(
  session: Session,
  path: string,
  body?: Record<string, string>,
) {
  const [data, set] = useState<T>();
  const [busy, wait] = useState(true);
  const [error, fail] = useState('');
  const [message, note] = useState('');
  const [revision, refresh] = useState(0);
  useEffect(() => {
    let current = true;
    wait(true);
    fail('');
    void request<T>(path, session, body)
      .then((value) => {
        if (current) set(value);
      })
      .catch((err) => {
        if (current) fail(errorText(err));
      })
      .finally(() => {
        if (current) wait(false);
      });
    return () => {
      current = false;
    };
  }, [session, path, body, revision]);

  async function change(task: () => Promise<T>, success = '') {
    if (busy || error) return;
    wait(true);
    note('');
    try {
      set(await task());
      note(success);
    } catch (err) {
      fail(errorText(err));
    } finally {
      wait(false);
    }
  }
  const reload = () => {
    note('');
    refresh(revision + 1);
  };
  const feedback = error ? (
    <Alert>
      {error}
      <Button disabled={busy} onClick={reload}>
        Refresh
      </Button>
    </Alert>
  ) : !data ? (
    <LoadingSpinner label="Loading requests…" />
  ) : message ? (
    <p role="status" className="request-success">
      <CheckCircleIcon />
      {message}
    </p>
  ) : null;
  return { data, busy, change, feedback, reload, error };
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
    fields,
  );
  if (!data || error) return <div className="album-action">{feedback}</div>;
  const { active, quota, configured, enabled } = data;
  const follow = active?.relation === 'other';
  const tracking = active && !follow;
  const eligible =
    configured &&
    status.profile === 'allowed' &&
    (status.state === 'partial' || status.state === 'missing');
  if (!active && configured && !eligible) return null;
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
  waiting: 'Waiting for files',
  review: 'Needs staff review',
  finished: 'Finished',
};
const historyLabels: Record<string, string> = {
  created: 'Requested',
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
            {event.reason && <p>{event.reason}</p>}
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
}: {
  entry: RequestItem;
  view: ListView;
  act: Act;
}) {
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
          {entry.processing && <p>{progress[entry.processing]}</p>}
        </div>
      </div>
      <p className="request-when">
        {staff && <>{age(entry.created)} · </>}Requested{' '}
        <Timestamp value={entry.created} />
      </p>
      {staff && (
        <div className="request-target">
          <p>
            Last checked <Timestamp value={entry.observedAt} />
          </p>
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
      {view === 'delivery' ? (
        entry.processing === 'review' && (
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
function RequestList({ session, view }: Props & { view: ListView }) {
  const route = view === 'mine' ? 'requests' : 'requests/' + view;
  const { data, busy, feedback, reload, change, error } = usePanel<RequestData>(
    session,
    route,
  );
  const act: Act = (path, fields, note) =>
    void change(async () => {
      await request('requests/' + path, session, fields);
      return request<RequestData>(route, session);
    }, note);
  return (
    <>
      {feedback}
      {data && !error && (
        <>
          <div className="request-summary">
            <div>
              {view === 'delivery' ? (
                <p>
                  Approved requests · Queued, submitted or awaiting staff
                  investigation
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
            <Button disabled={busy} onClick={reload}>
              <ArrowPathIcon />
              Refresh
            </Button>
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
                    : 'Open an album in Lidarr Discover to request it or follow an existing request.'}
              </p>
            </article>
          ) : (
            <fieldset disabled={busy} aria-label={labels[view]}>
              {data.items.map((entry) => (
                <RequestCard
                  key={entry.id}
                  entry={entry}
                  view={view}
                  act={act}
                />
              ))}
            </fieldset>
          )}
        </>
      )}
    </>
  );
}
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
              Set a limit for each member. Leave it blank for unlimited requests
              or use zero to pause new requests. Existing requests can still be
              followed.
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
                Requests per member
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
