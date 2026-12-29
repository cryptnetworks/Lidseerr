import { createRoot } from 'react-dom/client';
import { useEffect, useState, type FormEvent } from 'react';
import {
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
import type { Session, User, Holds } from '../shared/contracts.mts';
import './style.css';

function Brand() {
  return (
    <div className="brand">
      <i />
      <strong>Lidseerr</strong>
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
  const { run, message, busy } = useAction();
  return (
    <main className="login">
      <div className="sleeve">
        <Brand />
        <div className="record">
          <i />
        </div>
        <small>Music requests &amp; library management</small>
      </div>
      <form
        onSubmit={(e) => {
          const data = submit(e);
          void run(async () => {
            await request(joining ? 'signup' : 'login', undefined, data);
            reloadAccounts();
          });
        }}
      >
        <Brand />
        <small>
          {setup ? 'First-time setup' : joining ? 'Invitation' : 'Welcome back'}
        </small>
        <h1>
          {setup
            ? 'Create administrator'
            : joining
              ? 'Join Lidseerr'
              : 'Sign in'}
        </h1>
        {joining && (
          <label>
            {setup ? 'Setup code' : 'Invitation code'}
            <input name="code" required autoComplete="off" type="password" />
          </label>
        )}
        <label>
          Username
          <input
            name="username"
            autoComplete="username"
            required
            maxLength={40}
          />
        </label>
        <label>
          Password
          <input
            name="password"
            type="password"
            autoComplete={joining ? 'new-password' : 'current-password'}
            minLength={joining ? 15 : 1}
            maxLength={256}
            required
          />
        </label>
        {joining && <p>Use at least 15 characters for your password.</p>}
        <button className="primary" disabled={busy}>
          {joining ? 'Create account' : 'Sign in'}
        </button>
        {!setup && (
          <button
            type="button"
            className="plain"
            onClick={() => join(!joining)}
          >
            {joining ? 'Back to sign in' : 'Use an invitation'}
          </button>
        )}
        <p role="alert">{message}</p>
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
          <small>Library</small>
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
          <small>Administration</small>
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
      <small>My account</small>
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
      <small>Administration</small>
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
      <small>Administration</small>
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
  const pages = [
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
  return (
    <div className="shell">
      <aside>
        <Brand />
        <nav>
          {pages.map(({ name, icon: Icon }, n) => (
            <button
              key={name}
              aria-current={page === n ? 'page' : undefined}
              onClick={() => choose(n)}
            >
              <Icon />
              {name}
            </button>
          ))}
        </nav>
        <div className="identity">
          <b>{session.user.username}</b>
          <p>{session.user.role}</p>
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
      </aside>
      <main>
        <View session={session} />
      </main>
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
