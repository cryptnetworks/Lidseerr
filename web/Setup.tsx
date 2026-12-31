// Presentation adapted from Seerr Setup and SetupSteps. See docs/platform.md.
import { useEffect, useId, useRef, useState } from 'react';
import {
  CheckCircleIcon,
  ChevronRightIcon,
  LockClosedIcon,
  PencilSquareIcon,
  PlayCircleIcon,
  RadioIcon,
  SignalIcon,
  MusicalNoteIcon,
  ServerStackIcon,
  UserPlusIcon,
  ArrowPathIcon,
  ExclamationTriangleIcon,
} from '@heroicons/react/24/outline';
import type {
  Choice,
  Inspection,
  Selection,
  Session,
  SetupService,
  SetupStatus,
  Source,
} from '../shared/contracts.mts';
import {
  dockerName,
  publicServiceHost,
  servicePort,
} from '../shared/service-address.mts';
import { request } from './api.mts';
import { maxShares, type Player } from '../shared/library-sync.mts';
import { Readiness } from './Readiness.tsx';
import { LibrarySync } from './LibrarySync.tsx';
import {
  address,
  defaults,
  hostFields,
  splitAddress,
  sslFields,
} from './setup-address.mts';
import { Button, Alert, LoadingSpinner } from './components/Controls.tsx';
import './setup-connections.css';
import './platform.css';

type Check = {
  check: string;
  revision: number;
  options: Inspection;
  publicHost?: string;
};
const description: Record<Source, string> = {
  Lidarr:
    'Set the root folder and profiles for future album requests. Saving defaults won’t change any monitored music.',
  Plex: 'Choose Plex music sections. Use a token with access only to the music you intend to share.',
  Jellyfin:
    'Choose Jellyfin music folders. The server credential needs permission to list media folders.',
  Navidrome:
    'Share all music visible to a dedicated Navidrome account. Use a key from Players & API keys.',
};
const steps = ['Lidarr', 'Media Server', 'Review'];
const empty: Selection = { root: '', quality: '', metadata: '', library: '' };
function status(service: SetupService) {
  if (service.verified && !service.active) return 'Saved · Inactive';
  return service.verified
    ? 'Verified'
    : service.active
      ? 'Active'
      : service.configured
        ? 'Ready to test'
        : 'Not configured';
}

