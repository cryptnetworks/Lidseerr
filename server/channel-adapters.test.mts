import assert from 'node:assert/strict';
import { Resolver } from 'node:dns/promises';
import { EventEmitter } from 'node:events';
import https from 'node:https';
import test, { type TestContext } from 'node:test';
import nodemailer from 'nodemailer';
import { channelEvents, type Provider } from '../shared/channels.mts';
import {
  channelMessage,
  createChannelDNS,
  RateLimited,
  sendChannel,
  validateChannel,
} from './channel-adapters.mts';

const address = '93.184.216.34';
const secret = 'private' + 'X'.repeat(32);
const email = {
  smtpHost: 'mail.example.com',
  smtpPort: '587',
  encryption: 'STARTTLS',
  emailFrom: 'notify@example.com',
  emailTo: 'staff@example.com',
  senderName: 'Music staff',
  authUser: 'mailer',
  authPass: secret,
};
const role = '123456789012345678';
const discord = {
  webhookUrl: 'https://discord.com/api/webhooks/' + role + '/' + secret,
};
const hook = { webhookUrl: 'https://hooks.example.com/api?key=' + secret };
const ntfy = { url: 'https://ntfy.sh', topic: 'music', priority: '4' };
type Request = {
  hostname: string;
  servername: string;
  port: number;
  headers: Record<string, string>;
  method: string;
  path: string;
  signal: AbortSignal;
  agent: boolean;
  minVersion: string;
  rejectUnauthorized: boolean;
};
function network(t: TestContext) {
  const state = {
    addresses: [address],
    ttl: 20,
    names: [] as string[],
    calls: [] as (Request & { body: string })[],
    status: 204,
    after: '15',
    fail: false,
  };
  t.mock.method(
    Resolver.prototype,
    'resolve4',
    async (host: string, options: { ttl: boolean }) => {
      assert.equal(options.ttl, true);
      state.names.push(host);
      return state.addresses.map((address) => ({ address, ttl: state.ttl }));
    },
  );
  t.mock.method(
    https,
    'request',
    (options: Request, reply: (r: object) => void) => {
      const req = new EventEmitter();
      return Object.assign(req, {
        end(body: string) {
          state.calls.push({ ...options, body });
          if (state.fail) req.emit('error', Error('Request failed: ' + secret));
          else
            reply({
              statusCode: state.status,
              headers: {
                'retry-after': state.after,
                location: 'https://localhost/' + secret,
              },
              destroy() {},
            });
        },
      });
    },
  );
  return state;
}

