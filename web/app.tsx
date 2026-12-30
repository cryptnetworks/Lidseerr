import { Recovery, MailAccount } from './MemberMail.tsx';
import { ProfileSettings } from './Profiles.tsx';
import { FormatDate, Translate } from './components/Controls.tsx';
import { translate as t, setLocale, dateText } from './locale.mts';
import { Lists } from './Lists.tsx';
import { can } from '../shared/access.mts';
import type { RequestView } from '../shared/request-parity.mts';
import { BookmarkIcon } from '@heroicons/react/24/outline';
import { Settings } from './Settings.tsx';
import { Members } from './Members.tsx';
import { Activity } from './Activity.tsx';
import { Health } from './Health.tsx';
import { Imports } from './Imports.tsx';
import { Notifications, useInbox } from './Notifications.tsx';
import { Setup } from './Setup.tsx';
import { Requests } from './Requests.tsx';
import { Discover } from './Discover.tsx';
import { createRoot } from 'react-dom/client';
import {
  createContext,
  useContext,
  useEffect,
  useState,
  type FormEvent,
} from 'react';
import {
  MusicalNoteIcon,
  HomeIcon,
  BellIcon,
  InboxIcon,
  EyeIcon,
  EyeSlashIcon,
  ArrowRightEndOnRectangleIcon,
  MagnifyingGlassIcon,
  EllipsisHorizontalIcon,
  Bars3BottomLeftIcon,
  UsersIcon,
  UserCircleIcon,
  QueueListIcon,
  ArrowRightStartOnRectangleIcon,
  ClockIcon,
  Cog6ToothIcon,
  SignalIcon,
  ServerStackIcon,
} from '@heroicons/react/24/outline';
import { request } from './api.mts';
import type { Session, Source } from '../shared/contracts.mts';
import './style.css';
import './parity.css';

