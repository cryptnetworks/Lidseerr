import { useState } from 'react';
import {
  ArrowPathIcon,
  ArrowUpTrayIcon,
  BellAlertIcon,
  BoltIcon,
  ChatBubbleLeftRightIcon,
  CloudIcon,
  DevicePhoneMobileIcon,
  EnvelopeIcon,
  HashtagIcon,
  LockClosedIcon,
  PaperAirplaneIcon,
  RadioIcon,
} from '@heroicons/react/24/outline';
import {
  channelEvents,
  channelFields,
  type ChannelEvent,
  type ChannelField,
  type ChannelState,
  type Provider,
} from '../shared/channels.mts';
import type { Session } from '../shared/contracts.mts';
import { request } from './api.mts';
import { Button } from './components/Controls.tsx';
import { usePanel } from './Panel.tsx';
import { Push } from './Push.tsx';
import './channels.css';

type Channel = ChannelState['channels'][number];
const icons = {
  Email: EnvelopeIcon,
  Discord: ChatBubbleLeftRightIcon,
  Slack: HashtagIcon,
  Telegram: PaperAirplaneIcon,
  Pushbullet: ArrowUpTrayIcon,
  Pushover: DevicePhoneMobileIcon,
  Gotify: BellAlertIcon,
  ntfy: RadioIcon,
  Webhook: BoltIcon,
  'Web Push': CloudIcon,
};
const descriptions: Record<Provider, string> = {
  Email:
    'Use a public SMTP hostname and one staff mailbox. Choose STARTTLS on port 587 or 2525, or TLS on 465. Enter both login fields or leave both blank.',
  Discord:
    'Use a private channel webhook. Role mentions need a role ID. Check the separate Discord staff alerts to avoid duplicates.',
  Slack: 'Use an incoming webhook for a private staff channel.',
  Telegram:
    'Add your bot to a private chat. Enter a thread ID to post to a specific topic.',
  Pushbullet:
    'Send to the account linked to your token or specify a private channel tag.',
  Pushover:
    'Send to a staff member using your application token and their user token.',
  Gotify:
    'Enter the public HTTPS address of your Gotify server and a dedicated application token.',
  ntfy: 'Choose a private topic on a public HTTPS server. Use either a bearer token or a username and password.',
  Webhook:
    'Post to a public HTTPS endpoint. Leave the payload blank for the default message or enter a JSON object.',
  'Web Push':
    'All subscribed administrators receive these updates. Save this channel, then subscribe one browser per administrator.',
};
const labels: Record<ChannelEvent, string> = {
  approved: 'Request approved',
  declined: 'Request declined',
  hold: 'Import needs review',
  finished: 'Album imported',
  recovered: 'Import recovered',
};

function Field({
  field,
  provider,
}: {
  field: ChannelField;
  provider: Provider;
}) {
  const { name, label, initial, type, optional, options } = field;
  if (type === 'checkbox')
    return (
      <label className="channel-toggle">
        <input type="checkbox" name={name} defaultChecked={initial === '1'} />
        {label}
      </label>
    );
  const props = { name, defaultValue: initial, required: !optional };
  const range =
    name === 'priority'
      ? provider === 'ntfy'
        ? { min: 1, max: 5 }
        : { min: 0, max: 10 }
      : name === 'smtpPort'
        ? { min: 1, max: 65535 }
        : {};
  return (
    <label className="channel-field">
      <span>
        {label}
        {optional && <small>Optional</small>}
      </span>
      {options ? (
        <select {...props}>
          {options.map((option) => (
            <option key={option}>{option}</option>
          ))}
        </select>
      ) : type === 'textarea' ? (
        <textarea
          {...props}
          rows={4}
          spellCheck={false}
          maxLength={1024}
          placeholder={'{"event":"{{event}}","message":"{{message}}"}'}
        />
      ) : (
        <input
          {...props}
          type={
            type ?? (name === 'url' || name === 'botAvatarUrl' ? 'url' : 'text')
          }
          autoComplete="off"
          spellCheck={false}
          autoCapitalize="none"
          maxLength={['senderName', 'botUsername'].includes(name) ? 80 : 1024}
          {...range}
        />
      )}
    </label>
  );
}

