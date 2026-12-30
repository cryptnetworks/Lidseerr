import { Resolver } from 'node:dns/promises';
import https from 'node:https';
import nodemailer from 'nodemailer';
import { publicIPv4 } from './public-ip.mts';
import {
  channelFields,
  type ChannelEvent,
  type Provider,
} from '../shared/channels.mts';

type Event = ChannelEvent | 'test';
type Settings = Record<string, string>;
const messages: Record<Event, string> = {
  test: 'This is a test notification from Lidseerr.',
  approved: 'Lidseerr approved a music request.',
  declined: 'Lidseerr declined a music request.',
  hold: 'Lidseerr detected an import issue. Check Import Assistance.',
  finished: 'Lidseerr verified a completed import.',
  recovered: 'Lidseerr verified an import after an album matching issue.',
};
export function channelMessage(event: Event): string {
  check(Object.hasOwn(messages, event));
  return messages[event];
}

export class RateLimited extends Error {
  retryAfterSeconds?: number;
  constructor(after?: string | number) {
    super('The notification service is rate limiting delivery.');
    if (after === undefined) return;
    const seconds = /^\d{1,9}(\.\d+)?$/.test(String(after))
      ? Number(after)
      : (Date.parse(String(after)) - Date.now()) / 1000;
    // The queue declines retries beyond 24 hours. An invalid header should
    // never cause an earlier retry than the provider requested.
    this.retryAfterSeconds = Number.isFinite(seconds)
      ? Math.max(0, Math.ceil(seconds))
      : 86401;
  }
}

function check(valid: unknown): asserts valid {
  if (!valid) throw Error('Invalid notification settings.');
}

