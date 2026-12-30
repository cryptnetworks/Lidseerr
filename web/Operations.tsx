import { useEffect } from 'react';
import {
  ArrowPathIcon,
  ArrowTopRightOnSquareIcon,
} from '@heroicons/react/24/outline';
import type { Session } from '../shared/contracts.mts';
import type { QueueReport, InstallationReport } from '../shared/operations.mts';
import { Button } from './components/Controls.tsx';
import { usePanel } from './Panel.tsx';
import { request } from './api.mts';

export function JobControls({ session }: { session: Session }) {
  const { data, feedback, busy, error, change, reload } = usePanel<QueueReport>(
    session,
    'jobs/status',
    { poll: true },
  );
  useEffect(() => {
    if (busy || error || !data || !['queued', 'running'].includes(data.state))
      return;
    const timer = setTimeout(
      () =>
        void change(() =>
          request<QueueReport>('jobs/status', session, undefined, {
            poll: true,
          }),
        ),
      6000,
    );
    return () => clearTimeout(timer);
  }, [data, change, busy, error, session]);
  if (!data || error) return feedback;
  const { totals, state } = data;
  function command(
    action: 'run' | 'cancel' | 'schedule',
    minutes = String(data!.minutes),
  ) {
    if (busy) return;
    void change(
      () =>
        request<QueueReport>('jobs/control', session, {
          revision: String(data!.revision),
          action,
          minutes,
        }),
      action === 'run'
        ? 'Housekeeping queued.'
        : action === 'cancel'
          ? 'Queued housekeeping cancelled.'
          : 'Housekeeping schedule saved.',
    );
  }
  return (
    <>
      <h2>Background jobs</h2>
      {feedback}
      <div className="setting-row">
        <div>
          <strong>Worker · {data.ready ? 'Ready' : 'Needs attention'}</strong>
          <p>
            Delivery and recovery jobs follow the approval and retry rules for
            each request.
          </p>
        </div>
        <div className="setting-cache">
          <span>
            {totals.queued} queued · {totals.leased} running · {totals.review}{' '}
            in review · {totals.failed} failed
          </span>
          <Button onClick={reload} disabled={busy}>
            <ArrowPathIcon />
            Refresh jobs
          </Button>
        </div>
      </div>
      <div className="setting-row">
        <div>
          <strong>Housekeeping · {state}</strong>
          <p>
            Expire old sessions, invitations, diagnostic events and completed
            housekeeping jobs. Only queued manual runs can be cancelled.
          </p>
          <p>
            Last success ·{' '}
            {data.last
              ? new Date(data.last).toLocaleString()
              : 'No successful run recorded'}
          </p>
          <p>Next scheduled run · {new Date(data.next).toLocaleString()}</p>
        </div>
        <div className="setting-cache">
          <label>
            Housekeeping interval
            <select
              value={data.minutes}
              disabled={busy}
              onChange={(e) => command('schedule', e.target.value)}
            >
              <option value={15}>Every 15 minutes</option>
              <option value={30}>Every 30 minutes</option>
              <option value={60}>Hourly</option>
            </select>
          </label>
          {data.canCancel ? (
            <Button disabled={busy} onClick={() => command('cancel')}>
              Cancel queued run
            </Button>
          ) : (
            <Button
              disabled={busy || state === 'queued' || state === 'running'}
              onClick={() => command('run')}
            >
              Run now
            </Button>
          )}
        </div>
      </div>
    </>
  );
}

export function Installation({ session }: { session: Session }) {
  const { data, feedback, busy, error, change } = usePanel<InstallationReport>(
    session,
    'installation',
  );
  if (!data || error) return feedback;
  const { update } = data;
  return (
    <>
      <h2>Installation health</h2>
      <div className="setting-row">
        <div>
          <strong>Worker · {data.ready ? 'Ready' : 'Needs attention'}</strong>
          <p>Server time zone · {data.timeZone}</p>
        </div>
        <div>
          <strong>{data.users} active accounts</strong>
          <p>
            {data.requests} requests · {data.pending} pending · {data.completed}{' '}
            finished
          </p>
          <p>
            {data.checkedServices} service checks · {data.unhealthy} need
            attention
          </p>
        </div>
      </div>
      <div className="setting-row">
        <div>
          <strong>Release channel · {data.channel}</strong>
          <p>
            Optional one-time check. GitHub receives your server’s IP address.
            No automatic update is installed.
          </p>
        </div>
        <div>
          <Button
            disabled={busy}
            onClick={() => {
              if (
                window.confirm(
                  'Contact api.github.com once to check the latest stable Lidseerr release?',
                )
              )
                void change(() =>
                  request<InstallationReport>('installation/check', session, {
                    confirm: 'api.github.com',
                  }),
                );
            }}
          >
            Check for updates
          </Button>
          {update && (
            <p role="status">
              {update.newer ? 'Update available' : 'No newer stable release'} ·{' '}
              <a
                target="_blank"
                rel="noreferrer"
                href={
                  'https://github.com/cryptnetworks/Lidseerr/releases/tag/' +
                  update.tag
                }
              >
                {update.tag} <ArrowTopRightOnSquareIcon aria-hidden="true" />
              </a>
            </p>
          )}
        </div>
      </div>
      {feedback}
    </>
  );
}
