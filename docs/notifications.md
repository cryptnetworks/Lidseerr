# Notifications and staff alerts

## Listener inbox

Open **Notifications** to see the latest 100 updates for your requests and current follows. The unread count includes older updates. Mark one or all as read. Each notice shows the album, artist, event and time. Requester, follower and staff identities stay private.

Approval and decline appear when the decision commits. Complete file coverage produces a completion notice, or a recovery notice if Import Assistance tracked a matching hold. A search result or a disappearing queue entry cannot confirm import.

The hold delay defaults to 15 minutes and applies to both the inbox and Discord. A later check must confirm the same hold after the delay. Zero minutes alerts on the first confirmed observation. Repeated observations and restarts do not republish an event. A hold that resolves before the delay produces no staff alert.

## Optional Discord delivery

Discord is disabled by default. Leave `DISCORD_WEBHOOK_FILE` unset for an inbox-only installation.

1. Create a webhook in a private, staff-only channel. Store its canonical HTTPS URL for `discord.com/api/webhooks/` in an owner-only file outside the repository. Use the account running Lidseerr, permissions `0600` and an absolute file path. Keep the URL out of logs, environment values, command arguments and browser forms.
2. Set `DISCORD_WEBHOOK_FILE` to the file path and restart. The server rejects symlinks, other hosts, query strings and redirects. The database stores a digest of the configured URL.
3. Sign in as an administrator within five minutes of saving. Open **Notifications → Alert settings**, choose a hold delay from 0 through 1440 minutes and enable Discord staff alerts. The delay can be saved without a webhook.
4. To rotate credentials, disable alerts, replace the file, restart and explicitly enable the replacement. Disabling, removing or changing the webhook cancels queued alerts. An in-flight message may already have left the server. Offline administrator recovery also disables delivery.

Discord receives a generic matching alert and a recovery message only for a corresponding successful alert at the same destination. Messages omit album metadata, names, IDs, notes, links, paths and errors. Mentions are disabled. Open Import Assistance in Lidseerr for details. The operator controls channel membership.

## Delivery and recovery

Notification events and inbox rows commit with the originating request change. A separate SQLite queue handles Discord delivery. The worker checks every five seconds. An explicit HTTP 429 refusal allows four retries after 5, 10, 20 and 40 seconds, or longer for a valid numeric Retry-After header up to one day. A permanent rejection, exhausted attempts or an invalid delay counts as **Failed**.

Interrupted sends, timeouts and ambiguous responses count as **Delivery uncertain**. Check the private channel before taking action. There is no automatic replay of uncertain sends. A verified recovery cancels any unsent matching alert. Delivery failures never restart an album search.

Run `node --test server/notifications.test.mts server/database.test.mts` for isolated inbox, delivery and migration tests. The tests use a simulated Discord transport.

## API

Signed-in members can read `GET /api/v1/notifications` and mark their own messages read with `POST /api/v1/notifications/read` using a string `id` or `all`. Administrator settings use `GET /api/v1/notifications/settings`. The corresponding POST accepts string fields `enabled` (0 or 1) and `grace` (minutes), requires recent authentication and cannot set a destination. All POSTs require the configured origin, session CSRF token and JSON.
