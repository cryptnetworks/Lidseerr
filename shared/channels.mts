export const providers = [
  'Email',
  'Discord',
  'Slack',
  'Telegram',
  'Pushbullet',
  'Pushover',
  'Gotify',
  'ntfy',
  'Webhook',
  'Web Push',
] as const;
export type Provider = (typeof providers)[number];
export const channelEvents = [
  'approved',
  'declined',
  'hold',
  'finished',
  'recovered',
] as const;
export type ChannelEvent = (typeof channelEvents)[number];
export type ChannelState = {
  channels: {
    provider: Provider;
    revision: number;
    configured: boolean;
    enabled: boolean;
    events: ChannelEvent[];
    queued: number;
    failed: number;
    uncertain: number;
    sent: number;
  }[];
};
export type ChannelField = {
  name: string;
  label: string;
  type?: 'password' | 'checkbox' | 'email' | 'number' | 'textarea';
  options?: string[];
  optional?: boolean;
  initial?: string;
};
const hook: ChannelField = {
  name: 'webhookUrl',
  label: 'Webhook URL',
  type: 'password',
};
const token: ChannelField = {
  name: 'accessToken',
  label: 'Access token',
  type: 'password',
};
const url: ChannelField = { name: 'url', label: 'Server URL' };
export const channelFields: Record<Provider, ChannelField[]> = {
  Email: [
    { name: 'smtpHost', label: 'SMTP host' },
    { name: 'smtpPort', label: 'SMTP port', initial: '587', type: 'number' },
    {
      name: 'encryption',
      label: 'Encryption',
      options: ['STARTTLS', 'TLS'],
      initial: 'STARTTLS',
    },
    { name: 'authUser', label: 'Username', optional: true },
    { name: 'authPass', label: 'Password', optional: true, type: 'password' },
    { name: 'emailFrom', label: 'From address', type: 'email' },
    { name: 'senderName', label: 'Sender name', optional: true },
    { name: 'emailTo', label: 'Staff email address', type: 'email' },
  ],
  Discord: [
    hook,
    { name: 'botUsername', label: 'Bot username', optional: true },
    { name: 'botAvatarUrl', label: 'Avatar URL', optional: true },
    { name: 'webhookThreadId', label: 'Thread ID', optional: true },
    { name: 'webhookRoleId', label: 'Role ID', optional: true },
    { name: 'enableMentions', label: 'Enable role mentions', type: 'checkbox' },
  ],
  Slack: [hook],
  Telegram: [
    { name: 'botAPI', label: 'Bot API token', type: 'password' },
    { name: 'chatId', label: 'Chat ID' },
    { name: 'messageThreadId', label: 'Message thread ID', optional: true },
    { name: 'sendSilently', label: 'Send silently', type: 'checkbox' },
  ],
  Pushbullet: [
    token,
    { name: 'channelTag', label: 'Channel tag', optional: true },
  ],
  Pushover: [
    token,
    { name: 'userToken', label: 'User token', type: 'password' },
    { name: 'sound', label: 'Sound', optional: true },
  ],
  Gotify: [
    url,
    { name: 'token', label: 'Application token', type: 'password' },
    {
      name: 'priority',
      label: 'Priority (0–10)',
      type: 'number',
      initial: '5',
    },
  ],
  ntfy: [
    { ...url, initial: 'https://ntfy.sh' },
    { name: 'topic', label: 'Topic', type: 'password' },
    { name: 'priority', label: 'Priority (1–5)', type: 'number', initial: '3' },
    { name: 'tags', label: 'Tags', optional: true },
    { name: 'username', label: 'Username', optional: true },
    { name: 'password', label: 'Password', type: 'password', optional: true },
    { name: 'token', label: 'Bearer token', type: 'password', optional: true },
  ],
  Webhook: [
    hook,
    {
      name: 'authHeader',
      label: 'Authorization header',
      type: 'password',
      optional: true,
    },
    {
      name: 'payload',
      label: 'JSON payload ({{event}} and {{message}})',
      optional: true,
      type: 'textarea',
    },
  ],
  'Web Push': [],
};