test('provider messages use fixed events and pinned HTTPS destinations with scoped credentials', async (t) => {
  const { calls, names } = network(t);
  await sendChannel('Discord', { ...discord, webhookRoleId: role }, 'test');
  await sendChannel(
    'Discord',
    {
      ...discord,
      webhookRoleId: role,
      enableMentions: '1',
      webhookThreadId: role,
    },
    'hold',
  );
  await sendChannel(
    'Slack',
    {
      webhookUrl: 'https://hooks.slack.com/services/T012345/B012345/' + secret,
    },
    'approved',
  );
  await sendChannel(
    'Telegram',
    {
      botAPI: '12345678:' + secret,
      chatId: '-123456789',
      messageThreadId: '11',
      sendSilently: '1',
    },
    'declined',
  );
  await sendChannel(
    'Pushbullet',
    { accessToken: secret, channelTag: 'news' },
    'recovered',
  );
  await sendChannel(
    'Pushover',
    { accessToken: 'a'.repeat(30), userToken: 'b'.repeat(30), sound: 'echo' },
    'finished',
  );
  await sendChannel(
    'Gotify',
    { url: 'https://push.example.com/gotify', token: secret, priority: '10' },
    'test',
  );
  await sendChannel(
    'ntfy',
    { ...ntfy, token: secret, tags: 'cd, notes' },
    'test',
  );
  await sendChannel(
    'ntfy',
    { ...ntfy, username: 'bot', password: secret },
    'test',
  );
  await sendChannel(
    'Webhook',
    {
      ...hook,
      authHeader: 'Bearer ' + secret,
      payload: '{\n "value": ["{{event}}","{{message}}"]\n}',
    },
    'approved',
  );
  assert.deepEqual(names, [
    'discord.com',
    'discord.com',
    'hooks.slack.com',
    'api.telegram.org',
    'api.pushbullet.com',
    'api.pushover.net',
    'push.example.com',
    'ntfy.sh',
    'ntfy.sh',
    'hooks.example.com',
  ]);
  assert.equal(calls.length, names.length);
  for (const [i, call] of calls.entries()) {
    assert.equal(call.hostname, address);
    assert.equal(call.servername, names[i]);
    assert.equal(call.headers.Host, names[i]);
    assert.equal(call.method, 'POST');
    assert.equal(call.port, 443);
    assert.equal(call.agent, false);
    assert.equal(call.rejectUnauthorized, true);
    assert.equal(call.minVersion, 'TLSv1.2');
    assert.ok(call.signal instanceof AbortSignal);
    assert.ok(!call.body.includes(secret));
  }
  const body = calls.map((call) => JSON.parse(call.body));
  assert.deepEqual(body[0], {
    content: channelMessage('test'),
    allowed_mentions: { parse: [], roles: [] },
  });
  assert.ok(calls[1].path.endsWith('?thread_id=' + role));
  assert.deepEqual(body[1].allowed_mentions, { parse: [], roles: [role] });
  assert.equal(body[1].content, '<@&' + role + '> ' + channelMessage('hold'));
  assert.equal(body[2].text, channelMessage('approved'));
  assert.equal(calls[3].path, '/bot12345678:' + secret + '/sendMessage');
  assert.deepEqual(body[3], {
    chat_id: '-123456789',
    message_thread_id: 11,
    disable_notification: true,
    text: channelMessage('declined'),
  });
  assert.equal(calls[4].headers['Access-Token'], secret);
  assert.equal(body[4].channel_tag, 'news');
  assert.equal(body[4].body, channelMessage('recovered'));
  assert.equal(body[5].message, channelMessage('finished'));
  assert.equal(body[5].sound, 'echo');
  assert.equal(calls[6].path, '/gotify/message');
  assert.equal(calls[6].headers['X-Gotify-Key'], secret);
  assert.equal(body[6].priority, 10);
  assert.equal(calls[7].headers.Authorization, 'Bearer ' + secret);
  assert.deepEqual(body[7].tags, ['cd', 'notes']);
  assert.equal(body[7].topic, 'music');
  assert.equal(
    calls[8].headers.Authorization,
    'Basic ' + Buffer.from('bot:' + secret).toString('base64'),
  );
  assert.equal(calls[9].headers.Authorization, 'Bearer ' + secret);
  assert.deepEqual(body[9], {
    value: ['approved', channelMessage('approved')],
  });
});

test('SMTP pins public addresses and requires verified TLS for both supported modes', async (t) => {
  const state = network(t);
  const transports: Record<string, unknown>[] = [];
  const deliveries: Record<string, unknown>[] = [];
  let closes = 0;
  t.mock.method(
    nodemailer,
    'createTransport',
    (options: Record<string, unknown>) => {
      transports.push(options);
      return {
        sendMail: async (payload: Record<string, unknown>) => {
          deliveries.push(payload);
          if (state.fail) throw Error('Bad credentials: ' + secret);
        },
        close: () => {
          closes++;
        },
      };
    },
  );
  const dns = createChannelDNS(() => caching);
  await sendChannel('Email', email, 'test', dns);
  await sendChannel(
    'Email',
    { ...email, encryption: 'TLS', smtpPort: '465' },
    'finished',
    dns,
  );
  assert.deepEqual(state.names, [email.smtpHost]);
  for (const [index, opts] of transports.entries()) {
    assert.equal(opts.host, address);
    assert.equal(opts.secure, index === 1);
    assert.equal(opts.requireTLS, index === 0);
    assert.deepEqual(opts.tls, {
      servername: email.smtpHost,
      minVersion: 'TLSv1.2',
      rejectUnauthorized: true,
    });
    assert.deepEqual(opts.auth, { user: email.authUser, pass: secret });
    assert.equal(opts.disableFileAccess, true);
    assert.equal(opts.disableUrlAccess, true);
    assert.ok(deliveries[index].signal instanceof AbortSignal);
    assert.ok(!JSON.stringify(deliveries[index]).includes(secret));
  }
  assert.equal(deliveries[1].text, channelMessage('finished'));
  state.fail = true;
  await assert.rejects(sendChannel('Email', email, 'test'), {
    message: 'Notification delivery could not be confirmed.',
  });
  assert.equal(closes, 3);
  state.addresses = ['127.0.0.1'];
  await assert.rejects(sendChannel('Email', email, 'test'));
  assert.equal(transports.length, 3);
});

