# Local accounts and administrator recovery

## First sign-in

1. Start with a private local data directory owned by the service account. Run `pnpm init-db` once, then start the [application](../README.md). Use that same account and `LIDSEERR_DATA` directory for all later commands. The default is `~/.lidseerr`.
2. Open Lidseerr on loopback or through the configured HTTPS origin. Read the owner's `setup-code` file locally. Paste its contents into **Setup code**. Choose a username of 3–40 ASCII letters, digits, dots, dashes or underscores and a unique password of 15–256 characters. Keep codes and passwords out of commands, URLs, tickets and logs.
3. The first successful redemption creates the administrator and permanently closes account bootstrap. The setup code expires after 24 hours. Before the first account exists, `pnpm init-db --renew` invalidates the previous code. After initial sign-in discard the spent file. Completing connection settings is a separate step. Only administrators receive its pending status.
4. Sign in as an administrator and open **People** to issue one invitation per listener. Share the code privately. The recipient selects **Use an invitation** and chooses local credentials. The code expires after 24 hours or on first successful use. Revoke unused codes in **People**. New accounts receive listener permissions, including access to the shared music catalogs configured for this installation.

## Manage people

Sign in as an administrator within five minutes of changing access or managing invitations. If prompted, sign out and sign back in. In **People**, search for the username and choose **Edit access**. Your own row is read-only. Pick an access preset and check **Automatic approval** before continuing.

| Preset | Permissions | Automatic approval when selected |
| --- | --- | --- |
| Listener | Request albums, follow progress and withdraw unshared pending requests | Off |
| Trusted listener | Listener permissions with an explicit grant for eligible requests | On |
| Moderator | Listener permissions, review decisions and staff import diagnostics | Off |
| Administrator | Moderator permissions, account management, settings and import checks | Off |

Trusted listener uses the listener role with an automatic approval grant. You can change that grant independently for any enabled member. Select **Review changes**, verify the account, preset, approval and [request limit](requests.md#request-limits-and-approval), then select **Save access**. Changes sign the member out on all devices. If another administrator edited the same account, refresh and review the latest values before saving again.

To suspend access, select **Disabled** under **Account access** and confirm the change. Disabling preserves the role and request limit and removes automatic approval. Re-enable and save the account before editing any other permissions. Grant automatic approval again only if appropriate. Disabling or demoting an administrator also revokes their pending invitations.

## Request permissions

In **My Requests → Request policy**, a recently signed-in administrator can set the default rolling seven-day allowance and manage automatic approval for enabled accounts, including their own. Changing your own grant signs you out. Use **People** to set an individual allowance for another member.

The [notification inbox](notifications.md) shows updates for your requests and current follows. Staff can see sanitized [Import Assistance](import-assistance.md) diagnostics. Only administrators can scan the queue or repeat a read-only request or import check. Saving **Notifications → Alert settings** requires an administrator sign-in within the last five minutes.

## Session controls

- The server stores Argon2id password hashes with random salts and digests of opaque session and invitation tokens. Password hashing uses 19 MiB, two passes and one lane, with up to four concurrent operations.
- Under HTTPS the server uses a Secure, HttpOnly, SameSite=Lax host-only cookie. Plain HTTP development uses a different cookie on loopback. Require the exact configured origin, JSON requests and the current session's CSRF token for authenticated changes.
- Sign-in rotates the current session. Sign-out invalidates that session. **My account** requires the current password to change it, invalidates all existing sessions for that account and issues a new session. Sessions expire after 30 minutes idle or seven days in total. Polling the session endpoint does not refresh idle time.
- Per-route throttles limit signup, login and password changes to 12 attempts per source address per minute. Login also permits six attempts per case-insensitive username per minute across addresses. Counters are process-local. A proxy can cause multiple clients to share the same address limit. Protect the proxy and disable sensitive header, query and body logging.

## Recover an existing administrator

Recovery requires local control of the service account. The web API has no recovery endpoint. This command changes only the selected enabled administrator's password. It signs out **every account**, cancels **all outstanding invitations** and moves queued or leased submission jobs to review. Recovery disables Discord delivery, cancels queued alerts and marks in-flight sends uncertain. It preserves account roles, provider credentials, library settings and local housekeeping. It cannot create an account, promote a listener or reopen bootstrap.

1. Stop Lidseerr and any automatic restarts. Take an encrypted, consistent backup of the stopped data directory. Retain provider credential files separately. Confirm the database belongs to the service account and grants no group or other access.
2. From the checkout root, run the following command in a trusted interactive terminal as the service account. Replace `operator` with the existing administrator username.

   ```sh
   node server/recover.mts operator
   ```

3. Enter the new password twice at the hidden prompts. Piped input and password arguments are rejected. The command requires the current version 6 schema, exclusive access and successful SQLite consistency checks. It does not run database migrations. An invalid account, interrupted prompt or audit failure leaves the transaction uncommitted.
4. Restart with `LIDARR_SUBMISSION_URL` and `DISCORD_WEBHOOK_FILE` unset, sign in again and check **Activity** for the recovery event. Issue replacement invitations only as needed. Review permissions and reconcile outstanding work with Lidarr and the staff channel before enabling either integration again. Read-only progress checks can still verify imports. Recovery never replays a submission or uncertain alert.

The application and recovery process coordinate through SQLite locking on the sibling `lidseerr.sqlite.lock` file. The file may remain after shutdown. The operating system releases its lock when the owner exits. Never delete it to bypass a running process. If recovery fails, check that the service has stopped, the private data directory and build version match, the administrator is enabled and the password entries match. Preserve the original database if a consistency check fails.

## Verification

After building, run `node --test server/app.test.mts server/recover.test.mts server/request-flow.test.mts server/member-policy.test.mts server/notifications.test.mts`. These tests use isolated accounts and databases, including concurrent redemptions, unauthorized requests, session rotation, policy changes, recovery rollback and startup exclusion.