// Credentials live only in the active form. An empty object keeps the
// previously saved destination without ever sending its values to the browser.
function settings(form: HTMLFormElement, fields: ChannelField[]) {
  const values = new FormData(form);
  const result: Record<string, string> = {};
  for (const { name, type } of fields)
    result[name] =
      type === 'checkbox'
        ? values.has(name)
          ? '1'
          : '0'
        : String(values.get(name) ?? '');
  return result;
}

function validate(provider: Provider, values: Record<string, string>) {
  const encoder = new TextEncoder();
  for (const field of channelFields[provider])
    if (encoder.encode(values[field.name]).length > 1024)
      return field.label + ' exceeds the 1,024-byte limit.';
  if (encoder.encode(JSON.stringify(values)).length > 8192)
    return 'Reduce the combined size of the settings to 8 KB.';
  if (
    [values.url, values.webhookUrl, values.botAvatarUrl].some(
      (url) => url && !url.startsWith('https://'),
    )
  )
    return 'Use HTTPS for all destination and avatar URLs.';
  if (provider === 'Email') {
    if (
      values.encryption === 'TLS'
        ? values.smtpPort !== '465'
        : !['587', '2525'].includes(values.smtpPort)
    )
      return 'Choose TLS for port 465 or STARTTLS for port 587 or 2525.';
    if (!!values.authUser !== !!values.authPass)
      return 'Enter both the SMTP username and password or clear both.';
  }
  if (values.enableMentions === '1' && !values.webhookRoleId)
    return 'Enter the role ID to mention or turn off role mentions.';
  if (
    provider === 'ntfy' &&
    (!!values.username !== !!values.password ||
      (values.username && values.token))
  )
    return 'Use a bearer token or a complete username and password pair.';
  if (values.payload) {
    if (
      values.payload
        .replaceAll('{{event}}', '')
        .replaceAll('{{message}}', '')
        .includes('{{')
    )
      return 'Only {{event}} and {{message}} are supported in the payload.';
    try {
      const payload = JSON.parse(values.payload);
      if (payload && typeof payload === 'object' && !Array.isArray(payload))
        return;
    } catch {
      // Parser errors can contain fragments of private input.
    }
    return 'Enter a valid JSON object or leave the payload blank.';
  }
}