function ConnectionForm({
  service,
  initial,
  busy,
  cancel,
  test,
}: {
  service: SetupService;
  initial: string;
  busy: boolean;
  cancel: () => void;
  test: (
    url: string,
    key: string,
    allowHttp: boolean,
    publicHost: string,
  ) => void;
}) {
  const { name, configured } = service;
  const id = useId();
  const [server, setServer] = useState(
    () => splitAddress(name, initial) ?? defaults(name),
  );
  const [accepted, accept] = useState(false);
  const [warning, warn] = useState('');
  const secret = useRef<HTMLInputElement>(null);
  const credential = name === 'Plex' ? 'token' : 'API key';
  const { host, port, ssl, base } = server;
  const alias = dockerName(name);
  const publicHost = ssl ? publicServiceHost(name, host) : undefined;
  const allowedHost =
    'a private IPv4 address, hostname or fully qualified domain name';
  function change(fields: Partial<typeof server>) {
    setServer({ ...server, ...fields });
    accept(false);
    warn('');
    if (secret.current) secret.current.value = '';
  }
  function paste(value: string) {
    const parts = splitAddress(name, value, server);
    if (parts) change(parts);
    else {
      change({ host: '' });
      warn(
        'Use ' +
          allowedHost +
          ' without credentials, query strings or fragments.',
      );
    }
  }
  return (
    <form
      className="setup-connection"
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy || !secret.current) return;
        const key = secret.current.value.trim();
        secret.current.value = '';
        const url = address(name, server);
        if (!url)
          return warn(
            'Use ' +
              allowedHost +
              ', a port from 1 to 65535 and an optional path starting with /.',
          );
        if (!key) return warn('Enter a fresh ' + name + ' ' + credential + '.');
        if (url.toLowerCase().includes(key.toLowerCase())) {
          change(defaults(name));
          return warn('Keep the ' + credential + ' out of the server URL.');
        }
        if (!ssl && !accepted)
          return warn('Confirm the trusted LAN exception or use HTTPS.');
        warn('');
        test(
          url,
          key,
          !ssl && accepted,
          publicHost && accepted ? publicHost : '',
        );
      }}
    >
      <div className="connection-fields">
        <label htmlFor={id + 'host'}>Hostname or IP Address</label>
        <div>
          <div className="connection-host">
            <span aria-hidden="true">{ssl ? 'https://' : 'http://'}</span>
            <input
              id={id + 'host'}
              type="text"
              inputMode="url"
              required
              value={host}
              autoCapitalize="none"
              autoComplete="off"
              spellCheck={false}
              disabled={busy}
              aria-describedby={id + 'help'}
              placeholder={alias}
              onPaste={(event) => {
                const text = event.clipboardData.getData('text');
                if (/[:/]|\p{Cc}/u.test(text)) {
                  event.preventDefault();
                  paste(text);
                }
              }}
              onChange={(event) => {
                const text = event.target.value.trim();
                if (/[:/]/.test(text) && text.length > host.length + 1)
                  paste(text);
                else change(hostFields(name, text, server));
              }}
              onBlur={() => {
                if (/[:/]/.test(host)) paste(host);
              }}
            />
          </div>
          <p className="hint" id={id + 'help'}>
            Use a private IPv4 address, hostname or full domain name. Paste a
            URL like https://{alias}.home.arpa:{servicePort(name, true)} to fill
            the other fields. Public domains require HTTPS and approval.
          </p>
        </div>
        <label htmlFor={id + 'port'}>Port</label>
        <input
          id={id + 'port'}
          className="connection-port"
          type="number"
          inputMode="numeric"
          min={1}
          max={65535}
          step={1}
          required
          value={port}
          disabled={busy}
          onChange={(event) => change({ port: event.target.value })}
        />
        <label htmlFor={id + 'ssl'}>Use SSL</label>
        <div className="confirm-sharing">
          <input
            id={id + 'ssl'}
            type="checkbox"
            checked={ssl}
            disabled={busy}
            onChange={(event) =>
              change(sslFields(name, event.target.checked, server))
            }
          />
          <span className="hint">{ssl ? 'HTTPS' : 'HTTP'}</span>
        </div>
        {!ssl && (
          <label className="confirm-sharing connection-http">
            <input
              type="checkbox"
              checked={accepted}
              required
              disabled={busy}
              onChange={(event) => accept(event.target.checked)}
            />
            <span>
              Allow unencrypted HTTP on my trusted LAN.
              <span>
                Anyone monitoring this connection could read the {credential}.
              </span>
            </span>
          </label>
        )}
        {publicHost && (
          <label className="confirm-sharing connection-http">
            <input
              type="checkbox"
              checked={accepted}
              disabled={busy}
              onChange={(event) => accept(event.target.checked)}
            />
            <span>
              Allow public HTTPS for {publicHost}.
              <span>
                Testing and saving will send the {name} {credential} to this
                domain over the internet. Leave unchecked for private DNS.
              </span>
            </span>
          </label>
        )}
        <label htmlFor={id + 'base'}>URL Base</label>
        <div>
          <input
            id={id + 'base'}
            type="text"
            value={base}
            spellCheck={false}
            placeholder={'/' + name.toLowerCase()}
            autoCapitalize="none"
            autoComplete="off"
            disabled={busy}
            aria-describedby={id + 'base-help'}
            onChange={(event) => change({ base: event.target.value.trim() })}
          />
          <p className="hint" id={id + 'base-help'}>
            Leave blank unless the service runs under a path.
          </p>
        </div>
        <label htmlFor={id + 'key'}>
          {name} {credential}
        </label>
        <div>
          <input
            id={id + 'key'}
            ref={secret}
            required
            type="password"
            autoComplete="new-password"
            spellCheck={false}
            autoCapitalize="none"
            disabled={busy}
            aria-describedby={id + 'key-help'}
            placeholder={'Enter ' + credential}
            onChange={() => warn('')}
          />
          <p className="hint" id={id + 'key-help'}>
            {configured
              ? 'Enter a fresh ' +
                credential +
                ' to replace the saved connection.'
              : 'The field clears after testing or changing the address.'}
          </p>
        </div>
      </div>
      {warning && <Alert>{warning}</Alert>}
      <div className="connection-actions">
        <Button
          className="primary"
          type="submit"
          busy={busy}
          disabled={!ssl && !accepted}
        >
          <SignalIcon />
          Test connection
        </Button>
        {configured && (
          <Button disabled={busy} onClick={cancel}>
            Cancel
          </Button>
        )}
        <p className="hint">
          Test first, then save your selection. Changes require signing in
          within the last five minutes.
        </p>
      </div>
    </form>
  );
}

