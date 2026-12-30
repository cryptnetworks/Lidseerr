# Notifications and staff alerts

See [personal alerts](member-mail.md) for optional member email, device subscriptions and delivery history. The external channels below are shared staff destinations.

## Listener inbox

Open **Notifications** to see the latest 100 updates for your requests and current follows. The unread count includes older updates. Mark one or all as read. Each notice shows the album, artist, event and time. Requester, follower and staff identities stay private.

Approval and decline appear when the decision commits. Verified file coverage produces a completion notice, or a recovery notice if Import Assistance tracked a matching hold. A search result or disappearing queue entry cannot confirm import.

In **Settings → Notifications → Import alerts**, administrators can change the hold delay for the inbox and all external channels. The default is 15 minutes. A later check must confirm the same hold after the delay. Zero minutes alerts on the first confirmed observation. A shorter hold produces no hold notice. Completion and recovery remain separate events.

## External channels

All external channels start disabled. Sign in as an administrator within five minutes of saving, testing or managing browser subscriptions.

1. Open **Settings → Notifications → Notification agents**. Choose Email, Discord, Slack, Telegram, Pushbullet, Pushover, Gotify, ntfy, Webhook or Web Push. Use a private staff destination. Anyone with access can see the event type and timing. Generated messages omit member identities, album and artist names, notes, IDs, paths and links.
2. Enter the destination settings and select events. Approval, decline, import hold, completed import and recovery can each be selected independently. At least one event is required to enable delivery. **Save changes** stores configuration without sending a test. Leave the channel disabled until ready.
3. **Test notification sends a real message to the saved destination, even when disabled.** Confirm only if authorized to contact the recipients. Check the destination before retrying after an error. A successful response indicates provider acceptance.
4. Enable and save to receive future events. Changing events or disabling keeps credentials. Replacing a destination requires all fields again. Every save cancels pending deliveries for that channel. Messages already in flight may arrive. Rotate or revoke obsolete tokens at the provider.

The channel API never returns stored destination settings. The server saves them in [owner-only files](storage.md#backup-and-restore). Use a public HTTPS hostname for custom endpoints. Private IPs and redirects are blocked. Email requires a public SMTP host with STARTTLS on port 587 or 2525, or TLS on 465. A custom webhook accepts a JSON object with `{{event}}` and `{{message}}` in string values. Keep secrets in the authorization field. Discord role mentions require explicit configuration.

### Web Push

Save the Web Push channel, then select **Subscribe this browser** and allow notifications in a supported browser on HTTPS or a secure local origin. Each administrator can subscribe one browser. Replacing it moves that account’s subscription. Tests and enabled alerts target **all active subscribed administrators**. Use private devices because notifications can appear after sign-out. Choose **Unsubscribe** to stop delivery to your account. Disabling or demoting an administrator deactivates the subscription.

### Operator Discord webhook

The separate `DISCORD_WEBHOOK_FILE` integration remains available for import holds and their recoveries. Enabling both Discord integrations for the same destination can duplicate notices.

1. Put the canonical HTTPS URL for `discord.com/api/webhooks/` in an owner-only regular file outside the repository, mode 0600. Set `DISCORD_WEBHOOK_FILE` to its absolute path and restart. Keep the URL out of logs, environment values and command arguments.
2. Enable **Discord staff alerts** under **Import alerts**. This path sends a recovery only after a successful corresponding alert to that destination. Mentions are disabled. The database stores a digest of the URL.
3. To rotate, disable the alerts, replace the file, restart and explicitly re-enable. Disabling, removing or changing the webhook cancels its queued messages.

## Delivery and recovery

Publication, inbox updates and delivery queue entries commit together. No previous events are replayed when enabling a channel. The channel worker polls every five seconds and processes one due delivery at a time. Operator Discord uses a separate queue. A completed import cancels pending holds for that request. Delivery failures cannot restart an album search.

**Queued** includes in-flight sends. An explicit HTTP 429 refusal permits four retries after 5, 10, 20 and 40 seconds, allowing longer numeric Retry-After delays up to one day. Invalid credentials detected before dispatch and exhausted attempts can count as **Failed**. Interrupted or ambiguous sends count as **Delivery uncertain** and are never retried automatically. Check the destination before repeating a test. [Offline recovery](authentication.md#recover-an-existing-administrator) disables external alerts and browser subscriptions.

Run `node --test server/notifications.test.mts server/channels.test.mts server/channel-adapters.test.mts server/push.test.mts` for isolated tests using simulated transports. These tests do not send real notifications.

## API

Signed-in members can read `GET /api/v1/notifications` and mark their own messages read with `POST /api/v1/notifications/read` using a string `id` or `all`. Administrator settings use `GET /api/v1/notifications/settings` and `GET /api/v1/channels`. The former controls hold timing and the operator webhook. The latter returns channel status and delivery counts.

`POST /api/v1/channels/save` accepts string fields `provider`, `revision`, `enabled` (0 or 1), `events` (JSON array) and `settings` (JSON object of strings). Supply `{}` to keep credentials or configure Web Push. `POST /api/v1/channels/test` accepts only a saved provider and revision. All POSTs require the configured origin, session CSRF token and JSON.
