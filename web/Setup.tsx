import { useEffect, useState } from 'react';
import {
  CheckCircleIcon,
  ChevronRightIcon,
  LockClosedIcon,
  MusicalNoteIcon,
  ServerStackIcon,
  UserPlusIcon,
  ArrowPathIcon,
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
import { request } from './api.mts';
import { Button, Alert, LoadingSpinner } from './components/Controls.tsx';

type Check = { check: string; revision: number; options: Inspection };
const description: Record<Source, string> = {
  Lidarr:
    'Set the root folder and profiles for future album requests. Saving defaults won’t change any monitored music.',
  Plex: 'Pick a Plex music section. Use a token with access only to the music you intend to share.',
  Jellyfin:
    'Pick a Jellyfin music folder. The server credential needs permission to list media folders.',
  Navidrome:
    'Share all music visible to a dedicated Navidrome account. Use a key from Players & API keys.',
};
const steps = ['Lidarr', 'Media libraries', 'Review'];
const empty: Selection = { root: '', quality: '', metadata: '', library: '' };
function status(service: SetupService) {
  return service.verified
    ? 'Verified'
    : service.active
      ? 'Active'
      : service.configured
        ? 'Ready to test'
        : 'Not configured';
}

function Options({
  title,
  choices,
  selected,
  change,
}: {
  title: string;
  choices: Choice[];
  selected: string;
  change: (id: string) => void;
}) {
  return (
    <label>
      {title}
      <select
        required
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
  revision,
  onSave,
  check,
  setCheck,
  busy,
  working,
}: {
  service: SetupService;
  session: Session;
  revision: number;
  onSave: (state: SetupStatus) => void;
  check?: Check;
  setCheck: (value?: Check) => void;
  busy: boolean;
  working: (value: boolean) => void;
}) {
  const { name, configured, verified } = service;
  const [values, setValues] = useState<Selection>(empty);
  const [error, warn] = useState('');
  const [saved, confirm] = useState(false);
  const [sharing, allow] = useState(false);
  const options = check?.options;
  const prefix = name.toUpperCase();
  async function run(save: boolean) {
    working(true);
    warn('');
    confirm(false);
    try {
      if (save && check) {
        const result = await request<SetupStatus>('setup/save', session, {
          source: name,
          revision: String(check.revision),
          check: check.check,
          ...values,
        });
        setCheck(undefined);
        onSave(result);
        confirm(true);
      } else {
        setCheck(undefined);
        allow(false);
        const result = await request<Check>('setup/check', session, {
          source: name,
        });
        if (result.revision !== revision)
          throw Error('Another administrator changed setup. Reload this page.');
        const settings = verified?.selection ?? empty;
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
            : { ...empty, library: match(data.libraries, settings.library) },
        );
        setCheck(result);
      }
    } catch (e) {
      warn(e instanceof Error ? e.message : 'Could not check this service.');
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
        change={(value) => {
          setValues({ ...values, [key]: value });
          allow(false);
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
          <span className={verified ? 'verified' : ''}>
            {status(service)}
            {verified ? ' · ' + verified.version : ''}
          </span>
        </div>
        {configured && (
          <Button
            busy={busy && !check}
            disabled={busy}
            onClick={() => void run(false)}
          >
            <ArrowPathIcon />
            {check ? 'Test again' : 'Test connection'}
          </Button>
        )}
      </div>
      <p>{description[name]}</p>
      {verified && (
        <div className="saved-settings">
          <CheckCircleIcon />
          <div>
            <strong>{verified.summary}</strong>
            <p>Last saved {new Date(verified.checked).toLocaleString()}</p>
          </div>
        </div>
      )}
      {configured ? (
        <p className="credential">
          <LockClosedIcon />
          Credential on server
        </p>
      ) : (
        <div className="preparation">
          <strong>Connect on the server</strong>
          <p>
            Set {prefix}_URL to the approved private address and {prefix}
            _KEY_FILE to an owner-only credential file. Restart Lidseerr and
            reload this page to test.
          </p>
          <code>
            {prefix}_URL=https://192.168.1.10:
            {
              { Plex: 32400, Jellyfin: 8920, Navidrome: 4533, Lidarr: 8686 }[
                name
              ]
            }
            {'\n'}
            {prefix}_KEY_FILE=/srv/lidseerr/private/{name.toLowerCase()}
          </code>
          <p>Example values only. Keep secrets out of the browser.</p>
        </div>
      )}
      {error && <Alert>{error}</Alert>}
      {options && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void run(true);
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
              {field('library', 'Music library', options.libraries)}
              <label className="confirm-sharing">
                <input
                  type="checkbox"
                  required
                  checked={sharing}
                  onChange={(e) => allow(e.target.checked)}
                />
                Share this music with every signed-in Lidseerr user.
              </label>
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
                  : !sharing || !values.library)
              }
            >
              {busy ? 'Saving…' : 'Save ' + name}
            </Button>
            <Button disabled={busy} onClick={() => setCheck(undefined)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
      {saved && (
        <p role="status" className="verified">
          {name} settings saved.
        </p>
      )}
    </article>
  );
}

export function Setup({
  initialSource,
  session,
  done,
}: {
  session: Session;
  done: (invite: boolean) => void;
  initialSource?: Source;
}) {
  const [check, setCheck] = useState<Check>();
  const [state, set] = useState<SetupStatus>();
  const [step, go] = useState(
    initialSource && initialSource !== 'Lidarr' ? 1 : 0,
  );
  const [busy, working] = useState(false);
  const [error, warn] = useState('');
  const [selected, choose] = useState<Source>('Plex');
  function load() {
    warn('');
    void request<SetupStatus>('setup', session)
      .then((result) => {
        set(result);
        choose(
          (initialSource !== 'Lidarr' ? initialSource : undefined) ??
            result.services.find((s) => s.name !== 'Lidarr' && s.configured)
              ?.name ??
            'Plex',
        );
      })
      .catch(() => warn('Setup is unavailable.'));
  }
  useEffect(load, [session, initialSource]);
  async function finish(invite: boolean) {
    if (!state) return;
    working(true);
    warn('');
    try {
      if (!state.complete)
        await request('setup/finish', session, {
          revision: String(state.revision),
        });
      done(invite);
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
  const service = state?.services.find(
    (s) => s.name === (step === 0 ? 'Lidarr' : selected),
  );
  return (
    <div className="setup">
      <h1>Setup</h1>
      <p>
        Connect your music services. You can skip a service and return here
        later.
      </p>
      <div className="setup-steps">
        {steps.map((label, i) => (
          <Button
            key={label}
            aria-current={step === i ? 'step' : undefined}
            disabled={busy || !!check}
            onClick={() => navigate(i)}
          >
            <span>{i + 1}</span>
            {label}
          </Button>
        ))}
      </div>
      {error && (
        <Alert>
          {error} <Button onClick={load}>Reload setup</Button>
        </Alert>
      )}
      {!state && !error && <LoadingSpinner label="Loading settings…" />}
      {state && (
        <>
          {step === 1 && (
            <div className="provider-list">
              {state.services.slice(1).map((s) => (
                <Button
                  key={s.name}
                  disabled={busy || !!check}
                  aria-pressed={selected === s.name}
                  onClick={() => choose(s.name)}
                >
                  <strong>{s.name}</strong>
                  <small>{status(s)}</small>
                </Button>
              ))}
            </div>
          )}
          {step !== 2 && service && (
            <Service
              key={service.name}
              service={service}
              session={session}
              busy={busy}
              check={check}
              setCheck={setCheck}
              working={working}
              revision={state.revision}
              onSave={set}
            />
          )}
          {step === 2 && (
            <article className="setup-summary">
              <h2>Review connections</h2>
              <p>
                Only saved changes apply. Active libraries are shared with all
                signed-in users.
              </p>
              {state.services.map((s) => (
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
                  {s.verified && <CheckCircleIcon className="verified" />}
                  <ChevronRightIcon />
                </Button>
              ))}
              <p>
                Invite listeners from People. Each invitation works once and
                expires in 24 hours.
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
                Continue
                <ChevronRightIcon />
              </Button>
            ) : (
              <>
                <Button
                  disabled={busy || !!check}
                  onClick={() => void finish(true)}
                >
                  <UserPlusIcon />
                  {state.complete ? 'Go to People' : 'Finish and open People'}
                </Button>
                <Button
                  className="primary"
                  disabled={busy || !!check}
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
