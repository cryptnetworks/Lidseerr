import { useEffect, useState } from 'react';
import {
  ArrowPathIcon,
  ArrowTopRightOnSquareIcon,
  CheckCircleIcon,
  QuestionMarkCircleIcon,
  MinusCircleIcon,
} from '@heroicons/react/24/outline';
import type { Session } from '../shared/contracts.mts';
import type {
  LibraryState,
  Playback,
  SyncStatus,
} from '../shared/library-sync.mts';
import { Button } from './components/Controls.tsx';
import { usePanel } from './Panel.tsx';
import { request } from './api.mts';
import './library-sync.css';

const stateText: Record<LibraryState['state'], string> = {
  never: 'No scan yet',
  scanning: 'Scanning…',
  ok: 'Scan complete',
  stale: 'Scan out of date',
  limit: 'Scan limit reached. The last complete catalog is unchanged.',
  offline:
    'Scan failed. Check the server and permissions. The last complete catalog is unchanged.',
  removed:
    'The share or server changed. Reselect the libraries in Settings to restore access.',
};

type Mode = 'scan' | 'full' | 'save' | 'cancel';
function Service({
  service,
  busy,
  save,
}: {
  service: LibraryState;
  busy: boolean;
  save: (mode: Mode, hours: number, player: string) => void;
}) {
  const [hours, schedule] = useState(service.hours);
  const [address, edit] = useState(service.player);
  const { source, state, checked } = service;
  const changed = hours !== service.hours || address !== service.player;
  const removed = state === 'removed';
  return (
    <div className="setting-row library-scan">
      <div>
        <strong>
          {source} · {service.libraries}{' '}
          {service.libraries === 1 ? 'library' : 'libraries'}
        </strong>
        <p role="status">
          {service.cancelling
            ? 'Stopping after the current read…'
            : stateText[state]}
        </p>
        {service.next !== undefined && state !== 'scanning' && (
          <p>
            Next scan ·{' '}
            {service.next > Date.now()
              ? new Date(service.next).toLocaleString()
              : 'Due on the next poll'}
          </p>
        )}
        {checked && (
          <>
            <p>Last successful scan · {new Date(checked).toLocaleString()}</p>
            <p>
              {service.albums
                ? service.albums +
                  ' albums · ' +
                  service.indexed +
                  ' with edition references · ' +
                  service.changed +
                  ' changes'
                : 'No albums in this share.'}
            </p>
          </>
        )}
        {state === 'scanning' ? (
          <Button
            disabled={service.cancelling}
            onClick={() => save('cancel', service.hours, service.player)}
          >
            Cancel scan
          </Button>
        ) : (
          !removed && (
            <div className="scan-buttons">
              <Button
                disabled={busy || changed}
                onClick={() => save('scan', hours, address)}
              >
                <ArrowPathIcon />
                Scan now
              </Button>
              {!!checked && (
                <Button
                  disabled={busy || changed}
                  onClick={() => save('full', hours, address)}
                >
                  Rebuild index
                </Button>
              )}
            </div>
          )
        )}
      </div>
      {!removed && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (
              !busy &&
              changed &&
              (!address ||
                address === service.player ||
                window.confirm(
                  'Share album links to ' +
                    address +
                    ' with every signed-in member? Members sign in to the player separately.',
                ))
            )
              save('save', hours, address);
          }}
        >
          <label>
            Automatic {source} scan
            <select
              disabled={busy}
              value={hours}
              onChange={(e) => schedule(Number(e.target.value))}
            >
              <option value={0}>Manual only</option>
              <option value={1}>Hourly</option>
              <option value={6}>Every 6 hours</option>
              <option value={24}>Daily</option>
            </select>
          </label>
          {source === 'Plex' ? (
            <label className="confirm-sharing">
              <input
                type="checkbox"
                disabled={busy}
                checked={!!address}
                onChange={(e) =>
                  edit(e.target.checked ? 'https://app.plex.tv' : '')
                }
              />
              Open Plex albums on app.plex.tv
            </label>
          ) : (
            <label>
              {source} player URL (optional)
              <input
                type="url"
                disabled={busy}
                placeholder="https://music.example.org"
                autoComplete="off"
                maxLength={500}
                value={address}
                onChange={(e) => edit(e.target.value.trim())}
              />
            </label>
          )}
          <p>
            Use a trusted HTTPS player address. Leave links off to keep server
            and album IDs private.
          </p>
          <div className="scan-buttons">
            <Button
              type="submit"
              className="primary"
              disabled={busy || !changed}
            >
              Save {source} options
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

export function LibrarySync({ session }: { session: Session }) {
  const { data, busy, feedback, error, change } = usePanel<SyncStatus>(
    session,
    'library-sync',
  );
  const running = data?.services.some((s) => s.state === 'scanning');
  useEffect(() => {
    if (!running || busy || error) return;
    const timer = setTimeout(
      () =>
        void change(() =>
          request<SyncStatus>('library-sync', session, undefined, {
            poll: true,
          }),
        ),
      3000,
    );
    return () => clearTimeout(timer);
  }, [running, busy, error, change, session]);
  return (
    <>
      <h2>Playback libraries</h2>
      <p>
        Scan shared music to check editions against Lidarr. Scans read catalog
        metadata only. They never request music or collect listening history.
      </p>
      {feedback}
      {data &&
        !error &&
        (!data.services.length ? (
          <p>
            Share music in Plex, Jellyfin or Navidrome settings to enable scans.
          </p>
        ) : (
          data.services.map((service) => (
            <Service
              key={service.source + service.revision}
              service={service}
              busy={busy || !!running}
              save={(mode, hours, player) =>
                void change(
                  () =>
                    request<SyncStatus>('library-sync', session, {
                      source: service.source,
                      revision: service.revision,
                      mode,
                      hours: String(hours),
                      player,
                    }),
                  mode === 'save'
                    ? service.source + ' scan settings saved.'
                    : '',
                )
              }
            />
          ))
        ))}
    </>
  );
}

const messages: Record<NonNullable<Playback['reason']>, string> = {
  identity: 'Unverified artist or edition',
  tracks: 'Track coverage unverified',
  offline: 'Server unavailable',
  stale: 'A fresh scan is needed',
  edition: 'Other edition only',
};
export function PlaybackBadges({ playback }: { playback?: Playback[] }) {
  if (!playback?.length) return null;
  return (
    <section className="playback-results" aria-label="Playback libraries">
      <h3>Playback libraries</h3>
      {playback.map(({ source, state, reason, link }) => {
        const Icon =
          state === 'playable'
            ? CheckCircleIcon
            : state === 'unknown'
              ? QuestionMarkCircleIcon
              : MinusCircleIcon;
        return (
          <div className={'playback-row ' + state} key={source}>
            <Icon aria-hidden="true" />
            <div>
              <strong>{source}</strong> ·{' '}
              {state === 'playable'
                ? 'Playable'
                : state === 'unknown'
                  ? 'Unknown'
                  : 'Unavailable'}
              {reason && <small>{messages[reason]}</small>}
            </div>
            {link && (
              <a href={link} target="_blank" rel="noopener noreferrer">
                Open {source} <ArrowTopRightOnSquareIcon aria-hidden="true" />
              </a>
            )}
          </div>
        );
      })}
      <p>
        Availability reflects the shared library. Your player account controls
        access.
      </p>
    </section>
  );
}