function Options({
  title,
  choices,
  selected,
  change,
  disabled,
}: {
  title: string;
  choices: Choice[];
  selected: string;
  change: (id: string) => void;
  disabled: boolean;
}) {
  return (
    <label>
      {title}
      <select
        required
        disabled={disabled}
        value={selected}
        onChange={(e) => change(e.target.value)}
      >
        <option value="">Choose a {title.toLowerCase()}</option>
        {choices.map((item) => (
          <option key={item.id} value={item.id}>
            {item.name}
            {choices.some(
              (other) => other.id !== item.id && other.name === item.name,
            )
              ? ' (#' + item.id + ')'
              : ''}
          </option>
        ))}
      </select>
    </label>
  );
}

function Service({
  service,
  session,
  switchFrom,
  revision,
  onSave,
  check,
  setCheck,
  reload,
  busy,
  working,
}: {
  service: SetupService;
  session: Session;
  switchFrom?: string;
  revision: number;
  onSave: (state: SetupStatus) => void;
  check?: Check;
  setCheck: (value?: Check) => void;
  reload: () => void;
  busy: boolean;
  working: (value: boolean) => void;
}) {
  const { name, configured, verified, connection } = service;
  const [values, setValues] = useState<Selection>(empty);
  const [error, warn] = useState('');
  const [notice, notify] = useState('');
  const [disconnecting, askDisconnect] = useState(false);
  const [sharing, allow] = useState(false);
  const [changing, consent] = useState(false);
  // Keep the tested address and public approval with the check, never the key.
  const [draft, edit] = useState<string>();
  const editing =
    connection && !connection.locked && (!configured || draft !== undefined);
  const current = draft ?? connection?.url;
  const http = current?.startsWith('http://');
  const options = check?.options;

  function reset(address?: string) {
    edit(address);
    setCheck(undefined);
    allow(false);
    consent(false);
    setValues(empty);
    warn('');
    notify('');
    askDisconnect(false);
  }
  async function test(
    pending: Promise<Check>,
    address?: string,
    publicHost?: string,
  ) {
    working(true);
    reset(address);
    try {
      const result = await pending;
      if (result.revision !== revision)
        throw Error('Another administrator changed setup. Reload this page.');
      const settings = address ? empty : (verified?.selection ?? empty);
      function match(choices: Choice[], id: string) {
        return (
          choices.find((c) => c.id === id)?.id ??
          (choices.length === 1 ? choices[0].id : '')
        );
      }
      const data = result.options;
      setValues(
        'folders' in data
          ? {
              ...empty,
              root: match(data.folders, settings.root),
              quality: match(data.quality, settings.quality),
              metadata: match(data.metadata, settings.metadata),
            }
          : {
              ...empty,
              library: settings.library
                ? settings.library
                    .split(',')
                    .filter((id) => data.libraries.some((c) => c.id === id))
                    .join(',')
                : match(data.libraries, ''),
            },
      );
      setCheck({ ...result, publicHost });
    } catch (e) {
      warn(
        e instanceof Error && !(e instanceof TypeError)
          ? e.message
          : 'Connection interrupted. Test the service again.',
      );
    } finally {
      working(false);
    }
  }
  async function save() {
    if (
      !check ||
      busy ||
      (switchFrom && !changing) ||
      (name !== 'Lidarr' && (!sharing || !values.library))
    )
      return;
    working(true);
    warn('');
    try {
      const result = await request<SetupStatus>('setup/save', session, {
        source: name,
        revision: String(check.revision),
        check: check.check,
        ...values,
        ...(sharing && { share: values.library }),
        ...(switchFrom && changing && { activate: name }),
      });
      reset();
      onSave(result);
      notify(name + ' settings saved.');
    } catch (e) {
      reset(draft);
      warn(
        e instanceof Error && !(e instanceof TypeError)
          ? e.message
          : 'Could not confirm the save. Reload setup to check.',
      );
    } finally {
      working(false);
    }
  }
  async function disconnect() {
    if (
      busy ||
      !configured ||
      !connection ||
      connection.locked ||
      !disconnecting
    )
      return;
    working(true);
    warn('');
    try {
      const result = await request<SetupStatus>('setup/disconnect', session, {
        source: name,
        revision: String(revision),
      });
      reset();
      onSave(result);
      notify(name + ' disconnected. Request history is preserved.');
    } catch (e) {
      askDisconnect(false);
      warn(
        e instanceof Error && !(e instanceof TypeError)
          ? e.message
          : 'Could not confirm the disconnect. Reload setup to check.',
      );
    } finally {
      working(false);
    }
  }
  function field(key: keyof Selection, title: string, choices: Choice[]) {
    return (
      <Options
        title={title}
        choices={choices}
        selected={values[key]}
        disabled={busy}
        change={(value) => {
          setValues({ ...values, [key]: value });
          allow(false);
          consent(false);
        }}
      />
    );
  }
  return (
    <article className="service-config">
      <div className="service-title">
        <span className={'service-logo ' + name}>
          {name === 'Lidarr' ? <MusicalNoteIcon /> : <ServerStackIcon />}
        </span>
        <div>
          <h2>{name}</h2>
          <span
            className={
              (editing ? check : service.active && verified) ? 'verified' : ''
            }
          >
            {editing && check
              ? 'Ready to save'
              : editing && configured
                ? 'Editing connection'
                : status(service)}
            {verified && !editing ? ' · ' + verified.version : ''}
          </span>
        </div>
        {configured && !editing && !disconnecting && (
          <Button
            busy={busy && !check}
            disabled={busy}
            onClick={() =>
              void test(
                request<Check>('setup/check', session, { source: name }),
              )
            }
          >
            <ArrowPathIcon />
            {check ? 'Test again' : 'Test connection'}
          </Button>
        )}
      </div>
      <p>{description[name]}</p>
      {verified && !editing && (
        <div className="saved-settings">
          <CheckCircleIcon />
          <div>
            <strong>{verified.summary}</strong>
            <p>Last saved {new Date(verified.checked).toLocaleString()}</p>
          </div>
        </div>
      )}
      {connection ? (
        editing && !check ? (
          <ConnectionForm
            service={service}
            initial={draft ?? connection.url}
            busy={busy}
            cancel={() => reset()}
            test={(url, key, allowHttp, publicHost) =>
              void test(
                request<Check>('setup/connection', session, {
                  source: name,
                  url,
                  key,
                  allowHttp: allowHttp ? '1' : '0',
                  ...(publicHost && { publicHost }),
                  revision: String(revision),
                }),
                url,
                publicHost,
              )
            }
          />
        ) : (
          <div className="connection-saved">
            {http ? (
              <ExclamationTriangleIcon className="connection-warning" />
            ) : (
              <LockClosedIcon />
            )}
            <div>
              <strong>{current}</strong>
              <p className="hint">
                {editing
                  ? 'Tested connection · Save below to apply changes.'
                  : connection.locked
                    ? 'The operator has locked this connection.'
                    : connection.managed
                      ? 'Saved in Lidseerr'
                      : 'Configured by the operator'}
                {http && <span> · Unencrypted HTTP</span>}
                {(editing ? check?.publicHost : connection.publicHost) && (
                  <span> · Public HTTPS approved</span>
                )}
              </p>
            </div>
            {!connection.locked && !disconnecting && (
              <div className="connection-buttons">
                <Button
                  disabled={busy}
                  onClick={() => reset(draft ?? connection.url)}
                >
                  <PencilSquareIcon />
                  Edit connection
                </Button>
                {configured && !check && (
                  <Button
                    className="disconnect-trigger"
                    disabled={busy}
                    onClick={() => {
                      reset();
                      askDisconnect(true);
                    }}
                  >
                    Disconnect
                  </Button>
                )}
              </div>
            )}
          </div>
        )
      ) : configured ? (
        <p className="credential">
          <LockClosedIcon />
          Credential on server
        </p>
      ) : (
        <div className="preparation">
          <strong>Connection editing unavailable</strong>
          <p>
            This preview has no private credential storage. Use the installed
            application to connect a service.
          </p>
        </div>
      )}
      {disconnecting && (
        <div className="connection-disconnect" aria-live="polite">
          <h3>Disconnect {name}?</h3>
          <p>
            This disconnects {name} for everyone. Request history stays in
            Lidseerr.{' '}
            {name !== 'Lidarr' &&
              service.active &&
              'Scans, player links and pending media invitations will be cleared. '}
            Earlier server settings stay inactive until you reconnect. Revoke
            the {name === 'Plex' ? 'token' : 'API key'} separately in {name}.
          </p>
          <div className="connection-buttons">
            <Button
              className="request-danger"
              disabled={busy}
              onClick={() => void disconnect()}
            >
              {busy ? 'Disconnecting…' : 'Disconnect ' + name}
            </Button>
            <Button disabled={busy} onClick={() => askDisconnect(false)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      {error && (
        <Alert>
          {error}
          <Button disabled={busy} onClick={reload}>
            Reload setup
          </Button>
        </Alert>
      )}
      {options && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div role="status" className="verified">
            <CheckCircleIcon />
            {name} {options.version} responded
          </div>
          {'folders' in options ? (
            <div className="setup-fields">
              {field('root', 'Root folder', options.folders)}
              {field('quality', 'Quality profile', options.quality)}
              {field('metadata', 'Metadata profile', options.metadata)}
            </div>
          ) : (
            <>
              {options.libraries.length === 1 || name === 'Navidrome' ? (
                field('library', 'Music library', options.libraries)
              ) : (
                <fieldset className="library-selection" disabled={busy}>
                  <legend>Music libraries</legend>
                  <p className="hint">
                    Choose up to {maxShares}. Removing a library clears this
                    service’s availability scan and player links.
                  </p>
                  {options.libraries.map((library) => {
                    const ids = new Set(
                      values.library ? values.library.split(',') : [],
                    );
                    const checked = ids.has(library.id);
                    return (
                      <label key={library.id} className="confirm-sharing">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={!checked && ids.size >= maxShares}
                          onChange={(e) => {
                            if (e.target.checked) ids.add(library.id);
                            else ids.delete(library.id);
                            allow(false);
                            consent(false);
                            setValues({
                              ...values,
                              library: [...ids].sort().join(','),
                            });
                          }}
                        />
                        <span>
                          {library.name}
                          {options.libraries.some(
                            (c) =>
                              c.name === library.name && c.id !== library.id,
                          )
                            ? ' (#' + library.id + ')'
                            : ''}
                        </span>
                      </label>
                    );
                  })}
                </fieldset>
              )}
              <label className="confirm-sharing">
                <input
                  type="checkbox"
                  required
                  checked={sharing}
                  disabled={busy || !values.library}
                  onChange={(e) => {
                    allow(e.target.checked);
                    consent(false);
                  }}
                />
                Share this music with every signed-in Lidseerr user.
              </label>
              {!switchFrom &&
                service.active &&
                (editing || values.library !== verified?.selection.library) && (
                  <p className="hint">
                    Replacing credentials or changing the shared library clears
                    scans, player links and pending media invitations.
                  </p>
                )}
              {switchFrom && (
                <label className="confirm-sharing platform-switch">
                  <input
                    type="checkbox"
                    checked={changing}
                    disabled={busy || !sharing}
                    required
                    onChange={(e) => consent(e.target.checked)}
                  />
                  <span>
                    Use {name} as the only media server. This replaces{' '}
                    {switchFrom} for everyone. Existing accounts and requests
                    stay in Lidseerr. Previous scans, player links and pending
                    provider invitations will be cleared.
                  </span>
                </label>
              )}
            </>
          )}
          <div className="row">
            <Button
              type="submit"
              className="primary"
              disabled={
                busy ||
                ('folders' in options
                  ? !(values.root && values.quality && values.metadata)
                  : !sharing || !values.library || (!!switchFrom && !changing))
              }
            >
              {busy
                ? 'Saving…'
                : switchFrom
                  ? 'Switch to ' + name
                  : 'Save ' + name}
            </Button>
            <Button disabled={busy} onClick={() => reset()}>
              Cancel
            </Button>
          </div>
        </form>
      )}
      {notice && (
        <p role="status" className="verified">
          {notice}
        </p>
      )}
    </article>
  );
}

type SetupProps = {
  session: Session;
  done?: (invite: boolean) => void;
  initialSource?: Source;
  panel?: 'Lidarr' | 'Media Server';
  onPlatformChanged?: (source: Player | '') => void;
};

export function Setup(props: SetupProps) {
  // A check receipt belongs to one service, even when Settings switches tabs.
  return <SetupFlow key={props.panel ?? 'wizard'} {...props} />;
}

function SetupStep({
  index,
  step,
  busy,
  navigate,
}: {
  index: number;
  step: number;
  busy: boolean;
  navigate: (n: number) => void;
}) {
  const active = step === index;
  return (
    <li>
      <Button
        aria-current={active ? 'step' : undefined}
        disabled={busy}
        onClick={() => navigate(index)}
      >
        <span>{index + 1}</span>
        {steps[index]}
      </Button>
      {index !== steps.length - 1 && (
        <svg
          aria-hidden="true"
          viewBox="0 0 22 80"
          fill="none"
          preserveAspectRatio="none"
        >
          <path
            d="M0 -2L20 40L0 82"
            vectorEffect="non-scaling-stroke"
            stroke="currentColor"
            strokeLinejoin="round"
          />
        </svg>
      )}
    </li>
  );
}

function PickServer({
  state,
  busy,
  choose,
}: {
  state: SetupStatus;
  busy: boolean;
  choose: (source: Source) => void;
}) {
  const source = state.platform?.source;
  return (
    <section className="platform-choice">
      <h2>Choose your media server</h2>
      <p>
        One server supplies your music library and users. Lidarr handles
        requests.
      </p>
      {source && (
        <p>
          <strong>{source}</strong> stays selected until you test and save a
          replacement.
        </p>
      )}
      <div className="platform-grid">
        {state.services
          .filter((s) => s.name !== 'Lidarr')
          .map((s) => (
            <Button
              key={s.name}
              aria-label={s.name}
              disabled={busy}
              onClick={() => choose(s.name)}
            >
              <span className={'service-logo ' + s.name}>
                {s.name === 'Plex' ? (
                  <PlayCircleIcon aria-hidden="true" />
                ) : s.name === 'Jellyfin' ? (
                  <RadioIcon aria-hidden="true" />
                ) : (
                  <MusicalNoteIcon aria-hidden="true" />
                )}
              </span>
              <span>
                <strong>{s.name}</strong>
                <small>
                  {s.active
                    ? 'Connected'
                    : source === s.name
                      ? 'Selected'
                      : s.verified
                        ? 'Saved · Inactive'
                        : s.configured
                          ? 'Ready to test'
                          : 'Not connected'}
                </small>
              </span>
              <ChevronRightIcon aria-hidden="true" />
            </Button>
          ))}
      </div>
    </section>
  );
}

function SetupFlow({
  initialSource,
  session,
  done,
  panel,
  onPlatformChanged,
}: SetupProps) {
  const [check, setCheck] = useState<Check>();
  const [state, set] = useState<SetupStatus>();
  const [step, go] = useState(
    initialSource && initialSource !== 'Lidarr' ? 1 : 0,
  );
  const [busy, working] = useState(false);
  const [error, warn] = useState('');
  const [selected, choose] = useState<Source>();
  const media = panel ? panel === 'Media Server' : step === 1;
  function load(preferred = initialSource) {
    warn('');
    setCheck(undefined);
    set(undefined);
    working(true);
    void request<SetupStatus>('setup', session)
      .then((result) => {
        set(result);
        choose(
          (preferred !== 'Lidarr' ? preferred : undefined) ??
            (result.platform?.source || undefined),
        );
      })
      .catch(() => warn('Setup is unavailable.'))
      .finally(() => working(false));
  }
  useEffect(() => load(), [session, initialSource]);
  async function finish(invite: boolean) {
    if (!state) return;
    working(true);
    warn('');
    try {
      if (!state.complete)
        await request('setup/finish', session, {
          revision: String(state.revision),
        });
      done?.(invite);
    } catch (e) {
      warn(e instanceof Error ? e.message : 'Could not finish setup.');
    } finally {
      working(false);
    }
  }
  function navigate(n: number) {
    go(n);
    warn('');
    window.scrollTo(0, 0);
  }
  const selectedService = state?.platform?.source;
  const conflict = state?.platform?.conflict;
  const service = state?.services.find(
    (s) => s.name === (media ? selected : 'Lidarr'),
  );
  const feedback = error ? (
    <Alert>
      {error}{' '}
      <Button disabled={busy} onClick={() => load(selected)}>
        Reload setup
      </Button>
    </Alert>
  ) : !state ? (
    <LoadingSpinner label="Loading settings…" />
  ) : null;
  const details = state && (
    <>
      {media && conflict && (
        <Alert>
          Several media servers were previously connected. Playback and user
          imports are paused. Test and save one server to continue. Other
          connections stay saved and inactive.
        </Alert>
      )}
      {media && !selected && (
        <PickServer state={state} busy={busy} choose={choose} />
      )}
      {media && selected && (
        <div className="platform-heading">
          <span>
            {selectedService && selectedService !== selected
              ? 'Current media server · ' + selectedService
              : 'Media Server'}
          </span>
          <Button disabled={busy || !!check} onClick={() => choose(undefined)}>
            Change server
          </Button>
        </div>
      )}
      {service && (
        <Service
          key={service.name}
          service={service}
          session={session}
          busy={busy}
          check={check}
          setCheck={setCheck}
          reload={() => load(service.name)}
          working={working}
          revision={state.revision}
          switchFrom={
            media && selectedService !== selected
              ? conflict
                ? 'previous connections'
                : selectedService
              : undefined
          }
          onSave={(next) => {
            set(next);
            onPlatformChanged?.(next.platform?.source ?? '');
          }}
        />
      )}
    </>
  );
  if (panel)
    return (
      <div className="setup setup-panel">
        {feedback}
        {details}
        {media &&
          state &&
          service?.active &&
          selected === selectedService &&
          !check && (
            <div className="platform-tools">
              <LibrarySync key={state.revision} session={session} />
              <h2>{service.name} Users</h2>
              <p>
                Open Users and choose Import Users to invite listeners from{' '}
                {service.name}. They sign in with their own Lidseerr passwords.
              </p>
              <a href="#users">
                <UserPlusIcon aria-hidden="true" />
                Manage Users
              </a>
            </div>
          )}
      </div>
    );
  return (
    <div className="setup">
      <h1>Setup</h1>
      <nav aria-label="Setup progress">
        <ol className="setup-steps">
          {steps.map((label, i) => (
            <SetupStep
              key={label}
              index={i}
              step={step}
              busy={busy || !!check}
              navigate={navigate}
            />
          ))}
        </ol>
      </nav>
      {feedback}
      {state && (
        <>
          {step !== 2 ? (
            details
          ) : (
            <article className="setup-summary">
              <h2>Review connections</h2>
              <p>
                Albums from the selected media server appear alongside music you
                can request through Lidarr.
              </p>
              {state.services
                .filter(
                  (s) => s.name === 'Lidarr' || s.name === selectedService,
                )
                .map((s) => (
                  <Button
                    key={s.name}
                    disabled={busy || !!check}
                    onClick={() => {
                      if (s.name !== 'Lidarr') choose(s.name);
                      navigate(s.name === 'Lidarr' ? 0 : 1);
                    }}
                  >
                    <span>
                      <strong>{s.name}</strong>
                      <small>{s.verified?.summary || status(s)}</small>
                    </span>
                    {s.active && <CheckCircleIcon className="verified" />}
                    <ChevronRightIcon />
                  </Button>
                ))}
              {!selectedService && (
                <Button disabled={busy} onClick={() => navigate(1)}>
                  <span>
                    <strong>Media Server</strong>
                    <small>
                      {conflict
                        ? 'Choose one server before continuing'
                        : 'Optional · Connect a server'}
                    </small>
                  </span>
                  <ChevronRightIcon />
                </Button>
              )}
              <Readiness session={session} />
              <p>
                Invite listeners or import accounts from your media server in
                Users.
              </p>
            </article>
          )}
          {check && <p>Save your selection or cancel to continue.</p>}
          <div className="setup-actions">
            {step > 0 && (
              <Button
                disabled={busy || !!check}
                onClick={() => navigate(step - 1)}
              >
                Back
              </Button>
            )}
            {step < 2 ? (
              <Button
                className="primary"
                disabled={busy || !!check}
                onClick={() => navigate(step + 1)}
              >
                Continue <ChevronRightIcon />
              </Button>
            ) : (
              <>
                <Button
                  disabled={busy || !!check || conflict}
                  onClick={() => void finish(true)}
                >
                  <UserPlusIcon />
                  {state.complete ? 'Go to Users' : 'Finish and open Users'}
                </Button>
                <Button
                  className="primary"
                  disabled={busy || !!check || conflict}
                  onClick={() => void finish(false)}
                >
                  {state.complete ? 'Open Discover' : 'Finish setup'}
                </Button>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}
