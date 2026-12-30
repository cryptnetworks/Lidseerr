import { translate as t } from './locale.mts';
import { MailSettings, PersonalAlerts } from './MemberMail.tsx';
import { useState } from 'react';
import {
  ArrowPathIcon,
  BellIcon,
  CheckIcon,
} from '@heroicons/react/24/outline';
import type {
  Inbox,
  NotificationSettings,
  Session,
} from '../shared/contracts.mts';
import { request } from './api.mts';
import { Button, ImportStatus, Timestamp } from './components/Controls.tsx';
import { usePanel } from './Panel.tsx';

export function useInbox(session: Session) {
  return usePanel<Inbox>(session, 'notifications', { poll: true });
}
type Props = { session: Session; inbox: ReturnType<typeof useInbox> };

function labels() {
  return {
    approved: t('Request approved'),
    declined: t('Request declined'),
    hold: <ImportStatus state="hold" />,
    finished: t('Album imported'),
    recovered: <ImportStatus state="imported" />,
  };
}

function Messages({ session, inbox }: Props) {
  const { data, change, busy, error, feedback, reload } = inbox;
  const status = labels();
  const mark = (id: string) =>
    void change(
      () => request<Inbox>('notifications/read', session, { id }),
      id === 'all'
        ? t('All notifications marked as read.')
        : t('Notification marked as read.'),
    );
  return (
    <>
      {feedback}
      {data && !error && (
        <>
          <div className="request-summary">
            <div>
              <p>
                {data.unread} {t('unread')}
              </p>
              <p>{t('Latest 100 updates for requests you made or follow.')}</p>
            </div>
            {!!data.unread && (
              <Button
                className="primary"
                disabled={busy}
                onClick={() => mark('all')}
              >
                <CheckIcon />
                {t('Mark all as read')}
              </Button>
            )}
            <Button disabled={busy} onClick={reload}>
              <ArrowPathIcon />
              {t('Refresh')}
            </Button>
          </div>
          {!data.items.length ? (
            <article className="empty">
              <BellIcon />
              <h2>{t('No notifications yet')}</h2>
              <p>{t('Decisions and import updates will appear here.')}</p>
            </article>
          ) : (
            <ol className="inbox-list" aria-label={t('Request notifications')}>
              {data.items.map((item) => (
                <li key={item.id} className={item.read ? '' : 'unread'}>
                  <div>
                    <p>
                      {!item.read && <small>{t('New')} · </small>}
                      {status[item.event]}
                    </p>
                    <h2>{item.title}</h2>
                    <p>{item.artist}</p>
                    <Timestamp value={item.time} />{' '}
                    <Button
                      disabled={busy}
                      onClick={() =>
                        void change(async () => {
                          const { requestId } = await request<{
                            requestId: number;
                          }>('notifications/open', session, {
                            id: String(item.id),
                          });
                          location.hash = '#requests/mine/' + requestId;
                          return data;
                        })
                      }
                    >
                      {t('View request')}
                    </Button>
                  </div>
                  {!item.read && (
                    <Button
                      disabled={busy}
                      aria-label={t('Mark as read') + ' · ' + item.title}
                      onClick={() => mark(String(item.id))}
                    >
                      {t('Mark as read')}
                    </Button>
                  )}
                </li>
              ))}
            </ol>
          )}
        </>
      )}
    </>
  );
}

function Settings({ session }: { session: Session }) {
  const path = 'notifications/settings';
  const { data, feedback, error, busy, change } =
    usePanel<NotificationSettings>(session, path);
  return (
    <>
      {feedback}
      {data && !error && (
        <article>
          <h2>{t('Import alerts')}</h2>
          <p>
            Delay notifications until a matching issue persists for the selected
            time. This delay applies to the in-app inbox and every channel
            subscribed to import holds.
          </p>
          <p className="hint">
            Changes require signing in within the last five minutes.
          </p>
          <form
            className="notification-settings"
            onSubmit={(event) => {
              event.preventDefault();
              const values = new FormData(event.currentTarget);
              const enabled = values.get('enabled') === '1' ? '1' : '0';
              if (
                enabled === '1' &&
                !data.enabled &&
                !confirm(
                  'Send import alerts to the configured private Discord staff channel?',
                )
              )
                return;
              if (
                enabled === '0' &&
                data.enabled &&
                !confirm('Disable Discord alerts and cancel queued messages?')
              )
                return;
              void change(
                () =>
                  request<NotificationSettings>(path, session, {
                    enabled,
                    grace: String(values.get('grace')),
                  }),
                'Notification settings saved.',
              );
            }}
          >
            <fieldset disabled={busy}>
              <label>
                {t('Hold delay in minutes')}
                <input
                  type="number"
                  min={0}
                  max={1440}
                  step={1}
                  required
                  name="grace"
                  defaultValue={data.grace}
                />
              </label>
              {data.configured && (
                <>
                  {' '}
                  <label>
                    Operator-managed Discord alerts
                    <select
                      name="enabled"
                      defaultValue={data.enabled ? '1' : '0'}
                      disabled={!data.configured}
                    >
                      <option value="0">{t('Disabled')}</option>
                      <option value="1">{t('Enabled')}</option>
                    </select>
                  </label>
                  <p>
                    The server webhook sends hold and recovery alerts
                    separately. Enabling the same destination under Discord can
                    cause duplicate messages.
                  </p>
                </>
              )}
              <Button type="submit" className="primary">
                {t('Save notification settings')}
              </Button>
            </fieldset>
          </form>
          {data.configured && (
            <>
              <h3>Operator-managed Discord delivery</h3>
              <dl className="hold-evidence">
                <div>
                  <dt>{t('Queued')}</dt>
                  <dd>{data.queued}</dd>
                </div>
                <div>
                  <dt>{t('Failed')}</dt>
                  <dd>{data.failed}</dd>
                </div>
                <div>
                  <dt>{t('Delivery uncertain')}</dt>
                  <dd>{data.uncertain}</dd>
                </div>
              </dl>
            </>
          )}
          {(data.failed > 0 || data.uncertain > 0) && (
            <p className="request-paused">
              Check the Discord channel and webhook settings. Delivery errors
              never restart album searches.
            </p>
          )}
        </article>
      )}
      <MailSettings session={session} />
    </>
  );
}

export function Notifications({ session, inbox }: Props) {
  const [view, edit] = useState(
    location.hash === '#notifications/personal' ? 'personal' : 'inbox',
  );
  const admin = session.user.role === 'admin';
  return (
    <div className="request-page">
      <h1>{t('Notifications')}</h1>
      <div className="tabs" role="group" aria-label={t('Notification views')}>
        <Button aria-pressed={view === 'inbox'} onClick={() => edit('inbox')}>
          {t('Inbox')}
        </Button>
        <Button
          aria-pressed={view === 'personal'}
          onClick={() => edit('personal')}
        >
          {t('Personal alerts')}
        </Button>
        {admin && (
          <Button aria-pressed={view === 'admin'} onClick={() => edit('admin')}>
            {t('Alert settings')}
          </Button>
        )}
      </div>
      {view === 'personal' ? (
        <PersonalAlerts session={session} />
      ) : admin && view === 'admin' ? (
        <Settings session={session} />
      ) : (
        <Messages session={session} inbox={inbox} />
      )}
    </div>
  );
}
export { Settings as AlertSettings };
