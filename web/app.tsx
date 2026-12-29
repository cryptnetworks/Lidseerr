import { Discover, Libraries } from './Discover.tsx';
import { createRoot } from 'react-dom/client';
import { useEffect, useState, type FormEvent } from 'react';
import {
  MusicalNoteIcon,
  HomeIcon,
  EyeIcon,
  EyeSlashIcon,
  ArrowRightEndOnRectangleIcon,
  MagnifyingGlassIcon,
  EllipsisHorizontalIcon,
  Bars3BottomLeftIcon,
  ArrowPathIcon,
  ArrowTopRightOnSquareIcon,
  UsersIcon,
  UserCircleIcon,
  QueueListIcon,
  ArrowRightStartOnRectangleIcon,
  ClockIcon,
  SignalIcon,
  CheckCircleIcon,
} from '@heroicons/react/24/outline';
import { request } from './api.mts';
import type { Session, User, Holds, Source } from '../shared/contracts.mts';
import './style.css';

function Brand() {
  return (
    <div className="brand">
      <i aria-hidden="true">
        <MusicalNoteIcon />
      </i>
      <strong>lidseerr</strong>
    </div>
  );
}

// Adapted from Seerr's ImageFader. Never request third-party images from the browser.
function Backdrops() {
  const [images, setImages] = useState<string[]>([]);
  const [active, select] = useState(0);
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        if (document.hidden) {
          timer = setTimeout(refresh, 6000);
          return;
        }
        const result = await request<
          string[] | { images: string[]; automatic: true }
        >('backdrops');
        const urls = Array.isArray(result) ? result : result.images;
        if (stopped) return;
        setImages(urls);
        select(0);
        if (
          Array.isArray(result) ||
          (urls.length > 0 &&
            matchMedia('(prefers-reduced-motion: reduce)').matches)
        )
          return;
      } catch {
        // Keep any current artwork during temporary network failures.
      }
      if (!stopped) timer = setTimeout(refresh, 48000);
    }
    void refresh();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, []);
  useEffect(() => {
    if (
      images.length < 2 ||
      matchMedia('(prefers-reduced-motion: reduce)').matches
    )
      return;
    const timer = setInterval(
      () => select((i) => (i + 1) % images.length),
      6000,
    );
    return () => clearInterval(timer);
  }, [images]);
  return (
    <div className="backdrops" aria-hidden="true">
      {images.map((src, i) => (
        <img
          key={src}
          src={src}
          alt=""
          className={i === active ? 'shown' : ''}
          onError={(e) => (e.currentTarget.hidden = true)}
        />
      ))}
    </div>
  );
}
function Secret({
  label,
  name,
  joining,
}: {
  label: string;
  name: string;
  joining: boolean;
}) {
  const [visible, toggle] = useState(false);
  return (
    <div className="secret">
      <input
        type={visible ? 'text' : 'password'}
        aria-label={label}
        name={name}
        placeholder={label}
        required
        autoComplete={
          name === 'code'
            ? 'off'
            : joining
              ? 'new-password'
              : 'current-password'
        }
        minLength={name === 'password' && joining ? 15 : 1}
        maxLength={256}
      />
      <button
        type="button"
        aria-label={(visible ? 'Hide ' : 'Show ') + label.toLowerCase()}
        onClick={() => toggle(!visible)}
      >
        {visible ? <EyeIcon /> : <EyeSlashIcon />}
      </button>
    </div>
  );
}
function submit(e: FormEvent<HTMLFormElement>) {
  e.preventDefault();
  return Object.fromEntries(new FormData(e.currentTarget)) as Record<
    string,
    string
  >;
}
function reloadAccounts() {
  const channel = new BroadcastChannel('lidseerr-session');
  channel.postMessage('changed');
  channel.close();
  location.reload();
}
function useAction() {
  const [busy, setBusy] = useState(false),
    [message, note] = useState('');
  async function run(task: () => Promise<void>) {
    setBusy(true);
    note('');
    try {
      await task();
    } catch (err) {
      note(err instanceof Error ? err.message : 'Please try again.');
    } finally {
      setBusy(false);
    }
  }
  return { busy, message, note, run };
}
function Login({ setup }: { setup: boolean }) {
  const [joining, join] = useState(setup);
  const { run, message, busy, note } = useAction();
  return (
    <main className="login">
      <Backdrops />
      <Brand />
      <form
        key={String(joining)}
        onSubmit={(e) => {
          const data = submit(e);
          void run(async () => {
            await request(joining ? 'signup' : 'login', undefined, data);
            reloadAccounts();
          });
        }}
      >
        <h1>
          {setup
            ? 'Create administrator'
            : joining
              ? 'Join Lidseerr'
              : 'Login with Lidseerr'}
        </h1>
        {joining && (
          <Secret
            name="code"
            label={setup ? 'Setup code' : 'Invitation code'}
            joining={joining}
          />
        )}
        <input
          aria-label="Username"
          placeholder="Username"
          name="username"
          autoComplete="username"
          required
          maxLength={40}
        />
        <Secret name="password" label="Password" joining={joining} />
        {joining && (
          <p className="hint">
            {setup && (
              <>
                Paste the contents of the <b>setup-code</b> file.{' '}
              </>
            )}
            Use at least 15 characters for your password.
          </p>
        )}
        <button className="primary" disabled={busy}>
          <ArrowRightEndOnRectangleIcon />
          {joining ? 'Create account' : 'Sign In'}
        </button>
        <p role="alert">{message}</p>
        {!setup && (
          <>
            <div className="divider">
              {joining ? 'Already a member?' : 'New to Lidseerr?'}
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                note('');
                join(!joining);
              }}
            >
              {joining ? 'Back to sign in' : 'Use an invitation'}
            </button>
          </>
        )}
      </form>
    </main>
  );
}
const reasons: Record<string, string> = {
  missing: 'Missing tracks',
  unmatched: 'Unmatched tracks',
  similarity: 'Low match confidence',
  path: 'File access',
  multiple: 'Multiple versions',
  metadata: 'Metadata',
  unknown: 'Needs investigation',
  review: 'Ready for review',
  imported: 'Verified import',
};
function Imports({ session }: { session: Session }) {
  const [data, set] = useState<Holds>(),
    [verified, toggle] = useState(false);
  const { busy, run, message, note } = useAction();
  const admin = session.user.role === 'admin';
  function load(action?: string) {
    return run(async () => {
      const result = await request<Holds>(
        'holds' + (action ? '/' + action : ''),
        session,
        action ? {} : undefined,
      );
      set(result);
      if (action === 'scan') {
        toggle(false);
        note(
          result.errors
            ? 'Some entries were unavailable. Scan again.'
            : 'Scan complete. Recheck existing holds individually.',
        );
      } else if (action)
        note(
          result.cards.find((c) => c.key === action)?.finding === 'imported'
            ? 'Import confirmed. See Verified.'
            : 'Still on hold. Review the latest guidance.',
        );
    });
  }
  useEffect(() => {
    void load();
  }, []);
  const open = data?.cards.filter((c) => c.finding !== 'imported') ?? [],
    done = data?.cards.filter((c) => c.finding === 'imported') ?? [];
  const cards = verified ? done : open;
  return (
    <>
      <section>
        <div>
          <h1>Import Assistance</h1>
          <p>
            {admin
              ? 'Review stalled albums and confirm imports after corrections in Lidarr.'
              : 'Review matching issues. An administrator can verify corrections.'}
          </p>
        </div>
        {admin && data?.configured && (
          <button
            className="primary"
            disabled={busy}
            onClick={() => load('scan')}
          >
            <ArrowPathIcon />
            Scan queue
          </button>
        )}
      </section>
      <p role="status">{busy ? 'Checking…' : message}</p>
      {data &&
        (!data.configured ? (
          <article className="empty">
            <SignalIcon />
            <h2>Lidarr is not connected</h2>
            <p>
              {admin
                ? 'Open Connection for setup instructions.'
                : 'Ask your administrator to connect a library.'}
            </p>
          </article>
        ) : (
          <>
            <div className="tabs">
              <button aria-pressed={!verified} onClick={() => toggle(false)}>
                On hold · {open.length}
              </button>
              <button aria-pressed={verified} onClick={() => toggle(true)}>
                Verified · {done.length}
              </button>
            </div>
            {!cards.length && (
              <article className="empty">
                <CheckCircleIcon />
                <h2>
                  {verified ? 'No verified imports yet' : 'No saved holds'}
                </h2>
                {admin && !verified && (
                  <p>
                    Scan the queue for completed downloads that need attention.
                  </p>
                )}
              </article>
            )}
            {cards.map((c) => (
              <article key={c.key}>
                <small>{reasons[c.finding]}</small>
                <h2>{c.title}</h2>
                <p>{c.artist}</p>
                <dl>
                  {[
                    ['Monitored', c.monitored],
                    ['Detected', c.edition],
                    [
                      'Mapped',
                      c.mapped != null ? c.mapped + ' / ' + c.expected : null,
                    ],
                    [
                      'Imported',
                      c.covered != null ? c.covered + ' / ' + c.expected : null,
                    ],
                  ].map(([k, v]) =>
                    v ? (
                      <div key={k}>
                        <dt>{k}</dt>
                        <dd>{v}</dd>
                      </div>
                    ) : null,
                  )}
                </dl>
                <p>{c.guidance}</p>
                <footer>
                  <time>Checked {new Date(c.checked).toLocaleString()}</time>
                  {admin && !verified && (
                    <>
                      <a target="_blank" rel="noreferrer" href={data.lidarr}>
                        Open Lidarr <ArrowTopRightOnSquareIcon />
                      </a>
                      <button disabled={busy} onClick={() => load(c.key)}>
                        Recheck import
                      </button>
                    </>
                  )}
                </footer>
              </article>
            ))}
          </>
        ))}
    </>
  );
}

