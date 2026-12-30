import { useState } from 'react';
import {
  ArrowPathIcon,
  CheckCircleIcon,
  ExclamationTriangleIcon,
  KeyIcon,
  ServerStackIcon,
  SignalIcon,
} from '@heroicons/react/24/outline';
import type { HealthStatus, Session, Source } from '../shared/contracts.mts';
import { request } from './api.mts';
import { usePanel } from './Panel.tsx';
import { Button, Timestamp } from './components/Controls.tsx';
import './health.css';

type Row = HealthStatus['services'][number];

function Summary({ data }: { data: HealthStatus }) {
  const { jobs, deliveries, progress } = data;
  return (
    <div className="health-summary">
      <div>
        <span>Job worker</span>
        <strong className={data.ready ? 'health-good' : 'health-warn'}>
          {data.ready ? 'Ready' : 'Check worker'}
        </strong>
        <p>Lidarr submissions {data.writes ? 'enabled' : 'off'}</p>
      </div>
      <div>
        <span>Background jobs</span>
        <strong>{jobs.queued} queued</strong>
        <p>
          {jobs.leased} running · {jobs.review} in review · {jobs.failed} failed
        </p>
      </div>
      <div>
        <span>Import checks</span>
        <strong className={progress.failed ? 'health-warn' : ''}>
          {progress.failed} failed
        </strong>
        <p>
          {progress.checked ? (
            <>
              Last success <Timestamp value={progress.checked} />
            </>
          ) : (
            'No successful checks yet'
          )}
        </p>
      </div>
      <div>
        <span>Discord deliveries</span>
        <strong
          className={
            deliveries.failed || deliveries.uncertain ? 'health-warn' : ''
          }
        >
          {deliveries.failed} failed
        </strong>
        <p>
          {deliveries.uncertain} unconfirmed · {deliveries.pending} pending
        </p>
      </div>
    </div>
  );
}

import { Readiness } from './Readiness.tsx';
export function Health({
  session,
  configure,
}: {
  session: Session;
  configure: (service: Source) => void;
}) {
  const { data, busy, error, feedback, reload, change } =
    usePanel<HealthStatus>(session, 'integrations', { poll: true });
  const [confirm, setConfirm] = useState<{
    name: Source;
    revision: number;
    slot: string;
  }>();
  const admin = session.user.role === 'admin';
  function check(row: Row, switchKey = false) {
    if (!data) return;
    const next = row.slot === 'A' ? 'B' : 'A';
    setConfirm(undefined);
    void change(
      () =>
        request<HealthStatus>(
          switchKey ? 'integrations/rotate' : 'integrations/test',
          session,
          {
            source: row.name,
            revision: String(data.revision),
            ...(switchKey ? { slot: row.slot! } : {}),
          },
        ),
      switchKey
        ? row.name + ' verified and switched to key ' + next + '.'
        : row.name + ' connection verified.',
    );
  }
  return (
    <div className="service-health">
      <section>
        <div>
          <h1>Service health</h1>
          <p>Check the worker, import activity and music services.</p>
        </div>
        <Button
          disabled={busy}
          onClick={() => {
            setConfirm(undefined);
            reload();
          }}
        >
          <ArrowPathIcon />
          Refresh status
        </Button>
      </section>
      {feedback}
      {data && !error && (
        <>
          <Summary data={data} />
          <Readiness
            session={session}
            key={data.revision}
            configure={configure}
          />
          <h2>Music services</h2>
          <p>
            Catalog times show the last fresh library read since startup.
            Opening a cached page won’t update them.
          </p>
          <div className="service-list">
            {data.services.map((row) => {
              const { name, active, configured, healthy, slot } = row;
              const asking =
                confirm?.name === name &&
                confirm.revision === data.revision &&
                confirm.slot === slot;
              const next = slot === 'A' ? 'B' : 'A';
              return (
                <article key={name} aria-label={name}>
                  <div className="service-item">
                    <div>
                      <h3>
                        <ServerStackIcon />
                        {name} {row.version && <span>v{row.version}</span>}
                      </h3>
                      <p
                        className={
                          healthy === false
                            ? 'health-warn'
                            : healthy
                              ? 'health-good'
                              : ''
                        }
                      >
                        {healthy === false ? (
                          <>
                            <ExclamationTriangleIcon />
                            Check failed
                          </>
                        ) : healthy ? (
                          <>
                            <CheckCircleIcon />
                            Last check passed
                          </>
                        ) : !configured ? (
                          'Not configured'
                        ) : active ? (
                          'Awaiting check'
                        ) : (
                          'Setup needed'
                        )}
                        {slot && <> · Key {slot}</>}
                      </p>
                    </div>
                    {configured && (
                      <div className="service-times">
                        <p>
                          Last check{' '}
                          <b>
                            {row.checked ? (
                              <Timestamp value={row.checked} />
                            ) : (
                              'Never'
                            )}
                          </b>
                        </p>
                        <p>
                          Catalog{' '}
                          <b>
                            {row.catalog ? (
                              <Timestamp value={row.catalog} />
                            ) : active ? (
                              'No recent read'
                            ) : (
                              'Inactive'
                            )}
                          </b>
                        </p>
                      </div>
                    )}
                    {admin && (
                      <div className="service-actions">
                        {configured && (
                          <Button
                            disabled={busy}
                            aria-label={'Test ' + name}
                            onClick={() => check(row)}
                          >
                            <SignalIcon />
                            Test
                          </Button>
                        )}
                        {row.alternate && !asking && (
                          <Button
                            aria-label={'Rotate ' + name + ' key'}
                            disabled={busy}
                            onClick={() =>
                              setConfirm({
                                name,
                                slot: slot!,
                                revision: data.revision,
                              })
                            }
                          >
                            <KeyIcon />
                            Rotate key
                          </Button>
                        )}
                        <Button
                          disabled={busy}
                          aria-label={'Configure ' + name}
                          onClick={() => configure(name)}
                        >
                          Configure
                        </Button>
                      </div>
                    )}
                  </div>
                  {asking && (
                    <div className="switch-key">
                      <h3>
                        Switch {name} from key {slot} to key {next}?
                      </h3>
                      <p>
                        Sign in within the last five minutes. Lidseerr checks
                        the alternate file and saved choices before switching.{' '}
                        {name === 'Navidrome'
                          ? 'All music visible to the new account will be shared. '
                          : ''}
                        A failed check keeps key {slot} active.
                      </p>
                      <div className="service-actions">
                        <Button
                          disabled={busy}
                          onClick={() => setConfirm(undefined)}
                        >
                          Cancel
                        </Button>
                        <Button
                          disabled={busy}
                          className="primary"
                          onClick={() => check(row, true)}
                        >
                          Test and switch to key {next}
                        </Button>
                      </div>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
          {admin && (
            <p className="health-help">
              Use Configure to edit a server or replace its credential. Rotate
              key switches between two files supplied by the server operator.
            </p>
          )}
        </>
      )}
    </div>
  );
}
