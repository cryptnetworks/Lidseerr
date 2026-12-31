import { useEffect, useRef, useState } from 'react';
import {
  CheckCircleIcon,
  ChevronRightIcon,
  ClockIcon,
  PlusIcon,
} from '@heroicons/react/24/outline';
import { Cover } from './Cover.tsx';
import { can } from '../shared/access.mts';
import type { Session, Music } from '../shared/contracts.mts';
import type {
  RequestDetails,
  RecentRequests,
} from '../shared/request-parity.mts';
import { selectionBudget } from '../shared/request-parity.mts';
import { usePanel } from './Panel.tsx';
import { request } from './api.mts';
import { translate as t } from './locale.mts';
import { Button } from './components/Controls.tsx';
import './request-parity.css';

export type OpenRequests = (
  view: 'mine' | 'review' | 'delivery' | 'history',
  id?: number,
) => void;

export function notifyRequests() {
  window.dispatchEvent(new Event('lidseerr:requests-changed'));
}

export function RequestShelf({
  session,
  openRequests,
}: {
  session: Session;
  openRequests: OpenRequests;
}) {
  const { data, feedback, reload, error } = usePanel<RecentRequests>(
    session,
    'requests/shelf',
    { poll: true },
  );
  useEffect(() => {
    window.addEventListener('lidseerr:requests-changed', reload);
    return () =>
      window.removeEventListener('lidseerr:requests-changed', reload);
  }, [reload]);
  if (error) return feedback;
  if (!data || (!data.recent.length && !data.pending && !data.delivery))
    return null;
  return (
    <section className="request-shelf" aria-label={t('Recent requests')}>
      <div className="request-shelf-tools">
        <Button onClick={() => openRequests('mine')}>
          {t('Recent requests')}
          <ChevronRightIcon />
        </Button>
        {!!data.pending && (
          <Button
            className={data.pending ? 'primary' : ''}
            onClick={() => openRequests('review')}
          >
            <ClockIcon />
            {data.pending} pending{' '}
            {data.pending === 1 ? 'approval' : 'approvals'}
          </Button>
        )}
        {!!data.delivery && (
          <Button onClick={() => openRequests('delivery')}>
            {t('Delivery')} · {data.delivery} active
            <ChevronRightIcon />
          </Button>
        )}
      </div>
      {feedback}
      {!!data.recent.length && (
        <div className="request-recents">
          {data.recent.map((entry) => {
            const label =
              entry.decision === 'pending'
                ? 'Pending review'
                : entry.decision === 'declined'
                  ? 'Declined'
                  : entry.decision === 'withdrawn'
                    ? 'Withdrawn'
                    : entry.processing === 'finished'
                      ? 'Completed'
                      : entry.processing === 'review'
                        ? 'Needs review'
                        : entry.processing === 'queued'
                          ? 'Approved · Queued'
                          : 'Approved';
            return (
              <Button
                key={entry.id}
                onClick={() => openRequests('mine', entry.id)}
              >
                <Cover
                  item={{
                    kind: 'album',
                    id: String(entry.id),
                    mbid: entry.group,
                    art: entry.art,
                    title: entry.title,
                  }}
                />
                <strong>{entry.title}</strong>
                <span>{entry.artist}</span>
                <small>{t(label)}</small>
              </Button>
            );
          })}
        </div>
      )}
    </section>
  );
}