test('invalid settings and malformed payloads fail before network access without echoing credentials', async (t) => {
  const state = network(t);
  const invalid: [Provider, Record<string, string>][] = [
    ['Email', { ...email, smtpHost: '127.0.0.1' }],
    ['Email', { ...email, emailTo: 'user@example.com,other@example.com' }],
    ['Email', { ...email, smtpPort: '25' }],
    ['Email', { ...email, encryption: 'TLS' }],
    ['Email', { ...email, authPass: '' }],
    ['Email', { ...email, senderName: 'test\r\nBcc: other@example.com' }],
    ['Discord', { ...discord, enableMentions: '1' }],
    ['Discord', { ...discord, enableMentions: 'true' }],
    ['Discord', { ...discord, botAvatarUrl: 'http://localhost' }],
    [
      'Discord',
      {
        webhookUrl: discord.webhookUrl.replace(
          'discord.com',
          'discord.com.example.com',
        ),
      },
    ],
    ['Slack', discord],
    ['Telegram', { botAPI: secret, chatId: '-1' }],
    ['Pushbullet', { accessToken: secret + '\r\nX-Foo: 1' }],
    ['Pushover', { accessToken: secret, userToken: secret }],
    [
      'Gotify',
      { url: 'https://push.example.com', priority: '11', token: secret },
    ],
    ['ntfy', { ...ntfy, token: secret, username: 'bot', password: secret }],
    ['ntfy', { ...ntfy, topic: 'music/other' }],
    ['Webhook', { ...hook, headers: 'arbitrary' }],
    ['Webhook', { ...hook, authHeader: secret + '\nHost: invalid' }],
    ['Webhook', { ...hook, payload: secret }],
    ['Webhook', { ...hook, payload: '{"title":"{{album}}"}' }],
    ['Webhook', { ...hook, payload: '[]' }],
    ['Webhook', { ...hook, authHeader: 'a'.repeat(1025) }],
    ['Web Push', {}],
  ];
  for (const url of [
    'http://example.com',
    'https://example.com:8080',
    'https://foo.local',
    'https://metadata.google.internal',
    'https://127.0.0.1',
    'https://[::1]',
    'https://0x7f000001',
    'https://user:pass@example.com',
    'https://example.com/path#fragment',
    'https://example.com\\@localhost',
  ]) {
    invalid.push(['Webhook', { webhookUrl: url }]);
  }
  for (const [provider, settings] of invalid) {
    assert.throws(
      () => validateChannel(provider, settings),
      { message: 'Invalid notification settings.' },
      provider,
    );
    await assert.rejects(sendChannel(provider, settings, 'test'), {
      message: 'Notification delivery could not be confirmed.',
    });
  }
  assert.deepEqual(state.names, []);
});

test('recheck all DNS answers before each attempt and reject mixed or non-public destinations', async (t) => {
  const state = network(t);
  validateChannel('Webhook', hook);
  assert.equal(state.names.length, 0);
  await sendChannel('Webhook', hook, 'test');
  for (const privateAddress of [
    '0.0.0.0',
    '10.0.0.1',
    '100.64.0.2',
    '127.1.0.1',
    '169.254.169.254',
    '168.63.129.16',
    '172.31.1.2',
    '192.168.1.1',
    '192.0.2.1',
    '198.18.1.1',
    '224.0.0.1',
    '::1',
  ]) {
    state.addresses = [address, privateAddress];
    await assert.rejects(sendChannel('Webhook', hook, 'test'));
  }
  assert.equal(state.calls.length, 1);
});

