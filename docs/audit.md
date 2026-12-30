# Activity and retention

Open **Activity** or **Settings → Logs** as an administrator. Choose a category, an exact username or a numeric request number, then select **Apply**. Use `@worker` to find automated work. **Clear** removes all filters. **Older** and **Newer** navigate 25 events at a time. **Refresh** returns to the newest matching records. Timestamps use the browser’s local time.

Search up to 64 characters of an event code or outcome, such as `request approved` or `failed`. Severity groups failed and unavailable outcomes as errors and holds, conflicts, stale checks and similar outcomes as warnings. **Resume live updates** refreshes the first page every 30 seconds after interaction while the tab is visible. **Pause live updates** stops polling. Paging to older events also pauses it.

**Export redacted JSON** saves up to the 250 newest matching events. Each entry contains only time, category, severity, action and outcome. The file excludes usernames, entity references, filter text and raw provider responses. Review even a redacted file before sharing it. Timestamps and event patterns can identify operational activity.

| Category | What it shows | Retention |
| --- | --- | --- |
| Access | Account, invitation, permission, member quota and recovery changes | 90 days |
| Configuration | Setup, connection tests and disconnects, credential rotation, preferences, cache clears, metadata tests and changes, request policy, notification settings, channel tests and push subscriptions | 90 days |
| Requests | Request decisions, follows, withdrawals, changes to review and submission outcomes | 90 days |
| Import checks | Administrator scans and read-only checks, including unavailable evidence | 90 days |
| Automated checks | Background observations of requests, import holds and playback library scans | 30 days |

A request number links related decisions and checks. A short hold reference identifies one [Import Assistance](import-assistance.md) episode without revealing the internal key or download ID. Linked checks show the current association. A recheck reads Lidarr evidence and cannot resubmit an album. Look in **My Requests** for public decision notes.

A [notification test](notifications.md) records its provider, initiating administrator and outcome. A request without a final outcome may already have reached its destination. Verify there before sending another test. Channel credentials, webhook URLs and push endpoints stay out of Activity.

All activity endpoints require an administrator session. `GET /api/v1/events` returns the latest 50 entries in the original four-field format. `POST /api/v1/events/filter` accepts the string fields `category`, `actor`, `request`, `before` and optional `query` and `severity`. Use empty strings initially, then pass the returned `next` cursor as `before`. Categories are `access`, `configuration`, `requests`, `imports` and `operations`. Severities are `info`, `warning` and `error`. `POST /api/v1/events/export` accepts the same filters. Filters stay out of URLs. Only recognized actions, outcomes, account names and safe references are displayed. Unknown legacy details are redacted.

The API excludes expired records immediately. Scheduled [housekeeping](storage.md) deletes them from the SQLite events table. Older automated rows labeled `worker` use the 90-day window if a local account of that name makes attribution ambiguous. Request history, hold evidence, inboxes and job state remain separate. Protect backups and external logs independently. This view does not provide tamper-proof archival storage.

## Background jobs and installation health

**Settings → Jobs & Cache** shows worker readiness, queue counts and the last successful and next scheduled housekeeping runs. A recently signed-in administrator can run housekeeping now or set a 15, 30 or 60 minute interval. The default is hourly. Only a queued manual run can be cancelled. Running and scheduled cleanup remain protected. Submission, reconciliation and delivery jobs keep their own approval and retry controls. See [playback scans](media-libraries.md#scan-playback-libraries) for separate scheduling options.

**Settings → About** shows account and request totals, server time zone, service checks, worker readiness and release channel. Opening About makes no external update request. **Check for updates** requires a recent administrator session and explicit confirmation. One HTTPS request goes to `api.github.com/repos/cryptnetworks/Lidseerr/releases/latest`. GitHub can see the server IP and generic Lidseerr user agent. No credentials, library information or installed version are sent. The comparison uses a stable numeric release tag and never downloads or installs an update.

Run `node --test server/audit.test.mts server/jobs.test.mts` for isolated authorization, filtering, pagination, redaction and retention checks.