function hostname(host: string) {
  check(host.length <= 253 && /\.[a-z]{2,63}$/i.test(host));
  check(
    !/\.(?:localhost|internal|local|lan|home|arpa|onion|invalid)$/i.test(host),
  );
  for (const label of host.split('.'))
    check(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
}

function destination(raw: string, base = false) {
  check(/^https:\/\/[a-zA-Z0-9.-]+(?::443)?(?:[/?]|$)/.test(raw));
  check(!/[\s\\#]/.test(raw));
  const url = new URL(raw);
  hostname(url.hostname);
  if (base) {
    check(!raw.includes('?'));
    if (!url.pathname.endsWith('/')) url.pathname += '/';
  }
  return url;
}

export function mailbox(address: string) {
  const [local, domain, extra] = address.split('@');
  check(address.length <= 254 && domain && extra === undefined);
  check(/^[\w+.-]{1,64}$/.test(local) && !/(^\.|\.\.|\.$)/.test(local));
  hostname(domain);
}

function fields(provider: Provider, settings: Settings): Settings {
  check(Object.hasOwn(channelFields, provider) && provider !== 'Web Push');
  check(settings && typeof settings === 'object' && !Array.isArray(settings));
  const defs = channelFields[provider];
  check(Object.keys(settings).every((key) => defs.some((d) => d.name === key)));
  const data: Settings = {};
  for (const field of defs) {
    const { name, optional, type, options } = field;
    const value = Object.hasOwn(settings, name)
      ? settings[name]
      : type === 'checkbox'
        ? '0'
        : '';
    check(typeof value === 'string' && Buffer.byteLength(value) <= 1024);
    check(optional || value.trim());
    if (type === 'checkbox') check(value === '0' || value === '1');
    if (options) check(options.includes(value));
    if (type !== 'textarea') check(!/\p{Cc}/u.test(value));
    data[name] = value;
  }
  check(Buffer.byteLength(JSON.stringify(data)) <= 8192);
  return data;
}

function delivery(provider: Provider, settings: Settings, event: Event) {
  const s = fields(provider, settings);
  const message = channelMessage(event);
  const title = 'Lidseerr';
  const post = (url: URL, payload: object, headers: Settings = {}) =>
    ({ kind: 'post', url, body: JSON.stringify(payload), headers }) as const;

  switch (provider) {
    case 'Email': {
      hostname(s.smtpHost);
      check(
        s.encryption === 'TLS'
          ? s.smtpPort === '465'
          : ['587', '2525'].includes(s.smtpPort),
      );
      check(!!s.authUser === !!s.authPass && s.senderName.length <= 80);
      mailbox(s.emailFrom);
      mailbox(s.emailTo);
      return { kind: 'mail', settings: s, message } as const;
    }
    case 'Discord': {
      check(
        /^https:\/\/discord\.com\/api\/webhooks\/[1-9]\d{16,19}\/[A-Za-z0-9_-]{32,128}$/.test(
          s.webhookUrl,
        ),
      );
      const url = new URL(s.webhookUrl);
      for (const id of [s.webhookThreadId, s.webhookRoleId])
        check(!id || /^[1-9]\d{16,19}$/.test(id));
      check(
        !s.botUsername || (s.botUsername.trim() && s.botUsername.length <= 80),
      );
      if (s.botAvatarUrl) destination(s.botAvatarUrl);
      if (s.webhookThreadId)
        url.searchParams.set('thread_id', s.webhookThreadId);
      const mention = s.enableMentions === '1';
      check(!mention || s.webhookRoleId);
      return post(url, {
        content: mention ? '<@&' + s.webhookRoleId + '> ' + message : message,
        username: s.botUsername || undefined,
        avatar_url: s.botAvatarUrl || undefined,
        allowed_mentions: {
          parse: [],
          roles: mention ? [s.webhookRoleId] : [],
        },
      });
    }
    case 'Slack':
      check(
        /^https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9_-]{6,32}\/[A-Za-z0-9_-]{6,32}\/[A-Za-z0-9_-]{16,128}$/.test(
          s.webhookUrl,
        ),
      );
      return post(new URL(s.webhookUrl), { text: message });
    case 'Telegram':
      check(/^[1-9]\d{4,15}:[\w-]{30,100}$/.test(s.botAPI));
      check(/^(?:-?[1-9]\d{0,15}|@[a-zA-Z]\w{4,31})$/.test(s.chatId));
      check(!s.messageThreadId || /^[1-9]\d{0,9}$/.test(s.messageThreadId));
      return post(
        new URL('https://api.telegram.org/bot' + s.botAPI + '/sendMessage'),
        {
          chat_id: s.chatId,
          message_thread_id: s.messageThreadId
            ? Number(s.messageThreadId)
            : undefined,
          disable_notification: s.sendSilently === '1',
          text: message,
        },
      );
    case 'Pushbullet':
      check(/^[\w.-]{12,256}$/.test(s.accessToken));
      check(!s.channelTag || /^[\w-]{1,64}$/.test(s.channelTag));
      return post(
        new URL('https://api.pushbullet.com/v2/pushes'),
        {
          type: 'note',
          title,
          body: message,
          channel_tag: s.channelTag || undefined,
        },
        { 'Access-Token': s.accessToken },
      );
    case 'Pushover':
      for (const token of [s.accessToken, s.userToken])
        check(/^[A-Za-z0-9]{30}$/.test(token));
      check(!s.sound || /^[\w-]{1,64}$/.test(s.sound));
      return post(new URL('https://api.pushover.net/1/messages.json'), {
        token: s.accessToken,
        user: s.userToken,
        title,
        message,
        sound: s.sound || undefined,
      });
    case 'Gotify':
      check(
        /^[\w.-]{8,256}$/.test(s.token) && /^(?:[0-9]|10)$/.test(s.priority),
      );
      return post(
        new URL('message', destination(s.url, true)),
        {
          title,
          message,
          priority: Number(s.priority),
        },
        { 'X-Gotify-Key': s.token },
      );
    case 'ntfy': {
      check(/^[\w-]{1,64}$/.test(s.topic) && /^[1-5]$/.test(s.priority));
      const tags = s.tags
        ? s.tags.split(',').map((tag) => tag.trim())
        : undefined;
      if (tags)
        check(
          tags.length <= 16 && tags.every((tag) => /^[\w+-]{1,64}$/.test(tag)),
        );
      check(!!s.username === !!s.password && !s.username.includes(':'));
      const headers: Settings = {};
      if (s.token) {
        check(!s.username && /^[\w.-]{8,256}$/.test(s.token));
        headers.Authorization = 'Bearer ' + s.token;
      } else if (s.username) {
        headers.Authorization =
          'Basic ' +
          Buffer.from(s.username + ':' + s.password).toString('base64');
      }
      return post(
        destination(s.url, true),
        {
          topic: s.topic,
          title,
          message,
          tags,
          priority: Number(s.priority),
        },
        headers,
      );
    }
    case 'Webhook': {
      const headers: Settings = {};
      if (s.authHeader) {
        check(
          /^[ -~]+$/.test(s.authHeader) && s.authHeader === s.authHeader.trim(),
        );
        headers.Authorization = s.authHeader;
      }
      let body = { event, message };
      if (s.payload) {
        check(
          !s.payload
            .replaceAll('{{event}}', '')
            .replaceAll('{{message}}', '')
            .includes('{{'),
        );
        body = JSON.parse(s.payload, (_, value) =>
          typeof value === 'string'
            ? value
                .replaceAll('{{event}}', event)
                .replaceAll('{{message}}', message)
            : value,
        );
        check(body && typeof body === 'object' && !Array.isArray(body));
      }
      return post(destination(s.webhookUrl), body, headers);
    }
    default:
      throw Error('Unsupported notification provider.');
  }
}

export function validateChannel(provider: Provider, settings: Settings): void {
  try {
    delivery(provider, settings, 'test');
  } catch {
    // URL and JSON parser errors may include the submitted secret.
    throw Error('Invalid notification settings.');
  }
}

// Use only validated public IPv4 results. Never give a connector a hostname
// it can resolve again after the check. Keep the original TLS name and Host.
async function lookup(host: string, signal: AbortSignal) {
  const resolver = new Resolver({ timeout: 2000, tries: 2 });
  const cancel = () => resolver.cancel();
  signal.throwIfAborted();
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const addresses = await resolver.resolve4(host, { ttl: true });
    signal.throwIfAborted();
    check(
      addresses.length > 0 &&
        addresses.every(({ address }) => publicIPv4(address)),
    );
    return addresses[0];
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

type DNSOptions = {
  dnsCacheEnabled: boolean;
  dnsCacheForceMinTtl: number;
  dnsCacheForceMaxTtl: number;
};
export type ChannelDNS = ReturnType<typeof createChannelDNS>;

export function createChannelDNS(options: () => DNSOptions) {
  const cache = new Map<string, { address: string; expires: number }>();
  let policy = '';
  let generation = 0;
  function clear() {
    cache.clear();
    generation++;
  }
  async function resolve(host: string, signal: AbortSignal) {
    signal.throwIfAborted();
    hostname(host);
    const {
      dnsCacheEnabled: enabled,
      dnsCacheForceMinTtl: min,
      dnsCacheForceMaxTtl: max,
    } = options();
    const key = host.toLowerCase();
    const signature = JSON.stringify([enabled, min, max]);
    if (signature !== policy) {
      clear();
      policy = signature;
    }
    if (enabled !== true) return (await lookup(key, signal)).address;
    check(
      Number.isInteger(min) &&
        min >= 0 &&
        min <= 60 &&
        Number.isInteger(max) &&
        max >= 1 &&
        max <= 3600 &&
        min <= max,
    );
    const hit = cache.get(key);
    if (hit && hit.expires > Date.now()) return hit.address;
    cache.delete(key);
    // Never share an abort signal between deliveries. A lookup that began
    // before a clear or policy change must not refill the new cache.
    const started = generation;
    const { address, ttl } = await lookup(key, signal);
    const lifetime = Math.min(max, Math.max(min, ttl));
    if (generation === started && lifetime > 0 && !cache.has(key)) {
      if (cache.size >= 64) cache.delete(cache.keys().next().value!);
      cache.set(key, { address, expires: Date.now() + lifetime * 1000 });
    }
    return address;
  }
  return { clear, resolve, size: () => cache.size };
}

async function email(
  s: Settings,
  text: string,
  signal: AbortSignal,
  host: string,
) {
  const secure = s.encryption === 'TLS';
  const transport = nodemailer.createTransport({
    host,
    port: Number(s.smtpPort),
    secure,
    requireTLS: !secure,
    tls: {
      servername: s.smtpHost,
      rejectUnauthorized: true,
      minVersion: 'TLSv1.2',
    },
    name: 'lidseerr.invalid',
    connectionTimeout: 5000,
    greetingTimeout: 5000,
    socketTimeout: 8000,
    disableFileAccess: true,
    disableUrlAccess: true,
    auth: s.authUser ? { user: s.authUser, pass: s.authPass } : undefined,
  });
  try {
    await transport.sendMail({
      from: { address: s.emailFrom, name: s.senderName || 'Lidseerr' },
      to: s.emailTo,
      subject: 'Lidseerr notification',
      text,
      signal,
    });
  } finally {
    transport.close();
  }
}

// Send one fixed account message through the same DNS and TLS policy as
// staff alerts. The configured staff recipient is never copied.
export async function sendAccountMail(
  settings: Settings,
  to: string,
  text: string,
  dns: ChannelDNS | undefined,
  valid: () => boolean,
) {
  const job = delivery('Email', { ...settings, emailTo: to }, 'test');
  if (job.kind !== 'mail') throw Error('Invalid mail configuration.');
  const signal = AbortSignal.timeout(10000);
  const address = dns
    ? await dns.resolve(job.settings.smtpHost, signal)
    : (await lookup(job.settings.smtpHost, signal)).address;
  signal.throwIfAborted();
  check(publicIPv4(address) && valid());
  await email(job.settings, text, signal, address);
}

export async function sendChannel(
  provider: Provider,
  settings: Settings,
  event: Event,
  dns?: ChannelDNS,
): Promise<void> {
  try {
    const job = delivery(provider, settings, event);
    const signal = AbortSignal.timeout(10000);
    const host = job.kind === 'mail' ? job.settings.smtpHost : job.url.hostname;
    const address = dns
      ? await dns.resolve(host, signal)
      : (await lookup(host, signal)).address;
    signal.throwIfAborted();
    check(publicIPv4(address));
    if (job.kind === 'mail') {
      await email(job.settings, job.message, signal, address);
      return;
    }
    const { url, headers, body } = job;
    await new Promise<void>((resolve, reject) => {
      const req = https.request(
        {
          hostname: address,
          port: 443,
          servername: url.hostname,
          agent: false,
          rejectUnauthorized: true,
          minVersion: 'TLSv1.2',
          signal,
          method: 'POST',
          path: url.pathname + url.search,
          headers: {
            Host: url.hostname,
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(body),
            ...headers,
          },
        },
        (res) => {
          // Do not read, log or follow provider responses, including redirects.
          res.destroy();
          const status = res.statusCode ?? 0;
          if (status === 429)
            reject(new RateLimited(res.headers['retry-after']));
          else if (status >= 200 && status < 300) resolve();
          else reject(Error('Notification refused.'));
        },
      );
      req.on('error', reject);
      req.end(body);
    });
  } catch (error) {
    if (error instanceof RateLimited) throw error;
    // eslint-disable-next-line preserve-caught-error -- Transport causes can include credentials and private destinations.
    throw Error('Notification delivery could not be confirmed.');
  }
}
