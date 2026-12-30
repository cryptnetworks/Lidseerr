import {
  Customize,
  SaveSearch,
  HomeRows,
  ResultRows,
  useLayout,
} from './DiscoverRows.tsx';
import { unique } from './catalog-filters.mts';
import { translate as t, dateText } from './locale.mts';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ArrowPathIcon,
  InformationCircleIcon,
  CheckCircleIcon,
  MinusCircleIcon,
  ExclamationCircleIcon,
  QuestionMarkCircleIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  MusicalNoteIcon,
  MagnifyingGlassIcon,
  PlusIcon,
  XMarkIcon,
  ArrowLeftIcon,
  ClockIcon,
  CheckIcon,
  ArrowDownTrayIcon,
  SignalIcon,
} from '@heroicons/react/24/outline';
import type {
  AlbumStatus,
  Discovery,
  Music,
  Session,
  Shelf,
  Source,
} from '../shared/contracts.mts';
import { request } from './api.mts';
import { usePanel } from './Panel.tsx';
import { PlaybackBadges } from './LibrarySync.tsx';
import { SavedShelf, ListActions } from './Lists.tsx';
import type { RequestView } from '../shared/request-parity.mts';
import { AlbumAction, RequestShelf, RequestPicker } from './Requests.tsx';
import { Button, Alert, LoadingSpinner } from './components/Controls.tsx';

