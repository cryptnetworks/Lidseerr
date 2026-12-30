// Adapted from Seerr SettingsLayout and SettingsTabs. See docs/platform.md.
import { Installation, JobControls } from './Operations.tsx';
import { LibrarySync } from './LibrarySync.tsx';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowTopRightOnSquareIcon,
  TrashIcon,
  CheckIcon,
} from '@heroicons/react/24/outline';
import type {
  Preferences,
  Session,
  Source,
  SystemSettings,
  SetupStatus,
} from '../shared/contracts.mts';
import { Button } from './components/Controls.tsx';
import { request } from './api.mts';
import { usePanel } from './Panel.tsx';
import { Setup } from './Setup.tsx';
import { RequestPolicyPanel } from './Requests.tsx';
import { Activity } from './Activity.tsx';
import { AlertSettings } from './Notifications.tsx';
import { Channels } from './Channels.tsx';
import { Metadata } from './Metadata.tsx';
import './settings.css';

const tabs = [
  'General',
  'Users',
  'Media Server',
  'Services',
  'Network',
  'Metadata Providers',
  'Notifications',
  'Logs',
  'Jobs & Cache',
  'About',
] as const;
type Tab = (typeof tabs)[number];

const routes: Record<Tab, string> = {
  General: 'main',
  Users: 'users',
  'Media Server': 'media',
  Services: 'services',
  Network: 'network',
  'Metadata Providers': 'metadata',
  Notifications: 'notifications',
  Logs: 'logs',
  'Jobs & Cache': 'jobs',
  About: 'about',
};

function currentTab(initialSource?: Source): Tab {
  const [, page] = location.hash.split('/');
  return (
    tabs.find((t) => routes[t] === page) ??
    (initialSource === 'Lidarr'
      ? 'Services'
      : initialSource
        ? 'Media Server'
        : 'General')
  );
}

function SettingsTabs({
  tab,
  server,
  conflict,
}: {
  tab: Tab;
  server?: string;
  conflict: boolean;
}) {
  const current = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    const parent = current.current?.parentElement;
    if (!parent || !current.current) return;
    const box = current.current.getBoundingClientRect();
    const bounds = parent.getBoundingClientRect();
    if (box.left < bounds.left || box.right > bounds.right)
      current.current.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [tab, server]);
  const name = (section: Tab) =>
    section === 'Media Server' && server ? server : section;
  return (
    <>
      <nav className="settings-tabs" aria-label="Settings sections">
        {tabs.map((t) => (
          <a
            key={t}
            href={'#settings/' + routes[t]}
            ref={t === tab ? current : undefined}
            aria-current={tab === t ? 'page' : undefined}
          >
            {name(t)}
            {conflict && t === 'Media Server' && (
              <span className="platform-needed" aria-hidden="true">
                !
              </span>
            )}
          </a>
        ))}
      </nav>
      <select
        className="settings-select"
        aria-label="Settings section"
        value={routes[tab]}
        onChange={(e) => {
          location.hash = '#settings/' + e.target.value;
        }}
      >
        {tabs.map((t) => (
          <option key={t} value={routes[t]}>
            {name(t)}
          </option>
        ))}
      </select>
    </>
  );
}