type Access = {
  members: (User & { enabled: number })[];
  invites: { id: number; expires: number }[];
};
function Members({ session }: { session: Session }) {
  const [data, set] = useState<Access>(),
    [code, reveal] = useState('');
  const { busy, message, run } = useAction();
  function update(action?: string, values?: Record<string, string>) {
    return run(async () => {
      if (action) {
        const result = await request<{ code?: string }>(
          action,
          session,
          values,
        );
        reveal(result.code ?? '');
      }
      set(await request<Access>('access', session));
    });
  }
  useEffect(() => {
    void update();
  }, []);
  return (
    <>
      <section>
        <div>
          <h1>People</h1>
          <p>New members join as listeners. Changing access signs them out.</p>
        </div>
        <button
          className="primary"
          disabled={busy}
          onClick={() => update('invite', {})}
        >
          Create invitation
        </button>
      </section>
      <p role="alert">{message}</p>
      {code && (
        <article>
          Share this code privately. It expires in 24 hours and is shown only
          once.<code>{code}</code>
          <button onClick={() => reveal('')}>Hide code</button>
        </article>
      )}
      {data?.invites.map((i) => (
        <article className="row" key={i.id}>
          <p>
            Invitation #{i.id} · expires {new Date(i.expires).toLocaleString()}
          </p>
          <button
            disabled={busy}
            onClick={() => update('revoke', { id: String(i.id) })}
          >
            Revoke
          </button>
        </article>
      ))}
      {data?.members.map((m) => (
        <article key={m.id}>
          <h2>{m.username}</h2>
          {m.id === session.user.id ? (
            <p>Administrator · You</p>
          ) : (
            <form
              className="row"
              onSubmit={(e) => {
                const fields = submit(e);
                if (
                  confirm(
                    'Apply these permissions and revoke active sessions for ' +
                      m.username +
                      '?',
                  )
                )
                  void update('member', { ...fields, id: String(m.id) });
              }}
            >
              <label>
                Role
                <select name="role" defaultValue={m.role}>
                  <option value="listener">Listener</option>
                  <option value="moderator">Moderator</option>
                  <option value="admin">Administrator</option>
                </select>
              </label>
              <label>
                Access
                <select name="enabled" defaultValue={m.enabled}>
                  <option value="1">Enabled</option>
                  <option value="0">Disabled</option>
                </select>
              </label>
              <button disabled={busy}>Save access</button>
            </form>
          )}
        </article>
      ))}
    </>
  );
}
function Account({ session }: { session: Session }) {
  const { busy, message, run } = useAction();
  return (
    <>
      <h1>{session.user.username}</h1>
      <p>
        {session.user.role === 'listener'
          ? 'Listener access. Album requests are planned for a later milestone.'
          : session.user.role === 'admin'
            ? 'Administrator access. Manage people and verify imports.'
            : 'Moderator access. View import diagnostics.'}
      </p>
      <article>
        <h2>Change password</h2>
        <form
          onSubmit={(e) => {
            const values = submit(e);
            void run(async () => {
              await request('password', session, values);
              reloadAccounts();
            });
          }}
        >
          <label>
            Current password
            <input
              type="password"
              name="current"
              autoComplete="current-password"
              required
            />
          </label>
          <label>
            New password (15 characters minimum)
            <input
              type="password"
              name="password"
              autoComplete="new-password"
              minLength={15}
              maxLength={256}
              required
            />
          </label>
          <button disabled={busy}>Change password</button>
          <p role="alert">{message}</p>
        </form>
      </article>
    </>
  );
}
function Connection({ session }: { session: Session }) {
  const { busy, message, run, note } = useAction();
  return (
    <>
      <h1>Connection</h1>
      <article>
        <h2>Lidarr</h2>
        <p>
          Set LIDARR_URL and LIDARR_KEY_FILE on the server and restart Lidseerr.
          Test the connection to check the version, folders and profiles.
        </p>
        <button
          disabled={busy}
          onClick={() =>
            run(async () => {
              const r = await request<{
                version: string;
                folders: number;
                quality: number;
                metadata: number;
              }>('connection', session, {});
              note(
                'Lidarr ' +
                  r.version +
                  ' · ' +
                  r.folders +
                  ' root folders · ' +
                  r.quality +
                  ' quality profiles · ' +
                  r.metadata +
                  ' metadata profiles',
              );
            })
          }
        >
          Test connection
        </button>
        <p role="status">{message}</p>
      </article>
      <Libraries session={session} />
    </>
  );
}
function Activity({ session }: { session: Session }) {
  const [rows, set] = useState<
    { actor: string; action: string; outcome: string; time: number }[]
  >([]);
  const { message, run } = useAction();
  useEffect(() => {
    void run(async () => set(await request('events', session)));
  }, []);
  return (
    <>
      <h1>Activity</h1>
      <p role="status">
        {message || 'Most recent 50 access and import events'}
      </p>
      <article>
        {rows.map((r, i) => (
          <div className="event" key={i}>
            <b>{r.actor}</b>
            <span>
              {r.action} · {r.outcome}
            </span>
            <time>{new Date(r.time).toLocaleString()}</time>
          </div>
        ))}
      </article>
    </>
  );
}
function Shell({ session }: { session: Session }) {
  const admin = session.user.role === 'admin',
    staff = session.user.role !== 'listener';
  const [source, select] = useState<Source>();
  const [term, setTerm] = useState('');
  const [visit, bump] = useState(0);
  const pages = [
    { name: 'Discover', icon: HomeIcon, view: Discover },
    ...(staff
      ? [{ name: 'Import Assistance', icon: QueueListIcon, view: Imports }]
      : []),
    ...(admin
      ? [
          { name: 'People', icon: UsersIcon, view: Members },
          { name: 'Connection', icon: SignalIcon, view: Connection },
          { name: 'Activity', icon: ClockIcon, view: Activity },
        ]
      : []),
    { name: 'My account', icon: UserCircleIcon, view: Account },
  ];
  const [page, choose] = useState(0);
  const View = pages[page].view;
  const { run, message } = useAction();
  useEffect(() => {
    const check = async () => {
      try {
        const latest = await request<Partial<Session>>('session');
        if (latest.csrf !== session.csrf) location.reload();
      } catch {
        location.reload();
      }
    };
    const timer = setInterval(check, 60000);
    window.addEventListener('focus', check);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', check);
    };
  }, []);
  const [query, search] = useState('');
  const [menu, expand] = useState(false);
  const [results, show] = useState(false);
  const [drawer, open] = useState(false);
  const [scrolled, shade] = useState(false);
  const filtered = pages.filter((p) =>
    p.name.toLowerCase().includes(query.trim().toLowerCase()),
  );
  function navigate(n: number, music = '') {
    setTerm(music);
    bump((value) => value + 1);
    choose(n);
    expand(false);
    open(false);
    show(false);
    search(music);
    window.scrollTo(0, 0);
  }
  useEffect(() => {
    const scroll = () => shade(window.scrollY > 8);
    const dismiss = (event: Event) => {
      const element = event.target as Element;
      if (!element.closest('.profile')) expand(false);
      if (!element.closest('.quick')) show(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        open(false);
        expand(false);
        show(false);
      }
    };
    window.addEventListener('scroll', scroll);
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    document.addEventListener('keydown', escape);
    return () => {
      window.removeEventListener('scroll', scroll);
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
      document.removeEventListener('keydown', escape);
    };
  }, []);
  const links = pages.map(({ name, icon: Icon }, n) => (
    <button
      key={name}
      aria-current={page === n ? 'page' : undefined}
      onClick={() => navigate(n)}
    >
      <Icon />
      {name}
    </button>
  ));
  return (
    <div className="shell">
      {drawer && (
        <button
          className="shade"
          aria-label="Close navigation"
          onClick={() => open(false)}
        />
      )}
      <aside className={drawer ? 'expanded' : ''}>
        <Brand />
        <nav>{links}</nav>
      </aside>
      <header className={scrolled ? 'scrolled' : ''}>
        <button
          className="hamburger"
          aria-label="Navigation"
          aria-expanded={drawer}
          onClick={() => open(!drawer)}
        >
          <Bars3BottomLeftIcon />
        </button>
        <div className="quick">
          <MagnifyingGlassIcon />
          <input
            type="search"
            aria-label="Search artists, albums and pages"
            maxLength={100}
            placeholder="Search artists and albums"
            value={query}
            onChange={(e) => {
              search(e.target.value);
              show(true);
            }}
            onFocus={() => show(true)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing)
                navigate(0, query.trim());
            }}
          />
          {results && query.trim() && (
            <div className="popup">
              <button onClick={() => navigate(0, query.trim())}>
                <MagnifyingGlassIcon />
                Search music for “{query.trim()}”
              </button>
              {filtered.length
                ? filtered.map((p) => (
                    <button
                      key={p.name}
                      onClick={() => navigate(pages.indexOf(p))}
                    >
                      <p.icon />
                      {p.name}
                    </button>
                  ))
                : null}
            </div>
          )}
        </div>
        <div className="profile">
          <button
            className="avatar"
            aria-label="Account menu"
            aria-expanded={menu}
            onClick={() => expand(!menu)}
          >
            {session.user.username.slice(0, 1).toUpperCase()}
          </button>
          {menu && (
            <div className="popup">
              <div>
                <b>{session.user.username}</b>
                <p>{session.user.role}</p>
              </div>
              <button onClick={() => navigate(pages.length - 1)}>
                <UserCircleIcon />
                My account
              </button>
              <button
                onClick={() =>
                  run(async () => {
                    await request('logout', session, {});
                    reloadAccounts();
                  })
                }
              >
                <ArrowRightStartOnRectangleIcon />
                Sign out
              </button>
              <p role="alert">{message}</p>
            </div>
          )}
        </div>
      </header>
      <main>
        <View
          session={session}
          key={visit}
          source={source}
          select={select}
          term={term}
          clear={() => navigate(0)}
        />
      </main>
      <nav className="mobile">
        {pages.slice(0, 3).map(({ name, icon: Icon }, n) => (
          <button
            key={name}
            aria-current={page === n ? 'page' : undefined}
            onClick={() => navigate(n)}
          >
            <Icon />
            {name === 'Import Assistance' ? 'Imports' : name}
          </button>
        ))}
        {pages.length > 3 && (
          <button aria-expanded={drawer} onClick={() => open(!drawer)}>
            <EllipsisHorizontalIcon />
            More
          </button>
        )}
      </nav>
    </div>
  );
}
function App() {
  const [state, set] = useState<Session | { setup: boolean }>();
  const { run, message } = useAction();
  useEffect(() => {
    const channel = new BroadcastChannel('lidseerr-session');
    channel.onmessage = () => location.reload();
    void run(async () => set(await request('session')));
    return () => channel.close();
  }, []);
  if (!state) return <main>{message || 'Loading Lidseerr…'}</main>;
  return 'user' in state ? (
    <Shell session={state} />
  ) : (
    <Login setup={state.setup} />
  );
}
createRoot(document.getElementById('root')!).render(<App />);
