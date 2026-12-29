import { useState } from 'react';
import {
  ArrowPathIcon,
  ArrowTopRightOnSquareIcon,
  CheckCircleIcon,
  SignalIcon,
} from '@heroicons/react/24/outline';
import type { Card, Holds, Session } from '../shared/contracts.mts';
import { request } from './api.mts';
import {
  Button,
  ImportStatus,
  LoadingSpinner,
  Timestamp,
} from './components/Controls.tsx';
import { usePanel } from './Panel.tsx';

const reasons: Record<string, string> = {
  missing: 'Missing tracks',
  unmatched: 'Unmatched tracks',
  similarity: 'Low match confidence',
  path: 'File access',
  multiple: 'Multiple versions',
  metadata: 'Metadata',
  unknown: 'Needs investigation',
};

function Evidence({ card }: { card: Card }) {
  const state =
    card.finding === 'review' || card.finding === 'imported'
      ? card.finding
      : 'hold';
  const count = (tracks?: number) =>
    tracks == null || card.expected == null
      ? 'Unknown'
      : tracks + ' / ' + card.expected;
  return (
    <>
      <div className="hold-state">
        <ImportStatus state={state} />
        {state === 'hold' && (
          <strong>{reasons[card.finding] ?? reasons.unknown}</strong>
        )}
        <small>
          {card.requestId ? 'Request #' + card.requestId : 'No linked request'}
        </small>
      </div>
      <h2>{card.title}</h2>
      <p>{card.artist}</p>
      <dl className="hold-evidence">
        <div>
          <dt>Monitored edition</dt>
          <dd>{card.monitored || 'Unknown'}</dd>
        </div>
        <div>
          <dt>Detected edition</dt>
          <dd>{card.edition || 'Unknown'}</dd>
        </div>
        <div>
          <dt>Mapped tracks</dt>
          <dd>{count(card.mapped)}</dd>
        </div>
        <div>
          <dt>Imported tracks</dt>
          <dd>{count(card.covered)}</dd>
        </div>
      </dl>
      {card.stale && (
        <p className="request-paused">
          Check unavailable. This evidence may be out of date.
        </p>
      )}
      {state === 'review' && (
        <p className="request-paused">
          The preview has been corrected. Import is still unverified.
        </p>
      )}
      <p>{card.guidance}</p>
    </>
  );
}

export function Imports({
  session,
  linkedRequest,
}: {
  session: Session;
  linkedRequest?: number;
}) {
  const { data, busy, change, feedback, reload, error } = usePanel<Holds>(
    session,
    'holds',
    { poll: true },
  );
  const [linked, link] = useState(linkedRequest);
  const [verified, toggle] = useState(false);
  const admin = session.user.role === 'admin';
  const selected =
    data?.cards.filter((c) => !linked || c.requestId === linked) ?? [];
  const open = selected.filter((c) => c.finding !== 'imported');
  const done = selected.filter((c) => c.finding === 'imported');
  const cards = verified ? done : open;

  function check(action: string) {
    void change(
      () => request<Holds>('holds/' + action, session, {}),
      (result) => {
        if (action === 'scan') {
          link(undefined);
          toggle(false);
          return result.errors
            ? 'Some entries were unavailable. Scan again.'
            : 'Scan complete. Recheck existing holds individually.';
        }
        const current = result.cards.find((c) => c.key === action);
        if (current?.finding === 'imported') {
          toggle(true);
          return 'Verified in Lidarr. Every expected track has a file.';
        }
        return current?.finding === 'review'
          ? 'Preview corrected. Verify the imported files in Lidarr.'
          : 'Still on hold. Review the latest guidance.';
      },
    );
  }

  return (
    <div className="request-page">
      <section>
        <div>
          <h1>Import Assistance</h1>
          <p>
            {admin
              ? 'Correct matching in Lidarr, then recheck the imported files here.'
              : 'Review matching issues. An administrator can verify corrections.'}
          </p>
        </div>
        {data && !error && (
          <Button disabled={busy} onClick={reload}>
            Refresh
          </Button>
        )}
        {admin && data?.configured && !error && (
          <Button
            className="primary"
            disabled={busy}
            onClick={() => check('scan')}
          >
            <ArrowPathIcon />
            Scan queue
          </Button>
        )}
      </section>
      {feedback}
      {data && error && (
        <p className="request-paused">
          Showing the last saved evidence. Refresh before rechecking.
        </p>
      )}
      {data && busy && <LoadingSpinner label="Checking imports…" />}
      {data && !data.configured && (
        <article className="empty">
          <SignalIcon />
          <h2>Lidarr is not connected</h2>
          <p>
            {admin
              ? 'Open Setup for connection instructions.'
              : 'Ask your administrator to connect a library.'}
          </p>
        </article>
      )}
      {data?.configured && (
        <>
          {linked && (
            <div className="row">
              <p>Request #{linked}</p>
              <Button onClick={() => link(undefined)}>Show all imports</Button>
            </div>
          )}
          <div className="tabs" role="group" aria-label="Import status">
            <Button aria-pressed={!verified} onClick={() => toggle(false)}>
              On hold · {open.length}
            </Button>
            <Button aria-pressed={verified} onClick={() => toggle(true)}>
              Verified · {done.length}
            </Button>
          </div>
          {!cards.length && (
            <article className="empty">
              <CheckCircleIcon />
              <h2>{verified ? 'No verified imports yet' : 'No saved holds'}</h2>
              {!verified &&
                (linked && done.length ? (
                  <Button onClick={() => toggle(true)}>
                    Show verified import
                  </Button>
                ) : (
                  admin &&
                  !linked && (
                    <p>
                      Scan the queue for completed downloads that need
                      attention.
                    </p>
                  )
                ))}
            </article>
          )}
          {cards.map((card) => (
            <article
              key={card.key}
              aria-label={card.title}
              className="hold-card"
            >
              <Evidence card={card} />
              <footer>
                <p>
                  Last successful check <Timestamp value={card.checked} />
                </p>
                {admin && !verified && (
                  <>
                    {data.lidarr && (
                      <a target="_blank" rel="noreferrer" href={data.lidarr}>
                        Open Lidarr <ArrowTopRightOnSquareIcon />
                      </a>
                    )}
                    <Button
                      className="primary"
                      disabled={busy || !!error}
                      onClick={() => check(card.key)}
                    >
                      Recheck import
                    </Button>
                  </>
                )}
              </footer>
            </article>
          ))}
        </>
      )}
    </div>
  );
}