type Props = {
  session: Session;
  initialSource?: Source;
  onTitle: (title: string) => void;
  openHealth: () => void;
  openPeople: () => void;
  openSetup: () => void;
  accountsChanged: () => void;
};
function Row({
  name,
  help,
  field,
  children,
}: {
  name: string;
  help?: string;
  field?: string;
  children: ReactNode;
}) {
  return (
    <div className="setting-row">
      <div>
        {field ? (
          <label htmlFor={field}>{name}</label>
        ) : (
          <strong>{name}</strong>
        )}
        {help && <p id={field && field + '-tip'}>{help}</p>}
      </div>
      <div>{children}</div>
    </div>
  );
}
function Toggle({
  field,
  name,
  help,
  checked,
  set,
}: {
  field: string;
  name: string;
  help: string;
  checked: boolean;
  set: (b: boolean) => void;
}) {
  return (
    <Row name={name} help={help} field={field}>
      <input
        id={field}
        type="checkbox"
        aria-describedby={field + '-tip'}
        checked={checked}
        onChange={(e) => set(e.target.checked)}
      />
    </Row>
  );
}
function Form({
  tab,
  data,
  save,
  busy,
}: {
  tab: Tab;
  data: SystemSettings;
  save: (options: Preferences) => void;
  busy: boolean;
}) {
  const [p, set] = useState(data.preferences);
  const toggle = (
    key:
      | 'dnsCacheEnabled'
      | 'hideAvailable'
      | 'hideRequested'
      | 'cacheImages'
      | 'allowPartial'
      | 'allowEP',
    name: string,
    help: string,
  ) => (
    <Toggle
      field={key}
      name={name}
      help={help}
      checked={p[key]}
      set={(v) => set({ ...p, [key]: v })}
    />
  );
  const number = (
    key:
      | 'dnsCacheForceMinTtl'
      | 'dnsCacheForceMaxTtl'
      | 'timeout'
      | 'pollMinutes'
      | 'libraryHours',
    name: string,
    help: string,
    min: number,
    max: number,
  ) => (
    <Row name={name} help={help} field={key}>
      <input
        id={key}
        aria-describedby={key + '-tip'}
        type="number"
        step={1}
        min={min}
        max={max}
        required
        value={Number.isFinite(p[key]) ? p[key] : ''}
        onChange={(e) => set({ ...p, [key]: e.target.valueAsNumber })}
      />
    </Row>
  );
  return (
    <form
      className="setting-form"
      onSubmit={(e) => {
        e.preventDefault();
        save(p);
      }}
    >
      <fieldset disabled={busy}>
        {tab === 'General' && (
          <>
            <h2>General Settings</h2>
            <Row
              field="applicationTitle"
              name="Application Title"
              help="Shown in the sidebar, browser tab and sign-in screen."
            >
              <input
                id="applicationTitle"
                aria-describedby="applicationTitle-tip"
                maxLength={40}
                value={p.title}
                required
                onChange={(e) => set({ ...p, title: e.target.value })}
              />
            </Row>
            <Row
              field="applicationUrl"
              name="Application URL"
              help="The server owner sets the trusted origin with PUBLIC_ORIGIN."
            >
              <input
                id="applicationUrl"
                aria-describedby="applicationUrl-tip"
                readOnly
                value={data.origin}
              />
            </Row>
            <h2>Discover</h2>
            {toggle(
              'hideAvailable',
              'Hide Available',
              'Hide available albums from Discover. Searches still show all matches.',
            )}
            {toggle(
              'hideRequested',
              'Hide Requested',
              'Hide albums with an active request from Discover. Searches still show all matches.',
            )}
            {toggle(
              'cacheImages',
              'Enable Image Caching',
              'Keep up to 16 album covers and artist images in server memory for five minutes.',
            )}
          </>
        )}
        {tab === 'Network' && (
          <>
            <h2>Network Settings</h2>
            {number(
              'timeout',
              'API Request Timeout',
              'Timeout in seconds for standard server reads. Large catalog scans use separate limits.',
              5,
              60,
            )}
            <Row
              name="CSRF Protection"
              help="All changes require the trusted origin. Signed-in requests also require a session token."
            >
              Always enabled
            </Row>
            <Row
              name="Trust Proxy"
              help="Forwarded headers cannot grant first-administrator access."
            >
              Disabled
            </Row>
            <Row
              name="Outbound Proxy"
              help="Music servers use private IPv4 by default. Public HTTPS requires approval for each domain. No proxy credentials are forwarded."
            >
              Direct connection
            </Row>
            <h2>DNS Cache</h2>
            {toggle(
              'dnsCacheEnabled',
              'Enable DNS Caching',
              'Reuse validated public IPv4 addresses for SMTP and HTTPS notification providers. Web Push uses its browser delivery service.',
            )}
            {p.dnsCacheEnabled && (
              <>
                {number(
                  'dnsCacheForceMinTtl',
                  'Minimum TTL',
                  'Minimum seconds to keep a record. Set to 0 to respect shorter DNS lifetimes.',
                  0,
                  60,
                )}
                {number(
                  'dnsCacheForceMaxTtl',
                  'Maximum TTL',
                  'Maximum seconds to keep a record (1–3600).',
                  Math.max(1, p.dnsCacheForceMinTtl || 0),
                  3600,
                )}
              </>
            )}
          </>
        )}
        {tab === 'Metadata Providers' && (
          <>
            <h2>Album Requests</h2>
            {toggle(
              'allowPartial',
              'Allow Partial Requests',
              'Allow requests for albums with missing tracks. Existing requests can still be followed.',
            )}
            {toggle(
              'allowEP',
              'Enable EP Requests',
              'Allow new requests for EPs in addition to full-length albums.',
            )}
          </>
        )}
        {tab === 'Jobs & Cache' && (
          <>
            <h2>Scheduled Jobs</h2>
            {number(
              'pollMinutes',
              'Import Check Interval',
              'Minutes between progress checks on active requests (1–60).',
              1,
              60,
            )}
            {number(
              'libraryHours',
              'Completed Import Check Interval',
              'Hours between checks on completed imports (1–24).',
              1,
              24,
            )}
          </>
        )}
        <div className="setting-actions">
          <p>Changes require a sign-in within the last five minutes.</p>
          <Button
            className="primary"
            type="submit"
            disabled={
              busy || JSON.stringify(p) === JSON.stringify(data.preferences)
            }
          >
            <CheckIcon />
            Save Changes
          </Button>
        </div>
      </fieldset>
    </form>
  );
}
function Options({
  session,
  onTitle,
  tab,
  openHealth,
  openSetup,
}: Props & { tab: Tab }) {
  const { data, error, feedback, change, busy } = usePanel<SystemSettings>(
    session,
    'preferences',
  );
  function save(p: Preferences) {
    const fields = Object.fromEntries(
      Object.entries(p).map(([key, v]) => [
        key,
        typeof v === 'boolean' ? (v ? '1' : '0') : String(v),
      ]),
    );
    void change(async () => {
      const next = await request<SystemSettings>('preferences', session, {
        ...fields,
        // Keep a valid legacy API preference when editing unrelated settings.
        defaultSource:
          p.defaultSource && data?.sources.includes(p.defaultSource)
            ? p.defaultSource
            : '',
      });
      onTitle(next.preferences.title);
      return next;
    }, 'Settings saved.');
  }
  return (
    <>
      {feedback}
      {data && !error && (
        <>
          {tab === 'About' ? (
            <>
              <h2>About Lidseerr</h2>
              <Row name="Version">{data.version}</Row>
              <Row name="Database">SQLite · Schema {data.schema}</Row>
              <Row name="Connected Music Sources">
                {data.sources.join(', ') || 'None connected'}
              </Row>
              <Row name="Resources">
                <a
                  href="https://github.com/cryptnetworks/Lidseerr"
                  target="_blank"
                  rel="noreferrer"
                >
                  GitHub <ArrowTopRightOnSquareIcon />
                </a>{' '}
                ·{' '}
                <a
                  href="/THIRD_PARTY_NOTICES.md"
                  target="_blank"
                  rel="noreferrer"
                >
                  Third-party notices
                </a>
              </Row>
              <Row name="Setup Wizard">
                <Button onClick={openSetup}>Open Setup</Button>
              </Row>
              <Installation session={session} />
            </>
          ) : tab === 'Services' ? (
            <>
              <h2>Music Services</h2>
              <Row
                name="Lidarr Submission"
                help="Only the server owner can enable writes. Connecting a new server never authorizes album searches or downloads."
              >
                {data.writer ? 'Operator enabled' : 'Read only'}
              </Row>
              <Setup panel="Lidarr" session={session} />
            </>
          ) : (
            <Form
              key={data.preferences.revision}
              tab={tab}
              data={data}
              save={save}
              busy={busy}
            />
          )}
          {tab === 'Jobs & Cache' && (
            <>
              <JobControls session={session} />
              <LibrarySync session={session} />
              <h2>Cache</h2>
              <CacheControls session={session} />
              <Row
                name="Discover"
                help="Clear search results, home shelves, cached cover images and notification DNS entries. This leaves live connections and your requests intact."
              >
                <div className="setting-cache">
                  <span>
                    {data.feeds} feeds · {data.images} images
                  </span>
                  <Button
                    disabled={busy}
                    onClick={() =>
                      void change(
                        () =>
                          request<SystemSettings>(
                            'preferences/cache',
                            session,
                            {},
                          ),
                        'Discover cache cleared.',
                      )
                    }
                  >
                    <TrashIcon />
                    Clear Cache
                  </Button>
                </div>
              </Row>
              <Row
                name="Background Jobs"
                help="Inspect queued jobs, service status and recent checks."
              >
                <Button onClick={openHealth}>View Service Health</Button>
              </Row>
            </>
          )}
        </>
      )}
    </>
  );
}
export function Settings(props: Props) {
  const { session, initialSource, openPeople, accountsChanged } = props;
  const [tab, choose] = useState<Tab>(() => currentTab(initialSource));
  useEffect(() => {
    const restore = () => choose(currentTab(initialSource));
    window.addEventListener('hashchange', restore);
    return () => window.removeEventListener('hashchange', restore);
  }, [initialSource]);
  const { data: setup, reload: refreshPlatform } = usePanel<SetupStatus>(
    session,
    'setup',
  );
  return (
    <div className="settings-page">
      <h1>Settings</h1>
      <SettingsTabs
        tab={tab}
        server={setup?.platform?.source}
        conflict={!!setup?.platform?.conflict}
      />
      {setup?.platform?.conflict && tab !== 'Media Server' && (
        <p className="platform-reminder">
          Music library access and user imports are paused.{' '}
          <a href="#settings/media">Choose a media server</a>
        </p>
      )}
      <div className="settings-body" key={tab}>
        {tab === 'Users' ? (
          <>
            <h2>User Settings</h2>
            <Row
              name="Local Sign-In"
              help="Import users from your media server or invite listeners directly. Manage access, automatic approval and individual request limits."
            >
              <Button onClick={openPeople}>Manage Users</Button>
            </Row>
            <RequestPolicyPanel
              session={session}
              accountsChanged={accountsChanged}
            />
          </>
        ) : tab === 'Notifications' ? (
          <>
            <Channels session={session} />
            <AlertSettings session={session} />
          </>
        ) : tab === 'Logs' ? (
          <Activity session={session} />
        ) : tab === 'Media Server' ? (
          <Setup
            session={session}
            panel={tab}
            initialSource={initialSource}
            onPlatformChanged={refreshPlatform}
          />
        ) : (
          <>
            {tab === 'Metadata Providers' && <Metadata session={session} />}
            <Options {...props} tab={tab} />
          </>
        )}
      </div>
    </div>
  );
}
function CacheControls({ session }: { session: Session }) {
  type Cache = { name: string; size: number; key: string; ttl: string };
  const { data, feedback, busy, change } = usePanel<Cache[]>(
    session,
    'caches',
    { poll: true },
  );
  return (
    <>
      {feedback}
      {data?.map((c) => (
        <Row key={c.key} name={c.name} help={c.size + ' entries · ' + c.ttl}>
          <Button
            disabled={busy}
            onClick={() =>
              void change(
                () => request<Cache[]>('caches', session, { key: c.key }),
                c.name + ' cleared.',
              )
            }
          >
            Clear {c.name.toLowerCase()}
          </Button>
        </Row>
      ))}
    </>
  );
}