test('only explicit 429 responses permit retry and redirects never forward the secret', async (t) => {
  const state = network(t);
  state.status = 429;
  await assert.rejects(
    sendChannel('Webhook', hook, 'test'),
    (error) => error instanceof RateLimited && error.retryAfterSeconds === 15,
  );
  for (const status of [301, 307, 400, 403, 408, 500]) {
    state.status = status;
    await assert.rejects(sendChannel('Webhook', hook, 'test'), {
      message: 'Notification delivery could not be confirmed.',
    });
  }
  state.fail = true;
  await assert.rejects(sendChannel('Webhook', hook, 'test'), {
    message: 'Notification delivery could not be confirmed.',
  });
  assert.equal(state.calls.length, 8);
  assert.ok(state.names.every((name) => name === 'hooks.example.com'));
  state.fail = false;
  state.status = 200;
  for (const event of channelEvents) {
    await sendChannel('Webhook', hook, event);
    assert.deepEqual(JSON.parse(state.calls.at(-1)!.body), {
      event,
      message: channelMessage(event),
    });
  }
  t.mock.method(AbortSignal, 'timeout', () => AbortSignal.abort());
  await assert.rejects(sendChannel('Webhook', hook, 'test'));
  assert.equal(state.calls.length, 8 + channelEvents.length);
});

const caching = {
  dnsCacheEnabled: true,
  dnsCacheForceMinTtl: 0,
  dnsCacheForceMaxTtl: 60,
};

test('DNS cache is opt-in, scoped to a server and expires at the DNS record TTL', async (t) => {
  const state = network(t);
  let now = 100_000;
  t.mock.method(Date, 'now', () => now);
  const options = { ...caching, dnsCacheEnabled: false };
  const dns = createChannelDNS(() => options);
  const send = () => sendChannel('Webhook', hook, 'test', dns);
  await send();
  await send();
  assert.equal(state.names.length, 2);
  options.dnsCacheEnabled = true;
  await send();
  state.addresses = ['93.184.216.35'];
  now += 19_999;
  await send();
  assert.equal(state.names.length, 3);
  assert.equal(state.calls.at(-1)?.hostname, address);
  assert.equal(state.calls.at(-1)?.servername, 'hooks.example.com');
  const other = createChannelDNS(() => options);
  await sendChannel('Webhook', hook, 'test', other);
  assert.equal(state.calls.at(-1)?.hostname, state.addresses[0]);
  now++;
  await send();
  assert.equal(state.names.length, 5);
  assert.equal(state.calls.at(-1)?.hostname, state.addresses[0]);
  options.dnsCacheEnabled = false;
  state.addresses = ['127.0.0.1'];
  await assert.rejects(send());
  options.dnsCacheEnabled = true;
  await assert.rejects(send());
  assert.equal(state.calls.length, 6);
});

test('minimum and maximum TTL, explicit clearing, cache bounds and aborted lookups are enforced', async (t) => {
  const state = network(t);
  let now = 50_000;
  t.mock.method(Date, 'now', () => now);
  const options = { ...caching, dnsCacheForceMinTtl: 5 };
  const dns = createChannelDNS(() => options);
  const signal = new AbortController().signal;
  const resolve = (host = 'mail.example.com') => dns.resolve(host, signal);
  state.ttl = 0;
  await resolve();
  now += 4999;
  await resolve('MAIL.example.com');
  assert.equal(state.names.length, 1);
  now++;
  state.ttl = 900;
  await resolve();
  now += 59_999;
  await resolve();
  assert.equal(state.names.length, 2);
  now++;
  await resolve();
  assert.equal(state.names.length, 3);
  await assert.rejects(dns.resolve('mail.example.com', AbortSignal.abort()));
  dns.clear();
  await resolve();
  assert.equal(state.names.length, 4);
  for (let i = 0; i < 64; i++) await resolve('host' + i + '.example.com');
  await resolve();
  assert.equal(state.names.length, 69);
  options.dnsCacheForceMinTtl = 0;
  state.ttl = 0;
  await resolve();
  await resolve();
  assert.equal(state.names.length, 71);
});

test('clearing during resolution prevents stale inserts and unsafe DNS answers are never cached', async (t) => {
  const state = network(t);
  const dns = createChannelDNS(() => caching);
  const send = () => sendChannel('Webhook', hook, 'test', dns);
  const pending = send();
  dns.clear();
  await pending;
  state.addresses = [address, '169.254.169.254'];
  await assert.rejects(send());
  state.addresses = ['93.184.216.35'];
  await send();
  await send();
  assert.equal(state.calls.at(-1)?.hostname, state.addresses[0]);
  assert.equal(state.names.length, 3);
  await assert.rejects(
    sendChannel('Webhook', hook, 'test', {
      clear() {},
      size: () => 0,
      resolve: async () => '127.0.0.1',
    }),
  );
  assert.equal(state.calls.length, 3);
});