function Editor({
  session,
  channel,
  panel,
}: {
  session: Session;
  channel: Channel;
  panel: ReturnType<typeof usePanel<ChannelState>>;
}) {
  const { provider, configured } = channel;
  const { busy, change } = panel;
  const [replace, edit] = useState(false);
  const [enabled, enable] = useState(channel.enabled);
  const [events, select] = useState(channel.events);
  const [error, warn] = useState('');
  const fields = channelFields[provider];
  const entering = !configured || replace;
  const dirty =
    entering ||
    enabled !== channel.enabled ||
    channelEvents.some(
      (event) => channel.events.includes(event) !== events.includes(event),
    );
  const target = { provider, revision: String(channel.revision) };
  const push = provider === 'Web Push';

  function save(form: HTMLFormElement) {
    if (busy || !dirty) return;
    if (enabled && !events.length)
      return warn('Choose at least one notification type to enable alerts.');
    const values = entering ? settings(form, fields) : {};
    const problem = entering && validate(provider, values);
    if (problem) return warn(problem);
    if (
      channel.queued &&
      !confirm(
        'Saving cancels pending ' + provider + ' deliveries. Save changes?',
      )
    )
      return;
    form.reset();
    void change(
      () =>
        request<ChannelState>('channels/save', session, {
          ...target,
          enabled: enabled ? '1' : '0',
          settings: JSON.stringify(values),
          events: JSON.stringify(events),
        }),
      provider + ' notifications saved.',
    );
  }

  function test() {
    const recipient = push
      ? 'all subscribed administrators’ browsers'
      : 'the saved ' + provider + ' destination';
    if (
      busy ||
      dirty ||
      !confirm('Send a real test notification to ' + recipient + ' now?')
    )
      return;
    void change(
      () => request<ChannelState>('channels/test', session, target),
      provider + ' test sent.',
    );
  }

  return (
    <>
      <div className="channel-heading">
        <h3>{provider}</h3>
        <span className={channel.enabled ? 'channel-live' : ''}>
          {channel.enabled
            ? 'Enabled'
            : configured
              ? 'Saved · Disabled'
              : 'Not configured'}
        </span>
      </div>
      <p>{descriptions[provider]}</p>
      <form
        autoComplete="off"
        onChange={() => warn('')}
        onSubmit={(event) => {
          event.preventDefault();
          save(event.currentTarget);
        }}
      >
        <fieldset disabled={busy}>
          <label className="channel-toggle">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(event) => enable(event.target.checked)}
            />
            Enable {provider} notifications
          </label>
          {configured && !push && (
            <div className="channel-saved">
              <LockClosedIcon />
              <p>
                {replace
                  ? 'Enter all settings again. Saving replaces the entire destination.'
                  : 'Saved credentials stay hidden. You can change notification types separately.'}
              </p>
              <Button
                onClick={() => {
                  edit(!replace);
                  warn('');
                }}
              >
                {replace ? 'Cancel replacement' : 'Replace destination'}
              </Button>
            </div>
          )}
          {entering &&
            fields.map((field) => (
              <Field key={field.name} provider={provider} field={field} />
            ))}
          <fieldset className="channel-events">
            <legend>Notification types</legend>
            {channelEvents.map((event) => (
              <label className="channel-toggle" key={event}>
                <input
                  type="checkbox"
                  checked={events.includes(event)}
                  onChange={(e) =>
                    select(
                      e.target.checked
                        ? [...events, event]
                        : events.filter((item) => item !== event),
                    )
                  }
                />
                {labels[event]}
              </label>
            ))}
          </fieldset>
          <p className="hint">
            Save before testing. A test sends a real notification even when this
            channel is disabled. Both actions require signing in within the last
            five minutes.
          </p>
          {error && <p role="alert">{error}</p>}
          <div className="channel-actions">
            {configured && (
              <Button disabled={dirty} onClick={test}>
                <PaperAirplaneIcon />
                Test notification
              </Button>
            )}
            <Button type="submit" className="primary" disabled={!dirty}>
              Save changes
            </Button>
          </div>
        </fieldset>
      </form>
      {configured && (
        <dl className="hold-evidence">
          <div>
            <dt>Sent</dt>
            <dd>{channel.sent}</dd>
          </div>
          <div>
            <dt>Queued</dt>
            <dd>{channel.queued}</dd>
          </div>
          <div>
            <dt>Failed</dt>
            <dd>{channel.failed}</dd>
          </div>
          <div>
            <dt>Delivery uncertain</dt>
            <dd>{channel.uncertain}</dd>
          </div>
        </dl>
      )}
      {push && configured && <Push session={session} />}
    </>
  );
}

export function Channels({ session }: { session: Session }) {
  const panel = usePanel<ChannelState>(session, 'channels');
  const { busy, data, feedback, error, reload } = panel;
  const [provider, choose] = useState<Provider>('Email');
  const current = data?.channels.find((item) => item.provider === provider);
  return (
    <article className="channels">
      <div className="channel-heading">
        <h2>Notification agents</h2>
        {data && !error && (
          <Button disabled={busy} onClick={reload}>
            <ArrowPathIcon />
            Refresh
          </Button>
        )}
      </div>
      <p>
        Use private staff destinations. Everyone with access can see request and
        import updates. Messages omit listener names, artists and albums.
      </p>
      {data && !error && current && (
        <>
          <div
            className="channel-picker"
            role="group"
            aria-label="Notification agents"
          >
            {data.channels.map(({ provider: name, enabled }) => {
              const Icon = icons[name];
              return (
                <Button
                  key={name}
                  disabled={busy}
                  aria-pressed={provider === name}
                  onClick={() => choose(name)}
                >
                  <Icon />
                  {name}
                  {enabled && <span aria-label="Enabled" role="img" />}
                </Button>
              );
            })}
          </div>
          <Editor
            key={provider + current.revision}
            session={session}
            channel={current}
            panel={panel}
          />
        </>
      )}
      {feedback}
    </article>
  );
}
