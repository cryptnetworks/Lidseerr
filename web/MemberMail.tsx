import { translate as t } from './locale.mts';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowPathIcon,
  EnvelopeIcon,
  DevicePhoneMobileIcon,
} from '@heroicons/react/24/outline';
import {
  personalEvents,
  type MailConfig,
  type Personal,
  type MemberEvent,
} from '../shared/member-mail.mts';
import type { Session } from '../shared/contracts.mts';
import { Alert, Button, Timestamp } from './components/Controls.tsx';
import { request } from './api.mts';
import { usePanel } from './Panel.tsx';
import { subscribeBrowser, supportsPush } from './Push.tsx';
import './member-mail.css';
const path = 'member-mail';
type Props = { session: Session };

function values(event: FormEvent<HTMLFormElement>) {
  event.preventDefault();
  event.stopPropagation();
  return new FormData(event.currentTarget);
}
function useAvailable() {
  const [state, set] = useState<{ enabled: boolean; help: string }>();
  useEffect(() => {
    let mounted = true;
    void request<{ enabled: boolean; help: string }>(path + '/available')
      .then((value) => {
        if (mounted) set(value);
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, []);
  return state;
}
function Email() {
  return (
    <label>
      {t('Email address')}
      <input
        type="email"
        name="email"
        required
        maxLength={254}
        autoComplete="email"
        dir="ltr"
      />
    </label>
  );
}

// The reset secret arrives only as a fragment and is never sent in a GET.
// Discard the browser history entry before accepting password input.
function recoveryCode() {
  const code = location.hash.match(/^#recover\/([\w-]{43})$/)?.[1];
  if (code) history.replaceState(null, '', location.pathname);
  return code;
}
export function Recovery() {
  const state = useAvailable();
  const [code, setCode] = useState(recoveryCode);
  const modal = useRef<HTMLDialogElement>(null);
  const [busy, sending] = useState(false),
    [error, fail] = useState(''),
    [message, note] = useState('');
  useEffect(() => {
    if (code && state?.enabled && !modal.current?.open)
      modal.current?.showModal();
  }, [code, state]);
  if (!state?.enabled) return null;
  const close = () => {
    modal.current?.close();
    setCode(undefined);
    note('');
    fail('');
  };
  return (
    <>
      <Button
        className="password-help"
        onClick={() => modal.current?.showModal()}
      >
        Forgot password?
      </Button>
      {createPortal(
        <dialog
          className="mail-dialog"
          aria-labelledby="recovery-title"
          ref={modal}
          onCancel={close}
        >
          <h2 id="recovery-title">
            {code ? 'Choose a new password' : 'Reset your password'}
          </h2>
          {error && <Alert>{error}</Alert>}
          {message ? (
            <p role="status">{message}</p>
          ) : (
            <>
              <p>
                {code
                  ? 'Changing your password will sign you out on every device.'
                  : 'Use the address you verified for account recovery. Administrators use offline recovery.'}
              </p>
              <form
                onSubmit={async (event) => {
                  const form = event.currentTarget;
                  const data = values(event);
                  sending(true);
                  fail('');
                  try {
                    if (code) {
                      const password = String(data.get('password'));
                      if (password !== data.get('confirm'))
                        throw Error('Passwords must match.');
                      await request(path + '/reset', undefined, {
                        code,
                        password,
                      });
                      note('Password changed. Sign in with your new password.');
                    } else {
                      await request(path + '/forgot', undefined, {
                        email: String(data.get('email')),
                      });
                      note(
                        'If recovery is enabled for this address, a link will arrive shortly. It expires in 15 minutes.',
                      );
                    }
                  } catch (err) {
                    fail(
                      err instanceof Error ? err.message : 'Please try again.',
                    );
                  } finally {
                    form.reset();
                    sending(false);
                  }
                }}
              >
                {code ? (
                  <>
                    <label>
                      New password
                      <input
                        type="password"
                        name="password"
                        autoComplete="new-password"
                        required
                        minLength={15}
                        maxLength={256}
                      />
                    </label>
                    <label>
                      Confirm new password
                      <input
                        type="password"
                        name="confirm"
                        autoComplete="new-password"
                        required
                        minLength={15}
                        maxLength={256}
                      />
                    </label>
                    <small>Use at least 15 characters.</small>
                  </>
                ) : (
                  <Email />
                )}
                <Button type="submit" className="primary" busy={busy}>
                  {code ? 'Reset password' : 'Send reset link'}
                </Button>
              </form>
            </>
          )}
          <footer>
            {state.help && (
              <a href={state.help} rel="noopener noreferrer" target="_blank">
                Help at {new URL(state.help).hostname}
              </a>
            )}
            <Button onClick={close} disabled={busy}>
              Back to sign in
            </Button>
          </footer>
        </dialog>,
        document.body,
      )}
    </>
  );
}

export function InviteByEmail({
  session,
  refreshed,
}: Props & { refreshed?: () => void }) {
  const state = useAvailable();
  const [busy, sending] = useState(false),
    [message, note] = useState('');
  if (!state?.enabled) return null;
  return (
    <article className="member-mail">
      <h2>{t('Invite by email')}</h2>
      <p>Send a single-use invitation code. It expires after 24 hours.</p>
      <form
        onSubmit={async (event) => {
          const form = event.currentTarget,
            data = values(event);
          sending(true);
          note('');
          try {
            await request(path + '/invite', session, {
              email: String(data.get('email')),
            });
            note('Invitation sent.');
            refreshed?.();
          } catch (err) {
            note(err instanceof Error ? err.message : 'Please try again.');
          } finally {
            form.reset();
            sending(false);
          }
        }}
      >
        <Email />
        <Button type="submit" busy={busy}>
          <EnvelopeIcon />
          {t('Send invitation')}
        </Button>
      </form>
      {message && <p role="status">{message}</p>}
    </article>
  );
}

export function MailSettings({ session }: Props) {
  const route = path + '/settings';
  const { data, error, busy, feedback, change } = usePanel<MailConfig>(
    session,
    route,
  );
  return (
    <article className="member-mail">
      <h2>{t('Account email')}</h2>
      {feedback}
      {data &&
        !error &&
        (data.available ? (
          <>
            <p>
              The Email channel will send verification codes, invitations,
              password resets and personal alerts directly to members. Changes
              to the Email channel turn this off.
            </p>
            <form
              key={data.revision}
              onSubmit={(event) => {
                const form = values(event);
                void change(
                  () =>
                    request<MailConfig>(route, session, {
                      enabled: form.has('enabled') ? '1' : '0',
                      help: String(form.get('help')),
                      revision: String(data.revision),
                    }),
                  'Account email settings saved.',
                );
              }}
            >
              <label className="mail-toggle">
                <input
                  type="checkbox"
                  name="enabled"
                  defaultChecked={data.enabled}
                />
                {t('Allow account email')}
              </label>
              <label>
                Password help page (optional)
                <input
                  type="url"
                  name="help"
                  dir="ltr"
                  defaultValue={data.help}
                  placeholder="https://help.example.org/password"
                  maxLength={300}
                />
              </label>
              <small>
                Use a public HTTPS page without parameters. Anyone can see this
                link from sign-in. Saving invalidates pending verification codes
                and reset links.
              </small>
              <Button type="submit" disabled={busy} className="primary">
                {t('Save account email')}
              </Button>
            </form>
          </>
        ) : (
          <p>
            Configure and enable the Email channel and run Lidseerr over HTTPS
            to offer email verification, invitations and password recovery.
          </p>
        ))}
    </article>
  );
}

function usePersonal(session: Session) {
  const panel = usePanel<Personal>(session, path);
  const submit = (
    name: string,
    body: Record<string, string>,
    success: string,
  ) =>
    panel.change(
      () => request<Personal>(path + '/' + name, session, body),
      success,
    );
  return { ...panel, submit };
}

export function MailAccount({ session }: Props) {
  const { data, busy, error, feedback, submit } = usePersonal(session);
  if (data && !data.available && !data.verified) return null;
  return (
    <article className="member-mail">
      <h2>{t('Email & recovery')}</h2>
      {feedback}
      {data && !error && (
        <>
          <p>
            {data.verified
              ? 'Email verified. Your address stays private.'
              : 'Verify your email to receive personal alerts.'}{' '}
            Changes require signing in within the last five minutes.
          </p>
          {data.available ? (
            <form
              onSubmit={(event) => {
                const form = event.currentTarget,
                  fields = values(event);
                const email = String(fields.get('email'));
                if (data.pending) {
                  const code = String(fields.get('code'));
                  form.reset();
                  void submit(
                    'confirm',
                    { email, code },
                    'Email verified. Your recovery and email alerts are off until you enable them.',
                  );
                } else
                  void submit(
                    'verify',
                    { email },
                    'Enter the code from your email within 15 minutes.',
                  );
              }}
            >
              <Email />
              {data.pending && (
                <label>
                  {t('Verification code')}
                  <input
                    name="code"
                    type="password"
                    autoComplete="one-time-code"
                    dir="ltr"
                    maxLength={64}
                    required
                  />
                </label>
              )}
              <Button type="submit" disabled={busy} className="primary">
                {data.pending
                  ? t('Verify email')
                  : data.verified
                    ? t('Send code to a new address')
                    : t('Send verification code')}
              </Button>
            </form>
          ) : (
            <p>Account email is paused on this server.</p>
          )}
          {data.verified && (
            <>
              {session.user.role === 'admin' ? (
                <p>Administrator recovery stays offline.</p>
              ) : (
                <label className="mail-toggle">
                  <input
                    type="checkbox"
                    key={String(data.recovery)}
                    defaultChecked={data.recovery}
                    disabled={busy || (!data.recovery && !data.available)}
                    onChange={(event) =>
                      void submit(
                        'recovery',
                        { enabled: event.target.checked ? '1' : '0' },
                        'Recovery preference saved.',
                      )
                    }
                  />
                  {t('Allow password resets by email')}
                </label>
              )}
              <a href="#notifications/personal">
                {t('Manage personal alerts')}
              </a>
              <div>
                <Button
                  disabled={busy}
                  onClick={() => {
                    if (
                      confirm(
                        'Remove your address and disable email alerts and recovery?',
                      )
                    )
                      void submit('remove', {}, 'Verified address removed.');
                  }}
                >
                  {t('Remove email')}
                </Button>
              </div>
            </>
          )}
        </>
      )}
    </article>
  );
}

export function PersonalAlerts({ session }: Props) {
  const { data, busy, error, feedback, submit, reload, change } =
    usePersonal(session);
  if (!data || error) return feedback;
  const test = (id: number) =>
    void submit(
      'test',
      { id: String(id) },
      'Test queued. Refresh delivery history to see the result.',
    );
  return (
    <div className="member-mail">
      {feedback}
      <article>
        <h2>{t('Personal alerts')}</h2>
        <p>
          {t(
            'Choose which updates to send to your devices and verified email. The inbox keeps working independently.',
          )}
        </p>
        <form
          key={data.revision}
          onSubmit={(event) => {
            const form = values(event);
            void submit(
              'preferences',
              {
                events: JSON.stringify(form.getAll('event')),
                email: form.has('email') ? '1' : '0',
                details: form.has('details') ? '1' : '0',
                revision: String(data.revision),
              },
              t('Personal alerts saved.'),
            );
          }}
        >
          <fieldset disabled={busy}>
            <legend>{t('Events')}</legend>
            {(Object.keys(personalEvents) as MemberEvent[]).map((event) => (
              <label className="mail-toggle" key={event}>
                <input
                  type="checkbox"
                  name="event"
                  value={event}
                  defaultChecked={data.events.includes(event)}
                />
                {t(personalEvents[event])}
              </label>
            ))}
          </fieldset>
          <label className="mail-toggle">
            <input
              type="checkbox"
              name="details"
              defaultChecked={data.details}
            />
            {t('Include event type in alerts')}
          </label>
          <small>
            {t(
              'By default alerts say you have an update. Titles, notes and names stay in Lidseerr.',
            )}
          </small>
          {data.available &&
            (data.verified ? (
              <label className="mail-toggle">
                <input
                  type="checkbox"
                  name="email"
                  defaultChecked={data.email}
                />
                {t('Send to my verified email')}
              </label>
            ) : (
              <a href="#my-account">
                {t('Verify an email address in My account')}
              </a>
            ))}
          <div className="row">
            <Button className="primary" type="submit" disabled={busy}>
              {t('Save personal alerts')}
            </Button>
            {data.available && data.verified && (
              <Button disabled={busy} onClick={() => test(0)}>
                {t('Test email')}
              </Button>
            )}
          </div>
        </form>
      </article>
      <article>
        <h2>{t('Browser notifications')}</h2>
        <p>
          {t(
            'Register up to five private devices. Alerts may appear on the lock screen after signing out.',
          )}
        </p>
        {data.devices.map((d) => (
          <div className="event" key={d.id}>
            <DevicePhoneMobileIcon />
            <strong>{d.name}</strong>
            {d.active ? (
              <Button disabled={busy} onClick={() => test(d.id)}>
                {t('Test')}
              </Button>
            ) : (
              <span>{t('Inactive')}</span>
            )}
            <Button
              disabled={busy}
              onClick={() =>
                void submit(
                  'unsubscribe',
                  { id: String(d.id) },
                  'Device removed.',
                )
              }
            >
              {t('Unsubscribe')}
            </Button>
          </div>
        ))}
        {data.push && supportsPush() ? (
          <form
            onSubmit={(event) => {
              const form = event.currentTarget,
                name = String(values(event).get('name'));
              void change(async () => {
                const next = await subscribeBrowser<Personal>(session, path, {
                  name,
                });
                form.reset();
                return next;
              }, 'This device is subscribed.');
            }}
          >
            <label>
              {t('Device name')}
              <input
                name="name"
                placeholder={t('My phone')}
                maxLength={36}
                required
              />
            </label>
            <Button type="submit" disabled={busy}>
              {t('Subscribe this device')}
            </Button>
          </form>
        ) : (
          <p>{t('Push requires HTTPS and a supported browser.')}</p>
        )}
      </article>
      <article>
        <div className="row">
          <h2>{t('Delivery history')}</h2>
          <Button disabled={busy} onClick={reload}>
            <ArrowPathIcon />
            {t('Refresh')}
          </Button>
        </div>
        {!data.history.length && (
          <p>{t('Your last 50 delivery attempts will appear here.')}</p>
        )}
        {data.history.map((entry) => (
          <div className="event" key={entry.id}>
            <strong>{t(entry.channel)}</strong>
            <span>
              {t(entry.event === 'test' ? 'Test' : personalEvents[entry.event])}
            </span>
            <span>
              {t(entry.state)} · {entry.attempts}{' '}
              {entry.attempts === 1 ? t('attempt') : t('attempts')}
            </span>
            <Timestamp value={entry.time} />
          </div>
        ))}
      </article>
    </div>
  );
}
