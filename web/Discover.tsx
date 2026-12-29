import { useEffect, useRef, useState } from 'react';
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  MusicalNoteIcon,
  UserIcon,
  XMarkIcon,
  ArrowLeftIcon,
  ServerStackIcon,
} from '@heroicons/react/24/outline';
import type {
  Discovery,
  Music,
  Session,
  Shelf,
  Source,
} from '../shared/contracts.mts';
import { request } from './api.mts';
import { Button, Alert, LoadingSpinner } from './components/Controls.tsx';

function Cover({ item }: { item: Music }) {
  const [failed, fail] = useState('');
  const Icon = item.kind === 'artist' ? UserIcon : MusicalNoteIcon;
  return (
    <span className={'cover ' + item.kind} aria-hidden="true">
      <Icon />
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
function Rail({ data, pick }: { data: Shelf; pick: (item: Music) => void }) {
  const track = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(data.title === 'Discography');
  const [edges, setEdges] = useState([true, true]);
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
          <Button aria-expanded={more} onClick={() => setMore(!more)}>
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
            key={item.id}
            onClick={() => pick(item)}
          >
            <Cover item={item} />
            <strong title={item.title}>{item.title}</strong>
            <small>
              {item.kind === 'artist'
                ? item.detail || item.genres?.[0] || item.type || 'Artist'
                : [item.artist, item.year].filter(Boolean).join(' · ')}
            </small>
          </button>
        ))}
      </div>
    </div>
  );
}

function Album({
  item,
  close,
  artist,
  source,
}: {
  item: Music;
  close: () => void;
  artist: (m: Music) => void;
  source: Source;
}) {
  const popup = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = popup.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      ref={popup}
      aria-labelledby="album-title"
      onClose={close}
      onClick={(e) => {
        if (e.target === popup.current) popup.current.close();
      }}
    >
      <div className="album-info">
        <Button
          className="dismiss"
          aria-label="Close album"
          onClick={() => popup.current?.close()}
        >
          <XMarkIcon />
        </Button>
        <Cover item={item} />
        <div>
          <p>{[item.type || 'Album', item.year].filter(Boolean).join(' · ')}</p>
          <h2 id="album-title">{item.title}</h2>
          <p>{item.artist}</p>
          <p>{item.detail}</p>
          <p>{item.genres?.join(' · ')}</p>
          <p className="source-note">
            {source === 'Lidarr'
              ? 'Listed in Lidarr. Import status unverified.'
              : 'Listed in ' + source}
          </p>
          {item.artistId && item.artist && (
            <Button
              className="primary"
              onClick={() =>
                artist({
                  kind: 'artist',
                  id: item.artistId!,
                  title: item.artist!,
                })
              }
            >
              View artist
              <ChevronRightIcon />
            </Button>
          )}
        </div>
      </div>
    </dialog>
  );
}

