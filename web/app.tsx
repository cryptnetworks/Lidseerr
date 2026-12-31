import { Recovery, MailAccount } from './MemberMail.tsx';
import { ProfileSettings } from './Profiles.tsx';
import { FormatDate, Translate } from './components/Controls.tsx';
import { translate as t, setLocale, dateText } from './locale.mts';
import { Lists } from './Lists.tsx';
import { can } from '../shared/access.mts';
import type { RequestView } from '../shared/request-parity.mts';
import { usePanel } from './Panel.tsx';
import {
  BookmarkIcon,
  SparklesIcon,
  MicrophoneIcon,
  CircleStackIcon,
  ExclamationTriangleIcon,
  XCircleIcon,
  XMarkIcon,
  UserIcon,
  WrenchScrewdriverIcon,
} from '@heroicons/react/24/outline';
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
  useRef,
  useEffect,
  useState,
  type FormEvent,
} from 'react';
import {
  MusicalNoteIcon,
  BellIcon,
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
import type { Session, Source, Quota } from '../shared/contracts.mts';
import './style.css';
import './parity.css';
import './seerr.css';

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
  const navigation = usePanel<{
    pending?: number;
    issues?: number;
    quota?: Quota;
  }>(session, 'navigation', { poll: true });
  const badges = navigation.data;
  const quota = badges?.quota;
  const display = session.profile?.display || session.user.username;
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [external, selectCatalog] = useState(false);
  const [term, setTerm] = useState('');

  const [visit, bump] = useState(0);
  const [setupSource, configure] = useState<Source>();

  const inbox = useInbox(session);
  const unread = inbox.data?.unread ?? 0;
  // Adapted from Seerr Layout/Sidebar and MobileMenu. The order of the first
  // four entries also defines the primary destinations on compact screens.
  const pages = [
    { name: 'Discover', icon: SparklesIcon, view: Discover },
    { name: 'Albums', icon: CircleStackIcon, view: Discover },
    { name: 'Artists', icon: MicrophoneIcon, view: Discover },
    { name: 'Requests', icon: ClockIcon, view: Requests },
    ...(can(session.user, 'blocklist')
      ? [{ name: 'Blocklist', icon: EyeSlashIcon, view: Lists }]
      : []),
    ...(can(session.user, 'issues') || can(session.user, 'manageIssues')
      ? [{ name: 'Issues', icon: ExclamationTriangleIcon, view: Lists }]
      : []),
    ...(admin ? [{ name: 'Users', icon: UsersIcon, view: Members }] : []),
    ...(admin
      ? [{ name: 'Settings', icon: Cog6ToothIcon, view: Settings }]
      : []),
    ...(staff
      ? [{ name: 'Import Assistance', icon: QueueListIcon, view: Imports }]
      : []),
    ...(can(session.user, 'lists')
      ? [{ name: 'Watchlist', icon: BookmarkIcon, view: Lists }]
      : []),
    { name: 'Notifications', icon: BellIcon, view: Notifications },
    ...(staff
      ? [{ name: 'Service health', icon: ServerStackIcon, view: Health }]
      : []),
    ...(admin
      ? [
          { name: 'Setup', icon: SignalIcon, view: Setup },
          { name: 'Activity', icon: WrenchScrewdriverIcon, view: Activity },
        ]
      : []),
    { name: 'My account', icon: UserCircleIcon, view: Account },
  ];
  const slug = (n: number) =>
    pages[n].view === Imports
      ? 'imports'
      : pages[n].name.toLowerCase().replace(/[^a-z]+/g, '-');
  const indexOf = (name: string) => pages.findIndex((p) => p.name === name);
  const menuEnd = pages.findIndex(
    (p) => p.name === 'Watchlist' || p.name === 'Notifications',
  );
  function route() {
    const [key, part, value] = location.hash.slice(1).split('/');
    const n =
      key === 'people'
        ? indexOf('Users')
        : key === 'lists-issues'
          ? pages.findIndex((p) => p.view === Lists)
          : pages.findIndex((_, i) => slug(i) === key);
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
      if (target.page === page && pages[page].view === Settings) return;
      if (
        pages[page].view === Discover &&
        (location.hash.startsWith('#discover/') ||
          (target.page === page && !location.hash.includes('/')))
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
  const [mbEnabled, enableMB] = useState(false);
  useEffect(() => {
    let active = true;
    if (results && query.trim())
      void request<{ enabled: boolean }>('metadata/search', session)
        .then((r) => {
          if (active) enableMB(r.enabled);
        })
        .catch(() => {
          if (active) enableMB(false);
        });
    return () => {
      active = false;
    };
  }, [results, !!query.trim(), session]);
  useEffect(() => {
    const reload = () => navigation.reload();
    window.addEventListener('lidseerr:requests-changed', reload);
    return () =>
      window.removeEventListener('lidseerr:requests-changed', reload);
  }, [navigation.reload]);
  function focusSearch() {
    if (page !== 0 || term) navigate(0);
    requestAnimationFrame(() => input.current?.focus());
  }
  function findMusic(value: string, mb = false) {
    const music = value.trim();
    if (!music) return focusSearch();
    navigate(0, music, undefined, 'mine', false, mb);
    input.current?.blur();
  }

  function navigate(
    n: number,
    music = '',
    requestId?: number,
    view: RequestView = 'mine',
    restoring = false,
    providerSearch = false,
  ) {
    const next =
      '#' +
      slug(n) +
      (pages[n].view === Requests ? '/' + view : '') +
      (requestId ? '/' + requestId : '');
    if (!restoring && next !== location.hash) history.pushState(null, '', next);
    setTab(view);
    if (pages[n].view === Notifications) inbox.reload();
    if (
      n !== page &&
      (pages[page].view === Lists || pages[page].view === Requests)
    )
      navigation.reload();
    configure(undefined);
    link(requestId);
    selectCatalog(providerSearch);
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
      if (
        event.key === '/' &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !(event.target as Element)?.closest(
          'input,textarea,select,[contenteditable],dialog',
        ) &&
        !document.querySelector('dialog[open]')
      ) {
        event.preventDefault();
        input.current?.focus();
        return;
      }
      if (event.key === 'Escape') {
        if (menu) trigger.current?.focus();
        if (drawer)
          document
            .querySelector<HTMLButtonElement>(
              window.innerWidth < 640 ? 'nav.mobile button.more' : '.hamburger',
            )
            ?.focus();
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
  const linkTo = (n: number, compact = false) => {
    const { name, icon: Icon } = pages[n];
    const badge =
      name === 'Requests'
        ? badges?.pending
        : name === 'Issues'
          ? badges?.issues
          : 0;
    const dest =
      name === 'Requests' && can(session.user, 'history') ? 'history' : 'mine';
    return (
      <a
        key={name}
        href={'#' + slug(n) + (name === 'Requests' ? '/' + dest : '')}
        aria-current={page === n ? 'page' : undefined}
        onClick={(e) => {
          if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
            e.preventDefault();
            navigate(n, '', undefined, dest);
          }
        }}
      >
        <Icon aria-hidden="true" />
        <span className={compact ? 'visually-hidden' : ''}>{t(name)}</span>
        {!!badge && (
          <span aria-hidden="true" className="nav-count">
            {badge > 99 ? '99+' : badge}
          </span>
        )}
      </a>
    );
  };
  const avatar = (
    <span className={'avatar ' + (session.profile?.avatar ?? 'violet')}>
      {display.slice(0, 1).toUpperCase()}
    </span>
  );
  const secondary = pages.slice(4, menuEnd);
  return (
    <div className="shell">
      {drawer && (
        <button
          className="shade"
          aria-label="Close navigation"
          onClick={() => open(false)}
        />
      )}
      <aside className={drawer ? 'expanded' : ''} aria-label="Sidebar">
        <a
          className="wordmark"
          href="#discover"
          onClick={(e) => {
            e.preventDefault();
            navigate(0);
          }}
        >
          <Brand />
        </a>
        <nav aria-label="Main navigation">
          {pages.slice(0, menuEnd).map((_, n) => linkTo(n))}
        </nav>
        <div className="sidebar-foot">
          {staff && (
            <button onClick={() => navigate(indexOf('Service health'))}>
              <ServerStackIcon />
              {t('Service health')}
            </button>
          )}
        </div>
      </aside>
      <header className={scrolled ? 'searchbar scrolled' : 'searchbar'}>
        <button
          className="hamburger"
          aria-label="Navigation"
          aria-expanded={drawer}
          onClick={() => open(!drawer)}
        >
          <Bars3BottomLeftIcon />
        </button>
        <div className="quick" role="search">
          <MagnifyingGlassIcon />
          <input
            type="search"
            ref={input}
            aria-label={t('Search music')}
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
                findMusic(query);
            }}
          />
          {query && (
            <button
              className="clear-music"
              aria-label="Clear search"
              onClick={() => {
                search('');
                if (term) navigate(0);
                input.current?.focus();
              }}
            >
              <XCircleIcon />
            </button>
          )}
          {results && query.trim() && (
            <div className="popup">
              <button onClick={() => findMusic(query)}>
                <MagnifyingGlassIcon />
                Search for “{query.trim()}”
              </button>
              {mbEnabled && (
                <button onClick={() => findMusic(query, true)}>
                  <MusicalNoteIcon />
                  {t('Search MusicBrainz')}
                </button>
              )}
              <p id="search-sharing">
                Lidarr may share searches with its metadata provider.
              </p>
            </div>
          )}
        </div>
        <button
          className="inbox-bell"
          aria-label={
            unread ? 'Notifications, ' + unread + ' unread' : 'Notifications'
          }
          onClick={() => navigate(indexOf('Notifications'))}
        >
          <BellIcon />
          {unread > 0 && (
            <span aria-hidden="true">{unread > 99 ? '99+' : unread}</span>
          )}
        </button>
        <div className="profile">
          <button
            ref={trigger}
            className="account-trigger"
            aria-label="Account menu"
            aria-expanded={menu}
            onClick={() => expand(!menu)}
          >
            {avatar}
          </button>
          {menu && (
            <div className="popup profile-menu">
              <div className="identity">
                {avatar}
                <span>
                  <strong>{display}</strong>
                  <small>
                    {session.user.username} · {session.user.role}
                  </small>
                </span>
              </div>
              {quota && (
                <div className="mini-quota">
                  {quota.remaining === null
                    ? 'Unlimited album requests'
                    : quota.remaining +
                      ' of ' +
                      quota.limit +
                      ' requests remaining'}
                  {quota.limit !== null && quota.remaining !== null && (
                    <progress value={quota.remaining} max={quota.limit || 1} />
                  )}
                </div>
              )}
              <button onClick={() => navigate(indexOf('My account'))}>
                <UserIcon />
                {t('My profile')}
              </button>
              <button onClick={() => navigate(indexOf('Requests'))}>
                <ClockIcon />
                {t('My Requests')}
              </button>
              {can(session.user, 'lists') && (
                <button onClick={() => navigate(indexOf('Watchlist'))}>
                  <BookmarkIcon />
                  {t('Watchlist')}
                </button>
              )}
              <button onClick={() => navigate(indexOf('Notifications'))}>
                <BellIcon />
                {t('Notifications')}
              </button>
              {admin && (
                <button onClick={() => navigate(indexOf('Settings'))}>
                  <Cog6ToothIcon />
                  {t('Settings')}
                </button>
              )}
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
              {message && <p role="alert">{message}</p>}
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
          section={pages[page].name}
          externalSearch={external}
          focusSearch={focusSearch}
          term={term}
          requestMusic={focusSearch}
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
          searchMusic={findMusic}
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
            navigate(invite ? pages.findIndex((p) => p.view === Members) : 0);
          }}
        />
      </main>
      <nav className="mobile" aria-label="Mobile navigation">
        {drawer && (
          <div className="mobile-more">
            {secondary.map((_, n) => linkTo(n + 4))}
            {can(session.user, 'lists') && linkTo(indexOf('Watchlist'))}
            {linkTo(indexOf('Notifications'))}
            {staff && linkTo(indexOf('Service health'))}
          </div>
        )}
        {pages.slice(0, 4).map((_, n) => linkTo(n, true))}
        <button
          className="more"
          aria-label={t('More')}
          aria-expanded={drawer}
          onClick={() => open(!drawer)}
        >
          {drawer ? <XMarkIcon /> : <EllipsisHorizontalIcon />}
        </button>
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