import { Cover } from './Cover.tsx';
// Seerr TitleCard's type and state overlays, translated to music evidence.
function MusicStatus({ item }: { item: Music }) {
  const state = item.availability;
  const library = item.library;
  const signal =
    state === 'Partial'
      ? (['partial', 'Partial import', ExclamationCircleIcon] as const)
      : state === 'Pending'
        ? (['pending', 'Pending review', ClockIcon] as const)
        : state === 'Approved'
          ? (['approved', 'Approved', ArrowDownTrayIcon] as const)
          : state === 'Imported'
            ? (['available', 'Verified import', CheckIcon] as const)
            : library
              ? (['available', 'In ' + library, CheckIcon] as const)
              : state === 'Files'
                ? (['files', 'Files reported by Lidarr', SignalIcon] as const)
                : state === 'Missing'
                  ? (['missing', 'Missing from Lidarr', PlusIcon] as const)
                  : undefined;
  if (!signal) return null;
  const [color, description, Icon] = signal;
  const label =
    t(description) +
    (library && description !== 'In ' + library ? ' · In ' + library : '');
  return (
    <span
      className={'music-signal ' + color}
      title={label}
      role="img"
      aria-label={label}
    >
      <Icon aria-hidden="true" />
    </span>
  );
}
type PickItem = (item: Music, trigger: HTMLButtonElement) => void;
function Rail({
  data,
  pick,
  discography,
  requestable,
}: {
  data: Shelf;
  pick: PickItem;
  discography: boolean;
  requestable: boolean;
}) {
  const id = useId();
  const track = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(discography);
  const [edges, setEdges] = useState([true, true]);
  const names = new Set<string>();
  const repeats = new Set<string>();
  for (const item of data.items) {
    if (item.kind !== 'artist') continue;
    if (names.has(item.title)) repeats.add(item.title);
    names.add(item.title);
  }
  useEffect(() => {
    const el = track.current!;
    const update = () =>
      setEdges([
        Math.abs(el.scrollLeft) < 2,
        Math.abs(el.scrollLeft) + el.clientWidth >= el.scrollWidth - 2,
      ]);
    const resize = new ResizeObserver(update);
    resize.observe(el);
    el.addEventListener('scroll', update);
    return () => {
      resize.disconnect();
      el.removeEventListener('scroll', update);
    };
  }, [data, more]);
  function step(direction: number) {
    const el = track.current!;
    const sign = getComputedStyle(el).direction === 'rtl' ? -1 : 1;
    el.scrollBy({ left: direction * sign * el.clientWidth * 0.85 });
  }
  return (
    <div className="rail" role="region" aria-label={data.title}>
      <div className="rail-title">
        <h2>
          <Button
            aria-controls={id}
            aria-expanded={more}
            onClick={() => setMore(!more)}
          >
            {t(data.title)}
            <ChevronRightIcon />
          </Button>
        </h2>
        {more ? (
          <Button onClick={() => setMore(false)}>{t('Show less')}</Button>
        ) : (
          <>
            <Button
              disabled={edges[0]}
              aria-label={'Previous ' + data.title}
              onClick={() => step(-1)}
            >
              <ChevronLeftIcon />
            </Button>
            <Button
              disabled={edges[1]}
              aria-label={'Next ' + data.title}
              onClick={() => step(1)}
            >
              <ChevronRightIcon />
            </Button>
          </>
        )}
      </div>
      <div
        id={id}
        className={more ? 'music-grid' : 'music-strip'}
        ref={track}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
          const current = (e.target as HTMLElement).closest('button');
          const next =
            (e.key === 'ArrowLeft') !==
            (getComputedStyle(e.currentTarget).direction === 'rtl')
              ? current?.previousElementSibling
              : current?.nextElementSibling;
          if (next instanceof HTMLElement) {
            e.preventDefault();
            next.focus();
          }
        }}
      >
        {data.items.map((item) => (
          <button
            className={'music-card ' + item.kind}
            key={[item.source, item.kind, item.id].join('-')}
            aria-haspopup={item.kind === 'album' ? 'dialog' : undefined}
            onClick={(e) => pick(item, e.currentTarget)}
          >
            <Cover item={item} />
            <MusicStatus item={item} />
            {item.kind === 'album' && (
              <>
                <span className="music-kind">{item.type || 'Album'}</span>
                <span className="hover-action" aria-hidden="true">
                  {item.library || item.availability === 'Imported'
                    ? 'View album'
                    : item.availability === 'Pending' ||
                        item.availability === 'Approved'
                      ? 'View request'
                      : requestable
                        ? 'Check & request'
                        : 'Details'}
                </span>
              </>
            )}
            <span className="card-info">
              {item.kind === 'album' && item.year && (
                <span className="card-year">{item.year}</span>
              )}
              <strong title={item.title}>{item.title}</strong>
              {item.kind === 'artist' ? (
                <small title={item.detail}>
                  {item.detail ||
                    (repeats.has(item.title) && item.mbid
                      ? 'MBID ' + item.mbid.slice(0, 8) + '…'
                      : item.genres?.[0] || item.type || 'Artist')}
                </small>
              ) : (
                item.artist && <small title={item.artist}>{item.artist}</small>
              )}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

function MetadataFields({ item }: { item: Music }) {
  return (
    <>
      {item.bio && (
        <details>
          <summary>About {item.title}</summary>
          <p>{item.bio}</p>
        </details>
      )}
      {item.aliases && <p>Also known as {item.aliases.join(' · ')}</p>}
      {item.credits && <p>Credits · {item.credits.join(' · ')}</p>}
      {item.labels && <p>Label · {item.labels.join(' · ')}</p>}
      {item.rating && (
        <p>
          Lidarr rating · {item.rating}/10 · {item.votes} votes
        </p>
      )}
      {item.editions?.length && (
        <details>
          <summary>Editions · {item.editions.length}</summary>
          {item.editions.map((e, n) => (
            <p key={n}>
              {e.monitored ? 'Monitored · ' : ''}
              {e.name}
            </p>
          ))}
        </details>
      )}
    </>
  );
}
function identifiers(item: Music) {
  const group = item.kind === 'album' ? item.mbid : undefined;
  const artist = item.kind === 'artist' ? item.mbid : item.artistMbid;
  if (!group && !artist) return null;
  return (
    <details className="music-ids">
      <summary>MusicBrainz IDs</summary>
      {artist && (
        <p>
          <a
            href={'https://musicbrainz.org/artist/' + artist}
            target="_blank"
            rel="noreferrer"
          >
            Artist ↗
          </a>{' '}
          <code>{artist}</code>
        </p>
      )}
      {group && (
        <p>
          <a
            href={'https://musicbrainz.org/release-group/' + group}
            target="_blank"
            rel="noreferrer"
          >
            Release group ↗
          </a>{' '}
          <code>{group}</code>
        </p>
      )}
    </details>
  );
}

const states = {
  imported: { label: 'In Lidarr', Icon: CheckCircleIcon },
  partial: { label: 'Partial import', Icon: ExclamationCircleIcon },
  missing: { label: 'Missing from Lidarr', Icon: MinusCircleIcon },
  unknown: { label: 'Import status unknown', Icon: QuestionMarkCircleIcon },
};
const profiles = {
  allowed: 'The metadata profile includes this release type.',
  excluded: 'The metadata profile excludes this release type.',
  unsupported: 'Lidseerr does not support this release type.',
  unknown: 'Metadata profile eligibility is unknown.',
};
const reasons = {
  unavailable: 'Lidarr could not verify this album.',
  ambiguous: 'The edition or track files could not be matched with confidence.',
  identity: 'The artist or release group could not be confirmed.',
  unconfigured: 'Lidarr setup is incomplete.',
};
function duration(seconds: number) {
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}
function TrackList({ tracks }: Pick<AlbumStatus, 'tracks'>) {
  const multidisc = tracks.some((t) => t.disc > 1);
  return (
    <div className="track-list">
      <h3>{t('Tracks')}</h3>
      <ol>
        {tracks.map((track, index) => {
          const file = track.hasFile;
          return (
            <li key={index}>
              {multidisc && track.disc !== tracks[index - 1]?.disc && (
                <strong>Disc {track.disc}</strong>
              )}
              <div className="track">
                <span>{track.number}</span>
                <span>{track.title}</span>
                {track.duration !== undefined && (
                  <time dateTime={'PT' + track.duration + 'S'}>
                    {duration(track.duration)}
                  </time>
                )}
                {file !== undefined && (
                  <span
                    className={file ? 'present' : 'absent'}
                    role="img"
                    aria-label={file ? 'File in Lidarr' : 'Missing file'}
                    title={file ? 'File in Lidarr' : 'Missing file'}
                  >
                    {file ? <CheckCircleIcon /> : <MinusCircleIcon />}
                  </span>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

// A delayed or unavailable public lookup must never gate Lidarr's import
// check, change the selected edition or affect whether a request is possible.
function Supplement({ item, session }: { item: Music; session: Session }) {
  type Details = { artist?: string; album?: string };
  const [info, set] = useState<Details>();
  useEffect(() => {
    let active = true;
    void request<Details>('metadata/album', session, {
      source: 'Lidarr',
      id: item.id,
      group: item.mbid ?? '',
      artist: item.artistMbid ?? '',
    })
      .then((value) => {
        if (active) set(value);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [item.id, item.mbid, item.artistMbid, session]);
  if (!info?.artist && !info?.album) return null;
  return (
    <div className="release-info">
      <h3>MusicBrainz</h3>
      {info.album && (
        <p>
          <b>Release group</b> · {info.album}
        </p>
      )}
      {info.artist && (
        <p>
          <b>Artist</b> · {info.artist}
        </p>
      )}
    </div>
  );
}

type CheckedAlbum = {
  group: string;
  artist: string;
  availability: 'Imported' | 'Partial' | 'Missing';
};
function Evidence({ item, session }: { item: Music; session: Session }) {
  const [status, setStatus] = useState<AlbumStatus>();
  const [lastChecked, setLastChecked] = useState<Date>();
  const [attempt, retry] = useState(0);
  const [busy, checking] = useState(true);
  useEffect(() => {
    let current = true;
    void request<AlbumStatus>('album', session, {
      source: 'Lidarr',
      id: item.id,
      group: item.mbid ?? '',
      artist: item.artistMbid ?? '',
    })
      .then((value) => {
        if (current) {
          setStatus(value);
          if (item.mbid && item.artistMbid && value.state !== 'unknown') {
            window.dispatchEvent(
              new CustomEvent<CheckedAlbum>('lidseerr:album-checked', {
                detail: {
                  group: item.mbid,
                  artist: item.artistMbid,
                  availability:
                    value.state === 'imported'
                      ? 'Imported'
                      : value.state === 'partial'
                        ? 'Partial'
                        : 'Missing',
                },
              }),
            );
          }
        }
      })
      .catch(() => {
        if (current)
          setStatus({
            state: 'unknown',
            reason: 'unavailable',
            tracks: [],
            profile: 'unknown',
          });
      })
      .finally(() => {
        if (current) {
          setLastChecked(new Date());
          checking(false);
        }
      });
    return () => {
      current = false;
    };
  }, [item.id, item.mbid, item.artistMbid, session, attempt]);

  if (!status) return <LoadingSpinner label="Checking Lidarr…" />;
  const { Icon, label } = states[status.state];
  const checked = status.observedAt ? new Date(status.observedAt) : lastChecked;
  return (
    <>
      <PlaybackBadges playback={status.playback} />
      {!busy &&
        !status.playback?.some((p) => p.state === 'playable') &&
        status.state !== 'imported' &&
        item.mbid &&
        item.artistMbid && (
          <AlbumAction session={session} item={item} status={status} />
        )}
      <ListActions item={item} session={session} />
      <div className="album-check" aria-busy={busy}>
        <div role="status">
          <h3 className={status.state}>
            <Icon aria-hidden="true" />
            {status.state === 'missing' && status.expected
              ? 'Missing track files'
              : label}
          </h3>
          {status.reason && <p>{reasons[status.reason]}</p>}
          {status.covered !== undefined && status.expected !== undefined && (
            <p>
              {status.covered} of {status.expected} tracks have files in Lidarr.
            </p>
          )}
          {checked && (
            <p>
              {status.observedAt ? 'Checked' : 'Last attempt'}{' '}
              <time dateTime={checked.toISOString()}>{dateText(checked)}</time>
            </p>
          )}
        </div>
        <Button
          busy={busy}
          onClick={() => {
            checking(true);
            retry(attempt + 1);
          }}
        >
          <ArrowPathIcon aria-hidden="true" />
          {status.state === 'unknown' ? 'Try again' : 'Recheck'}
        </Button>
      </div>
      <div className="release-info">
        {status.edition && (
          <p>
            <b>Edition</b> · {status.edition}
          </p>
        )}
        <p>{profiles[status.profile]}</p>
        <p>
          Editions in the same MusicBrainz release group share one request.
          Lidarr chooses the edition to import.
        </p>
      </div>
      {status.tracks.length > 0 && <TrackList tracks={status.tracks} />}
    </>
  );
}

function MusicBrainzMatch({
  session,
  item,
}: {
  session: Session;
  item: Music;
}) {
  const body = useMemo(
    () => ({ group: item.mbid!, artist: item.artistMbid! }),
    [item],
  );
  const match = usePanel<Music>(session, 'metadata/match', { body });
  if (match.error) return match.feedback;
  if (!match.data)
    return <LoadingSpinner label="Matching release group in Lidarr…" />;
  return (
    <>
      <p className="catalog-note">
        <CheckCircleIcon />
        Matched in Lidarr · {match.data.artist} · {match.data.title}
      </p>
      <Evidence session={session} item={match.data} />
    </>
  );
}

function Album({
  item,
  session,
  close,
  artist,
  source,
  find,
}: {
  item: Music;
  session: Session;
  close: () => void;
  artist?: (m: Music) => void;
  source: Source | 'MusicBrainz';
  find: (title: string) => void;
}) {
  const popup = useRef<HTMLDialogElement>(null);
  const [expanded, expand] = useState(
    () =>
      location.hash.startsWith('#discover/') && history.state?.detail !== true,
  );
  useEffect(() => {
    const el = popup.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const types = [
    ...new Set([item.type || 'Album', ...(item.secondaryTypes ?? [])]),
  ];
  return (
    <dialog
      ref={popup}
      className={expanded ? 'album-page' : undefined}
      aria-labelledby="album-title"
      onClose={close}
      onClick={(e) => {
        if (e.target === popup.current) popup.current.close();
      }}
    >
      <div className="album-scroll">
        <Button
          className="dismiss"
          aria-label="Close album"
          onClick={() => popup.current?.close()}
        >
          <XMarkIcon />
        </Button>
        <div className="album-info">
          {item.art && <img className="art-background" src={item.art} alt="" />}
          <Cover item={item} />
          <div>
            <p className="release-type">
              {[...types, item.year].filter(Boolean).join(' · ')}
            </p>
            <h2 id="album-title">{item.title}</h2>
            <p className="album-credit">{item.artist}</p>
            {item.library && (
              <span className="library-mark">
                <CheckCircleIcon />
                In {item.library}
              </span>
            )}
            <p>{item.detail}</p>
            <p>{item.genres?.join(' · ')}</p>
            <MetadataFields item={item} />
            <div className="album-links">
              <Button
                className="artist-link"
                aria-pressed={expanded}
                onClick={() => expand(!expanded)}
              >
                {t(expanded ? 'Compact view' : 'Full album page')}
              </Button>
              {artist && item.artistId && item.artist && (
                <Button
                  className="artist-link"
                  onClick={() =>
                    artist({
                      kind: 'artist',
                      id: item.artistId!,
                      title: item.artist!,
                      mbid: item.artistMbid,
                      source: source === 'MusicBrainz' ? undefined : source,
                    })
                  }
                >
                  {t('View artist')} <ChevronRightIcon />
                </Button>
              )}
            </div>
          </div>
        </div>
        <div className="album-body">
          {source === 'MusicBrainz' ? (
            item.artistMbid ? (
              <MusicBrainzMatch session={session} item={item} />
            ) : (
              <p className="catalog-note">
                Multiple artists share this credit. Find the exact release in
                Lidarr before requesting it.{' '}
                <Button onClick={() => find(item.title)}>Find in Lidarr</Button>
              </p>
            )
          ) : source === 'Lidarr' ? (
            <>
              <Evidence session={session} item={item} />
              {(!item.mbid || !item.artistMbid) && (
                <p className="catalog-note">
                  This entry has no verified artist and release group.{' '}
                  <Button onClick={() => find(item.title)}>Find a match</Button>
                </p>
              )}
            </>
          ) : (
            <div className="album-action">
              <div>
                In {source}. This copy has no confirmed Lidarr match. Check
                other editions by artist and title.
              </div>
              <Button onClick={() => find(item.title)}>
                <MagnifyingGlassIcon /> Search editions
              </Button>
            </div>
          )}
          {source === 'Lidarr' && (item.mbid || item.artistMbid) && (
            <Supplement session={session} item={item} />
          )}
          {identifiers(item)}
        </div>
      </div>
    </dialog>
  );
}

type ResultsProps = {
  section?: string;
  session: Session;
  source?: Source;
  term: string;
  artist?: Music;
  pick: PickItem;
  external?: boolean;
  find: (value: string) => void;
  layout: ReturnType<typeof useLayout>;
  openRequests: (view: RequestView, id?: number) => void;
  searchMusic: (term: string) => void;
};
function Results({
  section,
  session,
  source,
  term,
  artist,
  pick,
  external,
  find,
  layout,
  openRequests,
  searchMusic,
}: ResultsProps) {
  const [data, set] = useState<Discovery>();
  const [page, nextPage] = useState(0);
  const [paging, more] = useState(false);
  const [nextError, problem] = useState(false);
  async function append() {
    if (paging || !external || !data?.more) return;
    more(true);
    problem(false);
    try {
      const next = await request<Discovery>('metadata/search', session, {
        query: artist ? '' : term,
        artist: artist?.id ?? '',
        page: String(page + 1),
      });
      const grouped = new Map(data.shelves.map((s) => [s.title, [...s.items]]));
      for (const row of next.shelves) {
        const values = grouped.get(row.title) ?? [];
        for (const item of row.items)
          if (!values.some((i) => i.id === item.id)) values.push(item);
        grouped.set(row.title, values);
      }
      set({
        ...data,
        more: next.more,
        shelves: [...grouped].map(([title, items]) => ({ title, items })),
      });
      nextPage(page + 1);
    } catch {
      problem(true);
    } finally {
      more(false);
    }
  }
  const [error, fail] = useState('');
  const [retry, reload] = useState(0);
  useEffect(() => {
    let current = true;
    fail('');
    set(undefined);
    nextPage(0);
    problem(false);
    async function load() {
      const fields = { query: artist ? '' : term, artist: artist?.id ?? '' };
      const feed: Discovery = external
        ? {
            sources: [],
            ...(await request<{ shelves: Shelf[] }>(
              'metadata/search',
              session,
              fields,
            )),
          }
        : await request<Discovery>('discover', session, {
            source: source ?? 'All',
            ...fields,
          });
      if (current) set(feed);
    }
    const changes = () => {
      if (!external)
        void load().catch(() => {
          if (current) fail('Refresh to check current availability.');
        });
    };
    // Reflect a fresh album inspection without repeating a catalog search.
    const checked = (event: Event) => {
      const { group, artist, availability } = (
        event as CustomEvent<CheckedAlbum>
      ).detail;
      set(
        (feed) =>
          feed && {
            ...feed,
            shelves: feed.shelves.map((row) => ({
              ...row,
              items: row.items.map((item) => {
                if (
                  item.kind !== 'album' ||
                  item.mbid !== group ||
                  item.artistMbid !== artist
                )
                  return item;
                if (
                  availability !== 'Imported' &&
                  (item.availability === 'Pending' ||
                    item.availability === 'Approved')
                )
                  return item;
                return { ...item, availability };
              }),
            })),
          },
      );
    };
    window.addEventListener('lidseerr:album-checked', checked);
    window.addEventListener('lidseerr:requests-changed', changes);
    void load().catch((error: unknown) => {
      if (current)
        fail(
          error instanceof Error &&
            [
              'Use an artist or album name.',
              'MusicBrainz search is disabled.',
              'Select a current MusicBrainz result and try again.',
              'MusicBrainz search is unavailable. Try again later.',
              'Too many music lookups. Try again in a minute.',
              'Library busy. Try again shortly.',
              'Lidarr search unavailable. Try again later.',
              'Select the artist from a current library result.',
            ].includes(error.message)
            ? error.message
            : external
              ? 'MusicBrainz search is unavailable. Wait a minute and try again.'
              : 'Couldn’t load this library.',
        );
    });
    return () => {
      current = false;
      window.removeEventListener('lidseerr:album-checked', checked);
      window.removeEventListener('lidseerr:requests-changed', changes);
    };
  }, [artist, retry, session, source, term, external]);
  const again = <Button onClick={() => reload(retry + 1)}>Try again</Button>;
  if (error)
    return (
      <Alert>
        {error} {again}
      </Alert>
    );
  if (!data)
    return (
      <div className="loader">
        <LoadingSpinner label="Loading music…" />
      </div>
    );
  if (!external && !data.sources.length)
    return (
      <article className="empty">
        <MusicalNoteIcon />
        <h2>No library connected</h2>
        <p>
          {session.user.role === 'admin'
            ? 'Configure Lidarr, Plex, Jellyfin or Navidrome in Setup.'
            : 'Ask your administrator to connect a music library.'}
        </p>
      </article>
    );
  const requestable = !!external || data.sources.includes('Lidarr');
  const kind =
    section === 'Albums'
      ? 'album'
      : section === 'Artists'
        ? 'artist'
        : undefined;
  const grouped = kind
    ? unique(
        data.shelves.flatMap((s) => s.items).filter((i) => i.kind === kind),
      )
    : [];
  const shelves = kind
    ? grouped.length
      ? [{ title: section!, items: grouped }]
      : []
    : data.shelves;
  const render = (row: Shelf, expanded = false) => (
    <Rail
      key={row.title}
      data={row}
      discography={!!artist || expanded}
      requestable={requestable}
      pick={pick}
    />
  );
  const picker = (row: Shelf) =>
    requestable ? (
      <RequestPicker
        key={
          (external ? 'mb' : 'lidarr') +
          (artist?.id ?? '') +
          row.items.map((i) => i.id).join(',')
        }
        session={session}
        items={row.items.filter(
          (i) =>
            i.kind === 'album' &&
            (external ||
              i.source === 'Lidarr' ||
              (!i.source && data.source === 'Lidarr')) &&
            i.artistMbid &&
            i.mbid &&
            (!artist || i.artistMbid === artist.mbid),
        )}
        source={external ? 'MusicBrainz' : 'Lidarr'}
      />
    ) : null;
  const partial =
    data.source === 'Lidarr' &&
    artist &&
    (data.limited || data.shelves.some((s) => s.title === 'Matching Albums'));
  const search = term && !artist;
  return (
    <>
      {!!data.unavailable?.length && (
        <p className="catalog-note" role="status">
          {data.unavailable.join(', ')} unavailable. Showing other results.{' '}
          {again}
        </p>
      )}
      {partial ? (
        <p className="catalog-note">
          <InformationCircleIcon />
          Lidarr returned matching albums only. This list may be incomplete.
        </p>
      ) : (
        (data.limited || data.lookupUnavailable) && (
          <div className="catalog-note" role="status">
            <InformationCircleIcon aria-hidden="true" />
            <p>
              {data.lookupUnavailable
                ? 'Lidarr’s metadata search is unavailable. '
                : ''}
              Local results include artists and their latest and upcoming
              albums. Open an artist for older releases.
            </p>
            {data.lookupUnavailable && again}
          </div>
        )
      )}
      {!shelves.length ? (
        <article className="empty">
          <MusicalNoteIcon />
          <h2>{search ? t('No matches') : 'No music found'}</h2>
          <p>
            {search
              ? 'Try an artist name or a different title.'
              : partial
                ? 'Search by album title to find a specific release.'
                : 'No entries were returned for this selection.'}
          </p>
          {!external && !term && (
            <Button
              className="primary"
              onClick={() => find(term || artist?.title || '')}
            >
              <PlusIcon />
              Search music
            </Button>
          )}
        </article>
      ) : !artist && !term && !kind ? (
        <HomeRows
          shelves={shelves}
          layout={layout}
          find={find}
          render={render}
          picker={picker}
          recent={
            <RequestShelf session={session} openRequests={openRequests} />
          }
          saved={<SavedShelf session={session} searchMusic={searchMusic} />}
        />
      ) : (
        <ResultRows
          shelves={shelves}
          render={render}
          picker={artist ? picker : undefined}
        />
      )}
      {external && data.more && (
        <Button busy={paging} onClick={() => void append()}>
          Load more from MusicBrainz
        </Button>
      )}
      {nextError && (
        <Alert>
          Could not load the next page. Your current results are unchanged.
        </Alert>
      )}
    </>
  );
}

export function Discover({
  session,
  section,
  term,
  clear,
  externalSearch: external,
  focusSearch,
  openSetup,
  openRequests,
  searchMusic,
}: {
  session: Session;
  section: string;
  term: string;
  clear: () => void;
  externalSearch: boolean;
  focusSearch: () => void;
  openSetup: () => void;
  openRequests: (view: RequestView, id?: number) => void;
  searchMusic: (term: string, external?: boolean) => void;
}) {
  const layout = useLayout(session);
  const library = usePanel<Source[]>(session, 'libraries');
  const providers = library.data ?? [];
  const hasLidarr = providers.includes('Lidarr');
  const metadata = usePanel<{ enabled: boolean }>(session, 'metadata/search');
  const [matching, checking] = useState(false);
  const [artist, open] = useState<Music>();
  const [album, details] = useState<Music>();
  const heading = useRef<HTMLHeadingElement>(null);
  const origin = useRef<{ button: HTMLButtonElement; scroll: number }>(null);
  const [unavailable, report] = useState(false);
  const activeSource = artist?.source ?? 'Lidarr';
  const trail = useRef(
    new Map<string, { artist?: Music; album?: Music; scroll: number }>(),
  );
  const routeVersion = useRef(0);
  useEffect(() => {
    let mounted = true;
    function loadRoute() {
      const current = ++routeVersion.current;
      const route = location.hash;
      report(false);
      if (!route.startsWith('#discover/')) {
        if (['#discover', '#albums', '#artists', ''].includes(route)) {
          details(undefined);
          open(undefined);
        }
        return;
      }
      const known = trail.current.get(route);
      if (known) {
        open(known.artist);
        details(known.album);
        requestAnimationFrame(() => window.scrollTo(0, known.scroll));
        return;
      }
      const match = /^#discover\/([a-f0-9-]{36})(?:\/([a-f0-9-]{36}))?$/.exec(
        route,
      );
      if (!match) {
        report(true);
        return;
      }
      void request<Music>('discover/open', session, {
        artist: match[1],
        group: match[2] ?? '',
      })
        .then((item) => {
          if (!mounted || current !== routeVersion.current) return;
          if (item.kind === 'artist') {
            open(item);
            details(undefined);
          } else {
            details(item);
            open(undefined);
          }
        })
        .catch(() => {
          if (mounted && current === routeVersion.current) report(true);
        });
    }
    if (location.hash.startsWith('#discover/')) loadRoute();
    window.addEventListener('hashchange', loadRoute);
    return () => {
      mounted = false;
      window.removeEventListener('hashchange', loadRoute);
    };
  }, [session]);
  function mark(currentArtist?: Music, currentAlbum?: Music, replace = false) {
    ++routeVersion.current;
    if (
      external ||
      (currentAlbum?.source ?? currentArtist?.source ?? 'Lidarr') !== 'Lidarr'
    )
      return;
    const id = currentAlbum ? currentAlbum.artistMbid : currentArtist?.mbid;
    const route =
      id && (!currentAlbum || currentAlbum.mbid)
        ? '#discover/' + id + (currentAlbum ? '/' + currentAlbum.mbid : '')
        : '#discover';
    if (id)
      trail.current.set(route, {
        artist: currentArtist,
        album: currentAlbum,
        scroll: currentAlbum ? window.scrollY : 0,
      });
    if (location.hash !== route) {
      if (replace) history.replaceState(null, '', route);
      else {
        if (!location.hash) history.replaceState(null, '', '#discover');
        history.pushState({ detail: true }, '', route);
      }
    }
  }
  function closeAlbum() {
    details(undefined);
    if (!external && location.hash.startsWith('#discover/')) {
      if (trail.current.has(location.hash)) history.back();
      else {
        history.replaceState(null, '', '#discover');
      }
    }
  }
  function find(title: string) {
    details(undefined);
    if (!title) return focusSearch();
    searchMusic(title);
  }
  function viewArtist(item: Music) {
    mark(item);
    details(undefined);
    open(item);
    window.scrollTo(0, 0);
    requestAnimationFrame(() =>
      heading.current?.focus({ preventScroll: true }),
    );
  }
  async function pick(item: Music, button: HTMLButtonElement) {
    if (!artist) origin.current = { button, scroll: window.scrollY };
    button.focus({ preventScroll: true });
    const id = item.kind === 'artist' ? item.mbid : item.artistMbid;
    if (
      !external &&
      hasLidarr &&
      item.source &&
      item.source !== 'Lidarr' &&
      item.mbid &&
      id
    ) {
      const seq = ++routeVersion.current;
      checking(true);
      try {
        const exact = await request<Music>('discover/open', session, {
          artist: id,
          group: item.kind === 'artist' ? '' : item.mbid,
        });
        if (seq !== routeVersion.current || !button.isConnected) return;
        item = {
          ...exact,
          source: 'Lidarr',
          library: item.library ?? (item.source as Music['library']),
          art: exact.art || item.art,
        };
      } catch {
        if (seq !== routeVersion.current || !button.isConnected) return;
        // Keep the original listing. A title cannot authorize a request.
      } finally {
        checking(false);
      }
    }
    if (item.kind === 'artist') viewArtist(item);
    else {
      mark(artist, item);
      details(item);
    }
  }
  function back() {
    if (!artist) return clear();
    mark(undefined, undefined, true);
    open(undefined);
    const prior = origin.current;
    if (prior)
      requestAnimationFrame(() => {
        window.scrollTo(0, prior.scroll);
        prior.button.focus({ preventScroll: true });
      });
  }
  return (
    <div className="discovery">
      <div
        className={
          'discover-top' +
          (!artist && !term && section === 'Discover' ? ' home-toolbar' : '')
        }
      >
        {(artist || term) && (
          <Button aria-label="Back" onClick={back}>
            <ArrowLeftIcon />
          </Button>
        )}
        <h1
          tabIndex={-1}
          ref={heading}
          className={
            !artist && !term && section === 'Discover' ? 'visually-hidden' : ''
          }
        >
          {artist?.title || (term ? 'Results for “' + term + '”' : t(section))}
        </h1>
        {!artist && !term && section === 'Discover' && (
          <Customize layout={layout} />
        )}
        {term && !artist && <SaveSearch layout={layout} term={term} />}
      </div>
      {library.feedback}
      {unavailable && (
        <Alert>
          This music is no longer available.{' '}
          <Button onClick={clear}>Back to Discover</Button>
        </Alert>
      )}
      {matching && <LoadingSpinner label="Matching music…" />}
      {library.data && !hasLidarr && session.user.role === 'admin' && (
        <div className="catalog-note">
          Connect Lidarr to enable requests.{' '}
          <Button onClick={openSetup}>Open Setup</Button>
        </div>
      )}
      {term && !artist && (metadata.data?.enabled || external) && (
        <div className="tabs" aria-label="Search results">
          <Button aria-pressed={!external} onClick={() => searchMusic(term)}>
            {t('Music')}
          </Button>
          <Button
            aria-pressed={external}
            onClick={() => searchMusic(term, true)}
          >
            {t('Search MusicBrainz')}
          </Button>
        </div>
      )}
      {external && !artist && (
        <p role="status">MusicBrainz results for “{term}”</p>
      )}
      {artist && (
        <div className="artist-meta">
          <Cover item={artist} />
          <div>
            <p>
              {[
                artist.type || 'Artist',
                artist.detail,
                artist.genres?.join(' · '),
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
            <MetadataFields item={artist} />
            {identifiers(artist)}
            {activeSource === 'Lidarr' && !external && (
              <ListActions session={session} item={artist} />
            )}
          </div>
        </div>
      )}
      {/* Keep the original shelves mounted so focus, expansion and scroll position survive a round trip. */}
      <div hidden={!!artist}>
        {library.data && (
          <Results
            session={session}
            section={section}
            term={term}
            pick={pick}
            find={find}
            layout={layout}
            openRequests={openRequests}
            searchMusic={searchMusic}
            external={external}
          />
        )}
      </div>
      {artist && (
        <Results
          session={session}
          source={activeSource}
          term={term}
          artist={artist}
          pick={pick}
          find={find}
          layout={layout}
          openRequests={openRequests}
          searchMusic={searchMusic}
          external={external}
        />
      )}
      {album && activeSource && (
        <Album
          key={album.id}
          item={album}
          session={session}
          source={external ? 'MusicBrainz' : (album.source ?? activeSource)}
          find={find}
          close={closeAlbum}
          artist={
            artist &&
            (artist.id === album.artistId ||
              (artist.mbid && artist.mbid === album.artistMbid))
              ? undefined
              : viewArtist
          }
        />
      )}
    </div>
  );
}
