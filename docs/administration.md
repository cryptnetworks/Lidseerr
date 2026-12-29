# Administration and service health

Use [People](authentication.md#manage-people) to set member access, [My Requests](requests.md#request-limits-and-approval) to set the default allowance and [Activity](audit.md) to trace actions. On a phone, open **More** for these staff pages.

## Check the services

**Service health** is read-only for moderators. Administrators can also test and configure services. Ordinary and trusted listeners have no access to this screen or its endpoints.

| Indicator | How to interpret it |
| --- | --- |
| Job worker | Ready indicates a successful storage poll in the last 15 seconds. Check the separate Lidarr submission setting before expecting writes. |
| Background jobs | Queued includes delayed work. Running counts leases. Review and failed work require investigation before another attempt. |
| Import checks | The timestamp is the latest successful request observation. Failed counts requests whose most recent check failed. Inspect the affected request in **My Requests → Delivery**. |
| Discord deliveries | Pending includes queued and sending alerts. A failed delivery was rejected. An unconfirmed send might have arrived. Check the destination before repeating anything. |
| Last check and version | The latest saved configuration or health test supplies the timestamp. A failed active check keeps the last known version. Use **Test** for a fresh read. |
| Catalog | Time of the latest successful Lidarr artist catalog refresh or uncached media home listing since startup. Media libraries load on demand. Searches, connection tests and cached reads do not indicate a fresh sync. |

**Refresh status** reads local observations. It cannot start a sync, send a notification or replay a job. Activity on this page allows a periodic status refresh. An unattended session still expires.

## Validate changes

Use **Configure** on a service to open its [Setup](media-libraries.md) step. A setup check belongs to the administrator, service and configuration revision for five minutes. Saving requires a recent sign-in, a fresh read of the same choices and a valid selection. A media library must also allow a browse. Review which music all signed-in members will see.

Saving the same Lidarr version, destination, root and profile IDs keeps the verification revision used by existing requests. Changed choices are blocked while requests await a decision or submissions are queued or leased. Review outstanding imports before changing profiles. A request bound to a previous revision cannot be silently redirected. Existing imports with mismatched settings retain their evidence and need investigation. Rotation alone never changes this binding.

## Rotate a music service credential

The default remains a single owner-only file per provider. An operator can replace the active file and restart the service, then use **Test**. The optional procedure below lets an administrator validate a replacement before activating it. Only enable it on a server where the operator has approved both file locations for the same destination.

| Service | Original file A | Optional replacement file B |
| --- | --- | --- |
| Lidarr | `LIDARR_KEY_FILE` | `LIDARR_KEY_FILE_B` |
| Plex | `PLEX_KEY_FILE` | `PLEX_KEY_FILE_B` |
| Jellyfin | `JELLYFIN_KEY_FILE` | `JELLYFIN_KEY_FILE_B` |
| Navidrome | `NAVIDROME_KEY_FILE` | `NAVIDROME_KEY_FILE_B` |

1. Set the two distinct absolute paths on the server, leave the destination unchanged and restart once. Use regular files owned by the service account, mode 0600. Never enter credentials or paths in the browser.
2. Check the active letter in **Service health**. Obtain a fresh credential from that provider and place it in the **inactive** file. Limit it to the intended library. A Navidrome account shares all music it can see. If a provider invalidates its old key immediately, schedule the change during maintenance. Lidseerr cannot restore a revoked credential.
3. Sign in as an administrator within five minutes. Choose **Rotate key** and confirm the target letter. The server validates the new key against the configured address, saved version and selected profiles or library. For a server upgrade, verify the new version in Setup first. The test uses read operations and does not prove write permission.
4. Verify the new letter and **Test** the active key. Check Discover and **Activity**. Revoke the previous credential upstream and remove the inactive file when finished. Keep both path settings so the next rotation can use the other letter. Never overwrite an active credential while a check is running.
5. If the switch failed, correct the staged file or permissions and retry. A failed switch leaves the previous client, slot and queued jobs unchanged. For rollback after success, provision a valid credential in the inactive file and repeat the switch. Startup requires the selected file, with no fallback to a retired key. Restore the matching active file and settings with a database backup.

SQLite stores a slot letter, a destination digest and sanitized check metadata. The switch commits with its audit event and invalidates pending wizard checks. An outstanding Lidarr submission lease blocks switching. No rotation enables writes or changes the approved base URL. Discord follows its [separate disable and re-enable procedure](notifications.md).

## API and tests

- Staff can read `GET /api/v1/integrations`. Only administrators receive the active slot and whether a second path is configured.
- Administrators can send `POST /api/v1/integrations/test` with string fields `source` and `revision`. Use the exact service name and current settings revision.
- A recently authenticated administrator can send `POST /api/v1/integrations/rotate` with those fields and `slot`, the expected **current** letter. Both POSTs require the session, exact origin, JSON and CSRF token. Refresh after a conflict or an interrupted response.

After building, run `node --test server/health.test.mts server/setup.test.mts server/member-policy.test.mts server/audit.test.mts`. Tests use disposable credentials and simulated services.
