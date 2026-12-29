# Activity and retention

Open **Activity** or **Settings → Logs** as an administrator. Choose a category, an exact username or a numeric request number, then select **Apply**. Use `@worker` to find automated work. **Clear** removes all filters. **Older** and **Newer** navigate 25 events at a time. **Refresh** returns to the newest matching records. Timestamps use the browser’s local time.

| Category | What it shows | Retention |
| --- | --- | --- |
| Access | Account, invitation, permission, member quota and recovery changes | 90 days |
| Configuration | Setup, connection tests and disconnects, credential rotation, preferences, cache clears, metadata tests and changes, request policy, notification settings, channel tests and push subscriptions | 90 days |
| Requests | Request decisions, follows, withdrawals, changes to review and submission outcomes | 90 days |
| Import checks | Administrator scans and read-only checks, including unavailable evidence | 90 days |
| Automated checks | Background observations of requests and import holds | 30 days |

A request number links related decisions and checks. A short hold reference identifies one [Import Assistance](import-assistance.md) episode without revealing the internal key or download ID. Linked checks show the current association. A recheck reads Lidarr evidence and cannot resubmit an album. Look in **My Requests** for public decision notes.

A [notification test](notifications.md) records its provider, initiating administrator and outcome. A request without a final outcome may already have reached its destination. Verify there before sending another test. Channel credentials, webhook URLs and push endpoints stay out of Activity.

Both activity endpoints require an administrator session. `GET /api/v1/events` returns the latest 50 entries in the original four-field format. `POST /api/v1/events/filter` accepts only the string fields `category`, `actor`, `request` and `before`. Use empty strings initially, then pass the returned `next` cursor as `before`. Categories are `access`, `configuration`, `requests`, `imports` and `operations`. Filters stay out of URLs. Only recognized actions, outcomes, account names and safe references are displayed. Unknown legacy details are redacted.

The API excludes expired records immediately. Hourly [housekeeping](storage.md) deletes them from the SQLite events table. Older automated rows labeled `worker` use the 90-day window if a local account of that name makes attribution ambiguous. Request history, hold evidence, inboxes and job state remain separate. Protect backups and external logs independently. This view does not provide tamper-proof archival storage.

Run `node --test server/audit.test.mts server/jobs.test.mts` for isolated authorization, filtering, pagination, redaction and retention checks.