export function selection(item: Music) {
  return {
    source: 'Lidarr',
    id: item.id,
    group: item.mbid ?? '',
    artist: item.artistMbid ?? '',
  };
}
type Result = {
  item: Music;
  message: string;
  follow?: string;
  saved?: boolean;
  error?: boolean;
};
export function RequestPicker({
  session,
  items,
  source = 'Lidarr',
}: {
  session: Session;
  items: Music[];
  source?: 'Lidarr' | 'MusicBrainz';
}) {
  const [chosen, set] = useState<Music[]>([]);
  const [results, show] = useState<Result[]>([]);
  const [busy, wait] = useState(false);
  const [step, update] = useState('');
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const albums = items.filter(
    (i) => i.kind === 'album' && i.mbid && i.artistMbid,
  );
  if (albums.length < 2 || !can(session.user, 'request')) return null;
  const ready = results.filter((r) => r.follow !== undefined && !r.saved);
  const cost = ready.filter((r) => !r.follow).length;
  async function process(save: boolean) {
    if (busy) return;
    wait(true);
    const list: Result[] = save
      ? [...results]
      : chosen.map((item) => ({ item, message: 'Waiting for a check' }));
    const reserve = selectionBudget();
    for (const [index, row] of list.entries()) {
      if (!mounted.current) return;
      if (save && (row.follow === undefined || row.saved)) continue;
      update(
        (save ? 'Saving ' : 'Checking ') +
          (index + 1) +
          ' of ' +
          list.length +
          '…',
      );
      try {
        if (save) {
          const data = await request<RequestDetails>(
            'requests/create',
            session,
            { ...selection(row.item), follow: row.follow! },
          );
          list[index] = {
            ...row,
            saved: true,
            error: false,
            message:
              data.active?.relation === 'following'
                ? 'Following'
                : data.active?.decision === 'approved'
                  ? 'Approved'
                  : 'Pending review',
          };
        } else {
          const item =
            source === 'MusicBrainz'
              ? await request<Music>('metadata/match', session, {
                  group: row.item.mbid!,
                  artist: row.item.artistMbid!,
                })
              : row.item;
          if (!mounted.current) return;
          const data = await request<RequestDetails>(
            'requests/preview',
            session,
            selection(item),
          );
          const follow = data.active?.relation === 'other';
          const excluded = reserve(data, item.type ?? '');
          list[index] = {
            item,
            message:
              excluded ??
              (follow
                ? 'Follow for free'
                : data.active
                  ? 'Already tracking'
                  : '1 request'),
            ...(!excluded &&
              (follow || !data.active) && {
                follow: follow ? String(data.active!.id) : '',
              }),
          };
        }
      } catch (error) {
        list[index] = {
          item: row.item,
          error: true,
          message:
            error instanceof Error && !(error instanceof TypeError)
              ? error.message
              : 'Connection interrupted. Review again before resuming.',
        };
      }
      if (!mounted.current) return;
      show([...list]);
      if (save) notifyRequests();
    }
    wait(false);
    update(save ? 'Review each result below.' : '');
  }
  return (
    <details className="request-picker">
      <summary>{t('Select albums to request')}</summary>
      <p>
        Choose up to 10 release groups. Each selection is checked in Lidarr. No
        future albums will be monitored.
      </p>
      {!results.length ? (
        <div className="request-picks">
          {albums.map((item, index) => {
            const selected = chosen.includes(item);
            const duplicate = chosen.some((i) => i.mbid === item.mbid);
            return (
              <label key={index}>
                <input
                  type="checkbox"
                  checked={selected}
                  disabled={
                    busy || (!selected && (duplicate || chosen.length >= 10))
                  }
                  onChange={() =>
                    set(
                      selected
                        ? chosen.filter((i) => i !== item)
                        : [...chosen, item],
                    )
                  }
                />
                <span>
                  {item.title} · {item.artist}
                  {item.year ? ' (' + item.year + ')' : ''}
                </span>
              </label>
            );
          })}
        </div>
      ) : (
        <ul className="request-picks">
          {results.map(({ item, message, saved, error }, i) => (
            <li key={i}>
              {saved && <CheckCircleIcon />}
              <span>
                <strong>{item.title}</strong> · {item.artist}
                <small className={error ? 'request-paused' : ''}>
                  {t(message)}
                </small>
              </span>
            </li>
          ))}
        </ul>
      )}
      <p role="status">{step}</p>
      {!!results.length && !!ready.length && (
        <p>
          Up to {cost} new requests and {ready.length - cost} free follows.
          Limits are checked again before each save.
        </p>
      )}
      <div className="request-actions">
        {!!results.length && (
          <Button
            disabled={busy}
            onClick={() => {
              show([]);
              update('');
              set(chosen.filter((_, i) => !results[i]?.saved));
            }}
          >
            Edit selection
          </Button>
        )}
        {!results.length ? (
          <Button
            className="primary"
            disabled={!chosen.length || busy}
            onClick={() => void process(false)}
          >
            Review selection ({chosen.length})
          </Button>
        ) : (
          !!ready.length && (
            <Button
              disabled={busy}
              className="primary"
              onClick={() => void process(true)}
            >
              <PlusIcon />
              Confirm selection ({ready.length})
            </Button>
          )
        )}
      </div>
    </details>
  );
}