const Title = createContext('Lidseerr');
function Brand() {
  const title = useContext(Title);
  return (
    <div className="brand">
      <i aria-hidden="true">
        <MusicalNoteIcon />
      </i>
      <strong title={title}>{title === 'Lidseerr' ? 'lidseerr' : title}</strong>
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
function reloadAccounts(preserve = false) {
  const channel = new BroadcastChannel('lidseerr-session');
  channel.postMessage('changed');
  channel.close();
  if (!preserve) history.replaceState(null, '', location.pathname);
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
            reloadAccounts(true);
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
        {joining && !setup && (
          <Secret name="code" label="Invitation code" joining={joining} />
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
          <p className="hint">Use at least 15 characters for your password.</p>
        )}
        <button className="primary" disabled={busy}>
          <ArrowRightEndOnRectangleIcon />
          {setup
            ? 'Create administrator'
            : joining
              ? 'Create account'
              : 'Sign In'}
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
            {!joining && <Recovery />}
          </>
        )}
      </form>
    </main>
  );
}
function Account({ session }: { session: Session }) {
  const { busy, message, run } = useAction();
  return (
    <>
      <h1>{session.profile?.display || session.user.username}</h1>
      <ProfileSettings session={session} />
      <MailAccount session={session} />
      <p>
        {session.user.role === 'listener'
          ? 'Listener access. Request albums and follow their progress.'
          : session.user.role === 'admin'
            ? 'Administrator access. Manage people and verify imports.'
            : 'Moderator access. Review requests and view import diagnostics.'}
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
function Shell({
  session,
  onTitle,
}: {
  session: Session;
  onTitle: (title: string) => void;
}) {
  const admin = session.user.role === 'admin',
    staff = session.user.role !== 'listener';
  const [online, connection] = useState(navigator.onLine);
  useEffect(() => {
    const update = () => connection(navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  const [source, select] = useState<Source>();
  const [term, setTerm] = useState('');
  const [requesting, setRequesting] = useState(false);
  const [visit, bump] = useState(0);
  const [setupSource, configure] = useState<Source>();

  const inbox = useInbox(session);
  const unread = inbox.data?.unread ?? 0;
  const pages = [
    { name: 'Discover', icon: HomeIcon, view: Discover },
    { name: 'My Requests', icon: InboxIcon, view: Requests },
    ...(staff
      ? [
          { name: 'Import Assistance', icon: QueueListIcon, view: Imports },
          { name: 'Service health', icon: ServerStackIcon, view: Health },
        ]
      : []),
    { name: 'Notifications', icon: BellIcon, view: Notifications },
    ...((['lists', 'issues', 'blocklist', 'manageIssues'] as const).some((p) =>
      can(session.user, p),
    )
      ? [{ name: 'Lists & Issues', icon: BookmarkIcon, view: Lists }]
      : []),
    ...(admin
      ? [
          { name: 'People', icon: UsersIcon, view: Members },
          { name: 'Settings', icon: Cog6ToothIcon, view: Settings },
          { name: 'Setup', icon: SignalIcon, view: Setup },
          { name: 'Activity', icon: ClockIcon, view: Activity },
        ]
      : []),
    { name: 'My account', icon: UserCircleIcon, view: Account },
  ];
  const slug = (n: number) =>
    pages[n].view === Requests
      ? 'requests'
      : pages[n].view === Imports
        ? 'imports'
        : pages[n].name.toLowerCase().replace(/[^a-z]+/g, '-');
  function route() {
    const [key, part, value] = location.hash.slice(1).split('/');
    const n = pages.findIndex((_, i) => slug(i) === key);
    const tab: RequestView =
      part === 'review' || part === 'delivery' || part === 'history'
        ? part
        : 'mine';
    const id = key === 'imports' ? part : key === 'requests' ? value : '';
    return {
      page:
        n < 0
          ? admin && session.setupPending
            ? pages.findIndex((p) => p.view === Setup)
            : 0
          : n,
      tab,
      id:
        /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id))
          ? Number(id)
          : undefined,
    };
  }
  const [page, choose] = useState(() => route().page);
  const [tab, setTab] = useState<RequestView>(() => route().tab);
  useEffect(() => {
    function restore() {
      const target = route();
      if (
        target.page === 0 &&
        page === 0 &&
        location.hash.startsWith('#discover')
      )
        return;
      navigate(target.page, '', target.id, target.tab, true);
    }
    window.addEventListener('hashchange', restore);
    return () => window.removeEventListener('hashchange', restore);
  });
  const [linkedRequest, link] = useState<number | undefined>(() => route().id);
  const View = pages[page].view;
  const { run, message } = useAction();
  useEffect(() => {
    const check = async () => {
      try {
        const latest = await request<Partial<Session>>(
          'session',
          undefined,
          undefined,
          { poll: true },
        );
        if (latest.csrf !== session.csrf) location.reload();
      } catch {
        if (navigator.onLine) location.reload();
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
  function navigate(
    n: number,
    music = '',
    requestId?: number,
    view: RequestView = 'mine',
    restoring = false,
  ) {
    const next =
      '#' +
      slug(n) +
      (pages[n].view === Requests ? '/' + view : '') +
      (requestId ? '/' + requestId : '');
    if (!restoring && next !== location.hash) history.pushState(null, '', next);
    setTab(view);
    if (pages[n].view === Notifications) inbox.reload();
    if (pages[n].view === Settings || pages[n].view === Setup)
      select(undefined);
    configure(undefined);
    link(requestId);
    setRequesting(false);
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
      {t(name)}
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
            aria-label={t('Search artists, albums and pages')}
            aria-describedby={
              results && query.trim() ? 'search-sharing' : undefined
            }
            maxLength={100}
            placeholder={t('Search music')}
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
              <p id="search-sharing">
                Lidarr searches may send your search text to its metadata
                provider.
              </p>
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
        <button
          className="inbox-bell"
          aria-label={
            unread ? 'Notifications, ' + unread + ' unread' : 'Notifications'
          }
          onClick={() =>
            navigate(pages.findIndex((p) => p.view === Notifications))
          }
        >
          <BellIcon />
          {unread > 0 && (
            <span aria-hidden="true">{unread > 99 ? '99+' : unread}</span>
          )}
        </button>
        <div className="profile">
          <button
            className={'avatar ' + (session.profile?.avatar ?? 'violet')}
            aria-label="Account menu"
            aria-expanded={menu}
            onClick={() => expand(!menu)}
          >
            {(session.profile?.display || session.user.username)
              .slice(0, 1)
              .toUpperCase()}
          </button>
          {menu && (
            <div className="popup">
              <div>
                <b>{session.user.username}</b>
                <p>{session.user.role}</p>
              </div>
              <button onClick={() => navigate(pages.length - 1)}>
                <UserCircleIcon />
                {t('My account')}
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
                {t('Sign out')}
              </button>
              <p role="alert">{message}</p>
            </div>
          )}
        </div>
      </header>
      <main>
        {!online && (
          <p className="notice" role="status">
            {t('Offline')} · Reconnect to refresh. No requests are queued on
            this device.
          </p>
        )}
        <View
          session={session}
          key={visit}
          source={source}
          select={select}
          term={term}
          requesting={requesting}
          requestMusic={() => {
            navigate(0);
            setRequesting(true);
          }}
          clear={() => navigate(0)}
          accountsChanged={reloadAccounts}
          inbox={inbox}
          linkedRequest={linkedRequest}
          initialView={tab}
          initialRequest={linkedRequest}
          openRequests={(view: RequestView, id?: number) =>
            navigate(
              pages.findIndex((p) => p.view === Requests),
              '',
              id,
              view,
            )
          }
          searchMusic={(value: string) => {
            navigate(0, value);
            setRequesting(true);
          }}
          initialSource={setupSource}
          onTitle={onTitle}
          openHealth={() => navigate(pages.findIndex((p) => p.view === Health))}
          openPeople={() =>
            navigate(pages.findIndex((p) => p.view === Members))
          }
          openSetup={() => navigate(pages.findIndex((p) => p.view === Setup))}
          configure={(service: Source) => {
            if (admin) {
              navigate(pages.findIndex((p) => p.view === Settings));
              configure(service);
            }
          }}
          openImports={(id?: number) => {
            if (staff)
              navigate(
                pages.findIndex((p) => p.view === Imports),
                '',
                id,
              );
          }}
          done={(invite: boolean) => {
            select(undefined);
            navigate(invite ? pages.findIndex((p) => p.view === Members) : 0);
          }}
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
            {t(name === 'Import Assistance' ? 'Imports' : name)}
          </button>
        ))}
        {pages.length > 3 && (
          <button aria-expanded={drawer} onClick={() => open(!drawer)}>
            <EllipsisHorizontalIcon />
            {t('More')}
          </button>
        )}
      </nav>
    </div>
  );
}
function App() {
  const [title, update] = useState('Lidseerr');
  useEffect(() => {
    document.title = title;
  }, [title]);
  return (
    <Title.Provider value={title}>
      <SessionView onTitle={update} />
    </Title.Provider>
  );
}
function SessionView({ onTitle }: { onTitle: (value: string) => void }) {
  const [state, set] = useState<
    Session | { setup: boolean; localSetupRequired?: boolean }
  >();
  const { run, message } = useAction();
  useEffect(() => {
    const channel = new BroadcastChannel('lidseerr-session');
    channel.onmessage = () => location.reload();
    void run(async () => {
      const next = await request<
        NonNullable<typeof state> & { title?: string }
      >('session');
      onTitle(next.title ?? 'Lidseerr');
      setLocale('user' in next ? next.profile : undefined);
      set(next);
    });
    return () => channel.close();
  }, []);
  if (!state) return <main>{message || 'Loading Lidseerr…'}</main>;
  if ('localSetupRequired' in state && state.localSetupRequired)
    return (
      <main className="login">
        <Backdrops />
        <Brand />
        <article>
          <h1>Local setup required</h1>
          <p>
            Ask the server owner to create the first administrator directly on
            the Lidseerr host. Refresh this page when setup is complete.
          </p>
        </article>
      </main>
    );
  return 'user' in state ? (
    <Translate.Provider value={t}>
      <FormatDate.Provider value={dateText}>
        <Shell key={state.user.id} session={state} onTitle={onTitle} />
      </FormatDate.Provider>
    </Translate.Provider>
  ) : (
    <Login setup={state.setup} />
  );
}
createRoot(document.getElementById('root')!).render(<App />);