export function Discover({
  session,
  source,
  select,
  term,
  clear,
}: {
  session: Session;
  source?: Source;
  select: (name: Source) => void;
  term: string;
  clear: () => void;
}) {
  const [sources, setSources] = useState<Source[]>([]);

  const [data, set] = useState<Discovery>();
  const [error, fail] = useState(false);
  const [retry, reload] = useState(0);
  const [artist, open] = useState<Music>();
  const [album, details] = useState<Music>();
  const [previous, save] = useState<Discovery>();
  const restore = useRef(false);
  const [position, remember] = useState(0);
  useEffect(() => {
    if (restore.current) {
      restore.current = false;
      fail(false);
      return;
    }
    let current = true;
    fail(false);
    set(undefined);
    async function load() {
      const list = await request<Source[]>('libraries', session);
      if (!current) return;
      setSources(list);
      const feed = await request<Discovery>('discover', session, {
        source: source ?? list[0] ?? '',
        query: artist ? '' : term,
        artist: artist?.id ?? '',
      });
      if (current) set(feed);
    }
    void load().catch(() => {
      if (current) fail(true);
    });
    return () => {
      current = false;
    };
  }, [artist, retry, session, source, term]);
  function pick(m: Music) {
    if (m.kind === 'album') {
      details(m);
      return;
    }
    if (!artist) {
      save(data);
      remember(window.scrollY);
    }
    details(undefined);
    open(m);
    window.scrollTo(0, 0);
  }
  function back() {
    if (artist) {
      restore.current = true;
      open(undefined);
      set(previous);
      requestAnimationFrame(() => window.scrollTo(0, position));
    } else clear();
  }
  return (
    <div className="discovery">
      <div className="discover-top">
        {(artist || term) && (
          <Button aria-label="Back" onClick={back}>
            <ArrowLeftIcon />
          </Button>
        )}
        <h1>
          {artist?.title || (term ? 'Results for “' + term + '”' : 'Discover')}
        </h1>
        {sources.length > 0 && (
          <label className="source">
            <ServerStackIcon />
            {sources.length === 1 ? (
              sources[0]
            ) : (
              <select
                aria-label="Music library"
                value={source || sources[0]}
                onChange={(e) => {
                  open(undefined);
                  select(e.target.value as Source);
                }}
              >
                {sources.map((name) => (
                  <option key={name}>{name}</option>
                ))}
              </select>
            )}
          </label>
        )}
      </div>
      {artist && (
        <div className="artist-meta">
          {artist.art && <Cover item={artist} />}
          <p>
            {[artist.type, artist.detail, artist.genres?.join(' · ')]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
      )}
      {data?.limited && (
        <p>
          Lidarr searches artists and their latest and upcoming releases. Open
          an artist for older albums.
        </p>
      )}
      {error ? (
        <Alert>
          Couldn’t load this library.{' '}
          <Button onClick={() => reload(retry + 1)}>Try again</Button>
        </Alert>
      ) : !data ? (
        <div className="loader">
          <LoadingSpinner label="Loading music…" />
        </div>
      ) : !data.sources.length ? (
        <article className="empty">
          <MusicalNoteIcon />
          <h2>No library connected</h2>
          <p>
            {session.user.role === 'admin'
              ? 'Configure Lidarr, Plex, Jellyfin or Navidrome on the server.'
              : 'Ask your administrator to connect a music library.'}
          </p>
        </article>
      ) : !data.shelves.length ? (
        <article className="empty">
          <h2>{term && !artist ? 'No matches' : 'No music found'}</h2>
          <p>
            {term && !artist
              ? 'Try an artist name or a different title.'
              : 'No entries were returned for this selection.'}
          </p>
        </article>
      ) : (
        data.shelves.map((row) => (
          <Rail key={row.title} data={row} pick={pick} />
        ))
      )}
      {album && data?.source && (
        <Album
          item={album}
          source={data.source}
          close={() => details(undefined)}
          artist={pick}
        />
      )}
    </div>
  );
}

export function Libraries({ session }: { session: Session }) {
  const [list, show] = useState<Source[]>([]);
  const [busy, test] = useState<Source>();
  const [message, note] = useState('');
  useEffect(() => {
    void request<Source[]>('libraries', session)
      .then(show)
      .catch(() => note('Library settings unavailable.'));
  }, [session]);
  async function check(source: Source) {
    test(source);
    note('');
    try {
      const result = await request<{ hasMusic: boolean }>(
        'libraries/test',
        session,
        { source },
      );
      note(
        source +
          (result.hasMusic
            ? ' connected. Music found.'
            : ' connected. No music returned.'),
      );
    } catch {
      note(
        'Could not read ' +
          source +
          '. Check the server configuration and library permissions.',
      );
    } finally {
      test(undefined);
    }
  }
  return (
    <article>
      <h2>Media libraries</h2>
      <p>
        Discover shares music from these connections with all signed-in users.
        Configure the server URL and key file outside the browser.
      </p>
      {(['Plex', 'Jellyfin', 'Navidrome'] as const).map((name) => (
        <div className="event" key={name}>
          <b>{name}</b>
          {list.includes(name) ? (
            <Button
              busy={busy === name}
              disabled={!!busy}
              onClick={() => void check(name)}
            >
              Test {name}
            </Button>
          ) : (
            <p>Not configured</p>
          )}
        </div>
      ))}
      <p role="status">{message}</p>
    </article>
  );
}
