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
  ServerStackIcon,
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
import { AlbumAction } from './Requests.tsx';
import { Button, Alert, LoadingSpinner } from './components/Controls.tsx';

function Cover({ item }: { item: Music }) {
  const [failed, fail] = useState('');
  // Keep the same fallback across visits without sending artwork requests
  // to an external provider. Real server-supplied covers take precedence.
  let tone = 0;
  for (const c of item.title + (item.mbid ?? item.id))
    tone = (tone * 31 + c.charCodeAt(0)) % 997;
  tone %= 8;
  const initials = item.title
    .split(/\s+/)
    .filter((word) => /[\p{L}\p{N}]/u.test(word))
    .slice(0, 2)
    .map((word) => Array.from(word)[0])
    .join('')
    .toUpperCase();
  return (
    <span className={'cover ' + item.kind + ' tone-' + tone} aria-hidden="true">
      {item.kind === 'artist' ? (
        <span className="artist-initials">{initials}</span>
      ) : (
        <span className="vinyl" />
      )}
      {item.art && failed !== item.art && (
        <img
          loading="lazy"
          alt=""
          src={item.art}
          onError={() => fail(item.art!)}
        />
      )}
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
        el.scrollLeft < 2,
        el.scrollLeft + el.clientWidth >= el.scrollWidth - 2,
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
    el.scrollBy({ left: direction * el.clientWidth * 0.85 });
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
            {data.title}
            <ChevronRightIcon />
          </Button>
        </h2>
        {more ? (
          <Button onClick={() => setMore(false)}>Show less</Button>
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
            e.key === 'ArrowLeft'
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
            key={item.kind + '-' + item.id}
            aria-haspopup={item.kind === 'album' ? 'dialog' : undefined}
            onClick={(e) => pick(item, e.currentTarget)}
          >
            <Cover item={item} />
            {requestable && item.kind === 'album' && (
              <span className="card-action">
                <PlusIcon aria-hidden="true" /> <span>Check &amp; request</span>
              </span>
            )}
            <strong title={item.title}>{item.title}</strong>
            {item.kind === 'album' && !discography && item.artist && (
              <small title={item.artist}>{item.artist}</small>
            )}
            <small title={item.detail}>
              {item.kind === 'artist'
                ? item.detail ||
                  (repeats.has(item.title) && item.mbid
                    ? 'MBID ' + item.mbid.slice(0, 8) + '…'
                    : item.genres?.[0] || item.type || 'Artist')
                : [item.type, item.year].filter(Boolean).join(' · ')}
            </small>
          </button>
        ))}
      </div>
    </div>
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
          Artist <code>{artist}</code>
        </p>
      )}
      {group && (
        <p>
          Release group <code>{group}</code>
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
      <h3>Tracks</h3>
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
        if (current) setStatus(value);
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
              <time dateTime={checked.toISOString()}>
                {checked.toLocaleString()}
              </time>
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
      {!busy && status.state !== 'imported' && item.mbid && item.artistMbid && (
        <AlbumAction session={session} item={item} status={status} />
      )}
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
          <Cover item={item} />
          <div>
            <p className="release-type">
              {[...types, item.year].filter(Boolean).join(' · ')}
            </p>
            <h2 id="album-title">{item.title}</h2>
            <p className="album-credit">{item.artist}</p>
            <p>{item.detail}</p>
            <p>{item.genres?.join(' · ')}</p>
            {artist && item.artistId && item.artist && (
              <Button
                className="artist-link"
                onClick={() =>
                  artist({
                    kind: 'artist',
                    id: item.artistId!,
                    title: item.artist!,
                    mbid: item.artistMbid,
                  })
                }
              >
                View artist <ChevronRightIcon />
              </Button>
            )}
          </div>
        </div>
        <div className="album-body">
          {source === 'MusicBrainz' ? (
            <MusicBrainzMatch session={session} item={item} />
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
                Listed in {source}. Check the matching release in Lidarr before
                requesting it.
              </div>
              <Button className="primary" onClick={() => find(item.title)}>
                <MagnifyingGlassIcon /> Find in catalog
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
  session: Session;
  source?: Source;
  term: string;
  artist?: Music;
  pick: PickItem;
  external?: boolean;
};
function Results({
  session,
  source,
  term,
  artist,
  pick,
  external,
}: ResultsProps) {
  const [data, set] = useState<Discovery>();
  const [error, fail] = useState('');
  const [retry, reload] = useState(0);
  useEffect(() => {
    let current = true;
    fail('');
    set(undefined);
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
            source: source ?? '',
            ...fields,
          });
      if (current) set(feed);
    }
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
  const partial =
    data.source === 'Lidarr' &&
    artist &&
    (data.limited || data.shelves.some((s) => s.title === 'Matching Albums'));
  const search = term && !artist;
  return (
    <>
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
      {!data.shelves.length ? (
        <article className="empty">
          <MusicalNoteIcon />
          <h2>{search ? 'No matches' : 'No music found'}</h2>
          <p>
            {search
              ? 'Try an artist name or a different title.'
              : partial
                ? 'Search by album title to find a specific release.'
                : 'No entries were returned for this selection.'}
          </p>
        </article>
      ) : (
        data.shelves.map((row) => (
          <Rail
            key={row.title}
            data={row}
            discography={!!artist}
            requestable={!!external || data.source === 'Lidarr'}
            pick={pick}
          />
        ))
      )}
    </>
  );
}

export function Discover({
  session,
  source,
  select,
  term,
  clear,
  requesting,
  openSetup,
}: {
  session: Session;
  source?: Source;
  select: (name: Source) => void;
  term: string;
  clear: () => void;
  requesting: boolean;
  openSetup: () => void;
}) {
  const library = usePanel<Source[]>(session, 'libraries');
  const sources = library.data ?? [];
  const [finding, showSearch] = useState(requesting);
  const [input, setInput] = useState('');
  const [lookup, search] = useState<{ term: string; external: boolean }>();
  const [musicBrainz, enable] = useState<boolean>();
  const searchBox = useRef<HTMLInputElement>(null);
  const canRequest = sources.includes('Lidarr');
  useEffect(() => {
    let current = true;
    if (finding) {
      searchBox.current?.focus();
      void request<{ enabled: boolean }>('metadata/search', session)
        .then(({ enabled }) => {
          if (current) enable(enabled);
        })
        .catch(() => {
          if (current) enable(false);
        });
    }
    return () => {
      current = false;
    };
  }, [finding, session]);
  const [artist, open] = useState<Music>();
  const [album, details] = useState<Music>();
  const heading = useRef<HTMLHeadingElement>(null);
  const origin = useRef<{ button: HTMLButtonElement; scroll: number }>(null);
  const selected = source && sources.includes(source) ? source : sources[0];
  const external = !!lookup?.external;
  const activeSource = finding ? 'Lidarr' : selected;
  const activeTerm = finding ? (lookup?.term ?? '') : term;
  function find(title: string) {
    details(undefined);
    open(undefined);
    showSearch(true);
    search(undefined);
    setInput(title);
    window.scrollTo(0, 0);
    requestAnimationFrame(() => searchBox.current?.focus());
  }

  function viewArtist(item: Music) {
    details(undefined);
    open(item);
    window.scrollTo(0, 0);
    requestAnimationFrame(() =>
      heading.current?.focus({ preventScroll: true }),
    );
  }
  function pick(item: Music, button: HTMLButtonElement) {
    if (!artist) origin.current = { button, scroll: window.scrollY };
    if (item.kind === 'artist') viewArtist(item);
    else {
      button.focus({ preventScroll: true });
      details(item);
    }
  }
  function back() {
    if (!artist) {
      if (!finding || requesting) return clear();
      search(undefined);
      showSearch(false);
      return;
    }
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
      <div className="discover-top">
        {(artist || term || finding) && (
          <Button aria-label="Back" onClick={back}>
            <ArrowLeftIcon />
          </Button>
        )}
        <h1 tabIndex={-1} ref={heading}>
          {artist?.title ||
            (finding
              ? 'Request music'
              : term
                ? 'Results for “' + term + '”'
                : 'Discover')}
        </h1>
        {!finding && sources.length > 0 && (
          <label className="source">
            <ServerStackIcon aria-hidden="true" />
            {sources.length === 1 ? (
              sources[0]
            ) : (
              <select
                aria-label="Music library"
                value={selected}
                onChange={(e) => {
                  open(undefined);
                  select(e.target.value as Source);
                  window.scrollTo(0, 0);
                }}
              >
                {sources.map((name) => (
                  <option key={name}>{name}</option>
                ))}
              </select>
            )}
          </label>
        )}
        {!finding && (
          <Button
            className="primary request-entry"
            onClick={() => find(artist?.title || term)}
          >
            <PlusIcon /> Request music
          </Button>
        )}
      </div>
      {library.feedback}
      {finding && !artist && (
        <form
          className="request-search"
          role="search"
          aria-label="Request music"
          onSubmit={(e) => {
            e.preventDefault();
            if (input.trim() && canRequest)
              search({ term: input.trim(), external: false });
          }}
        >
          <label htmlFor="request-title">Find an artist or album</label>
          <div>
            <input
              ref={searchBox}
              id="request-title"
              type="search"
              required
              maxLength={100}
              placeholder="Artist or album name"
              value={input}
              aria-describedby="request-privacy"
              onChange={(e) => setInput(e.target.value)}
            />
            {canRequest && (
              <Button
                type="submit"
                className="primary"
                disabled={!input.trim()}
              >
                <MagnifyingGlassIcon /> Search Lidarr
              </Button>
            )}
            {musicBrainz && (
              <Button
                onClick={() => search({ term: input.trim(), external: true })}
                disabled={!input.trim()}
              >
                Search MusicBrainz
              </Button>
            )}
          </div>
          <p id="request-privacy">
            {canRequest &&
              'Lidarr may share your search with its metadata provider. '}
            {musicBrainz &&
              'MusicBrainz receives only searches you send to it.'}
            {musicBrainz === false &&
              session.user.role === 'admin' &&
              ' Enable MusicBrainz search in Settings → Metadata Providers.'}
          </p>
          {library.data && !canRequest && (
            <div className="catalog-note">
              <InformationCircleIcon />{' '}
              {session.user.role === 'admin' ? (
                <>
                  Connect Lidarr to accept album requests.
                  <Button onClick={openSetup}>Open Setup</Button>
                </>
              ) : (
                'Ask your administrator to connect Lidarr to enable requests.'
              )}
            </div>
          )}
        </form>
      )}
      {finding && artist && (
        <p className="catalog-note">
          {external
            ? 'MusicBrainz · Up to 100 albums and EPs'
            : 'Lidarr catalog'}
        </p>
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
            {identifiers(artist)}
          </div>
        </div>
      )}
      {/* Keep the original shelves mounted so focus, expansion and scroll position survive a round trip. */}
      <div hidden={!!artist}>
        {finding && lookup && (
          <p className="search-caption" role="status">
            {external ? 'MusicBrainz' : 'Lidarr'} results for “{lookup.term}”
          </p>
        )}
        {library.data && (!finding || lookup) && (
          <Results
            key={
              finding
                ? (external ? 'MusicBrainz' : 'catalog') + activeTerm
                : selected
            }
            session={session}
            source={activeSource}
            term={activeTerm}
            pick={pick}
            external={external}
          />
        )}
      </div>
      {artist && (
        <Results
          session={session}
          source={activeSource}
          term={activeTerm}
          artist={artist}
          pick={pick}
          external={external}
        />
      )}
      {album && activeSource && (
        <Album
          key={album.id}
          item={album}
          session={session}
          source={external ? 'MusicBrainz' : activeSource}
          find={find}
          close={() => details(undefined)}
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
