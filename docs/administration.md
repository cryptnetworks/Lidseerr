# Administration and service health

Use [Settings](settings.md) as an administrator. **Users** links to [People](authentication.md#manage-people) and [request limits](requests.md#request-limits-and-approval). **Jobs & Cache** links to service health. **Logs** shows [Activity](audit.md). **Notifications** manages [external channels](notifications.md) and hold timing.

## People and permissions

In **People**, use an invitation when members can set their own password. A recently signed-in administrator can also create a listener directly. Use a unique password, exchange it privately and have the listener change it on first sign-in. The account can sign in immediately.

- **Permissions and role defaults** applies a rule to listeners, moderators or an individual enabled member. An explicit individual setting takes priority over the role rule. Administrators retain full access. Changing a role or disabling a member clears their overrides. Permission changes revoke affected sessions. Check the delivery queue for work that lost authorization.
- Requesting, review, advanced options, history, recent requests, lists, issue reporting, issue management and blocklists are independent. Delegated account access only permits creating listener invitations. Delegated settings access only permits renaming the app. Neither grants service configuration or credential access.
- Bulk actions can change up to 50 non-administrator accounts. A stale selection stops the whole change. Transfer pending work only from a disabled member to an enabled recipient with request access and sufficient quota. Completed decisions stay with the original account. Review [transfer charges and advanced approvals](request-parity.md).
- Each member controls their own display name, avatar, language, time zone and Discover layout. Saved search text and profiles are private application data. Protect database backups accordingly.

The session API exposes personal GET and POST operations at `/api/v1/profile` and `/api/v1/layout`. Administrator routes include GET and POST `/api/v1/permissions` and POST `/api/v1/member/create`, `/api/v1/member/bulk` and `/api/v1/member/transfer`. These administrator writes require a sign-in within five minutes.

## Check the services

**Setup** and **Service health** separate catalog access, accepting requests, review, submission and import verification. A successful catalog test leaves the operator write switch unchanged.

**Service health** is read-only for moderators. Administrators can also test and configure services. Ordinary and trusted listeners have no access to this screen or its endpoints.

| Indicator | How to interpret it |
| --- | --- |
| Job worker | Ready indicates a successful storage poll in the last 15 seconds. Check the separate Lidarr submission setting before expecting writes. |
| Background jobs | Queued includes delayed work. Running counts leases. Review and failed work require investigation before another attempt. |
| Import checks | The timestamp is the latest successful request observation. Failed counts requests whose most recent check failed. Inspect the affected request in **My Requests → Delivery**. |
| Operator Discord deliveries | See **Settings → Notifications** for other channels. Pending includes queued and sending alerts. A failed delivery was rejected. An unconfirmed send might have arrived. Check the destination before repeating anything. |
| Last check and version | The latest saved configuration or health test supplies the timestamp. A failed active check keeps the last known version. Use **Test** for a fresh read. |
| Catalog | Time of the latest successful Lidarr artist catalog refresh or uncached media home listing since startup. Media libraries load on demand. Searches, connection tests and cached reads do not indicate a fresh sync. |

**Refresh status** reads local observations. It cannot start a sync, send a notification or replay a job. Activity on this page allows a periodic status refresh. An unattended session still expires.

## Validate changes

Open **Settings → Services** for Lidarr or choose **Plex**, **Jellyfin** or **Navidrome** directly. The same forms appear in [Setup](media-libraries.md). A setup check belongs to the administrator session, service and configuration revision for five minutes. Saving requires a recent sign-in, a fresh read of the same choices and a valid selection. A media library must also allow a browse. Review which music all signed-in members will see.

Saving the same Lidarr version, destination, root and profile IDs keeps the verification revision used by existing requests. Changed choices are blocked while requests await a decision or submissions are queued or leased. Review outstanding imports before changing profiles. A request bound to a previous revision cannot be silently redirected. Existing imports with mismatched settings retain their evidence and need investigation. Rotation alone never changes this binding.

## Rotate a music service credential

For an editable connection, select **Edit connection**, enter the new credential, test and save the selection. Verify access before revoking the previous key upstream. A successful replacement uses [private server storage](storage.md) and overrides the previous environment configuration. **Disconnect** also persists across restarts. It keeps request history and leaves upstream keys valid until revoked separately.

For an operator-managed connection, replace its single key file and restart or use the optional two-file procedure below. Only enable it where the operator approves both locations for the same destination. A pinned media selection or enabled Lidarr submission locks UI connection editing. File-slot rotation remains available for eligible operator-managed services.

| Service | Original file A | Optional replacement file B |
| --- | --- | --- |
| Lidarr | `LIDARR_KEY_FILE` | `LIDARR_KEY_FILE_B` |
| Plex | `PLEX_KEY_FILE` | `PLEX_KEY_FILE_B` |
| Jellyfin | `JELLYFIN_KEY_FILE` | `JELLYFIN_KEY_FILE_B` |
| Navidrome | `NAVIDROME_KEY_FILE` | `NAVIDROME_KEY_FILE_B` |

1. Set the two distinct absolute paths on the server, leave the destination unchanged and restart once. Use regular files owned by the service account, mode 0600. Keep operator file paths and their contents out of the browser.
2. Check the active letter in **Service health**. Obtain a fresh credential from that provider and place it in the **inactive** file. Limit it to the intended library. A Navidrome account shares all music it can see. If a provider invalidates its old key immediately, schedule the change during maintenance. Lidseerr cannot restore a revoked credential.
3. Sign in as an administrator within five minutes. Choose **Rotate key** and confirm the target letter. The server validates the new key against the configured address, saved version and selected profiles or library. For a server upgrade, verify the new version in Setup first. The test uses read operations and does not prove write permission.
4. Verify the new letter and **Test** the active key. Check Discover and **Activity**. Revoke the previous credential upstream and remove the inactive file when finished. Keep both path settings so the next rotation can use the other letter. Never overwrite an active credential while a check is running.
5. If the switch failed, correct the staged file or permissions and retry. A failed switch leaves the previous client, slot and queued jobs unchanged. For rollback after success, provision a valid credential in the inactive file and repeat the switch. Startup requires the selected file, with no fallback to a retired key. Restore the matching active file and settings with a database backup.

SQLite stores a slot letter, a destination digest and sanitized check metadata. The switch commits with its audit event and invalidates pending wizard checks. An outstanding Lidarr submission lease blocks switching. No rotation enables writes or changes the approved base URL. Discord follows its [separate disable and re-enable procedure](notifications.md).

## API and tests

- Staff can read `GET /api/v1/integrations`. Only administrators receive the active slot and whether a second path is configured.
- Administrators can send `POST /api/v1/integrations/test` with string fields `source` and `revision`. Use the exact service name and current settings revision.
- A recently authenticated administrator can send `POST /api/v1/integrations/rotate` with those fields and `slot`, the expected **current** letter. Both POSTs require the session, exact origin, JSON and CSRF token. Refresh after a conflict or an interrupted response.

After building, run `node --test server/connection-store.test.mts server/preferences.test.mts server/health.test.mts server/setup.test.mts server/member-policy.test.mts server/audit.test.mts`. Tests use disposable credentials and simulated services.
