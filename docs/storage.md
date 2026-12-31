# Request storage and worker operations

## Installation and upgrades

Run one Lidseerr process with its SQLite files on local storage. Use `pnpm init-db` once for a new installation. A missing database stops startup. Before upgrading from schemas 1–10, stop the application and back up the complete private data directory. Startup migrates the database to schema 11, preserving accounts, session digests, invitations, requests, holds and audit events. Review [event expiry](audit.md) before the first run.

Schema 11 adds a [single playback selection](platform.md), pending user invitations bound to the selected server and provider identity links for [imported users](provisioning.md). On startup the server checks persisted and operator-configured libraries. Multiple selections require an administrator decision. No accounts are automatically linked or imported.

Schema 10 adds role defaults, per-member permissions, profile and layout preferences, request rules, edition guards, queue estimates, transfer history, watchlists, restrictions, issue threads, personal alerts, account email, job controls and per-library scan indexes. The migration preserves existing requests. It does not enable account email, media scans, new delivery targets or additional network permissions. Use an image compatible with the stored schema. Before rollback, restore both the old database and its matching credential files.

Schema 9 adds `managed_connections.publicHost` for the exact approved public HTTPS domain and `metadata_settings.search` for optional MusicBrainz search. The migration leaves the domain empty and search disabled. Existing grants, private connections and artist and album metadata choices stay unchanged. To return to schema 8, restore the complete pre-upgrade snapshot with the previous build.

Schema 8 adds managed service connections, persistent disconnects, global preferences, metadata choices, channel delivery and Web Push. Existing operator connections continue to work. External notification agents start disabled. Review any previously enabled operator webhook separately.

Schema 7 retires setup codes. If nobody claimed the installation, isolate the host before starting it and follow the [local first sign-in](authentication.md#first-sign-in) with the existing database, even if the old code expired. Initialization no longer creates a code file. Lidseerr ignores any old `setup-code` file in the data directory. You can remove that file manually.

## Backup and restore

Run the [disposable backup and rollback rehearsal](restore-drill.md) before upgrades.

- Stop Lidseerr. Back up the entire `LIDSEERR_DATA` directory, including `lidseerr.sqlite`, any SQLite sidecars and **the matching `managed-credentials/` directory**. Preserve ownership and permissions. Retain operator settings and external credential files separately. Encrypt backups and restrict access.
- Managed keys, complete channel configurations and browser push keys are private files in plaintext. SQLite stores opaque handles, service URLs and configuration metadata. Protect the service account and host. A database alone cannot restore these credentials. Mismatched, missing or unsafe files can block startup or delivery.
- Restore one snapshot into an empty private directory on the matching build. Keep network access isolated, automatic restarts off and both `LIDARR_SUBMISSION_URL` and `DISCORD_WEBHOOK_FILE` unset. Saved notification agents and public HTTPS connections can resume **without** environment variables. For a claimed installation, run [offline recovery](authentication.md#recover-an-existing-administrator) before starting a restored copy to revoke sessions and invitations, pause submissions and disable external alerts. Review saved destinations, DNS approvals and MusicBrainz settings and reconcile work completed since the snapshot before reconnecting. A restored queue may contain already delivered work.
- Schema changes use one transaction. Unknown versions stop startup and migration failures roll back. To revert an upgrade, preserve the failed installation and restore the entire pre-upgrade snapshot with the previous build. Follow that build’s recovery procedure.

## Data rules

- A single settings row tracks the revision, weekly quota, selected Lidarr profile and root folder IDs and whether the administrator finished the wizard. This flag is independent of the permanent first-account lock.
- The member_policy table records the edit revision and optional individual allowance. Existing members inherit the default. A custom null allowance is explicitly unlimited.
- The service_health table records normalized checks and the active credential slot for a destination. Keep the corresponding file and environment configuration available for recovery. See [administration](administration.md).
- The connections table records a destination digest, provider version, library ID, display summary and verification revision. Re-saving identical Lidarr choices preserves that revision. Changing the destination, including switching between public and private DNS, invalidates the previous selection. The managed_connections table stores the nonsecret base URL, HTTP or public HTTPS approval and private file handle. A disconnect suppresses old operator defaults. Each save checks the current revision and commits the new settings and audit event together. See [connection setup](media-libraries.md) for pinning and upgrade behavior.
- Each request references a display snapshot with its release group, external artist identifier, optional Lidarr album ID and observation time. A composite foreign key prevents binding it to a snapshot for another release group.
- The release group key is case-insensitive. Pending and approved requests stay unique until finished, including requests held for review. Withdrawal, decline or completion frees the key while preserving the record. Following the same request twice violates the follower primary key.
- The [request service](requests.md) counts each owner's new requests over a rolling seven days, including declined and withdrawn records. Following costs nothing. A null limit means unlimited and zero prevents new requests. Auto-approval requires a separate grant per account.
- Request context records the verified destination scope, verification timestamp, release type and approval details. Public history omits identities. Private audit records identify the actor. Approval commits the decision, history, inbox updates, audit event and one generation-1 submission job together.

## Background jobs

Housekeeping runs hourly by default. Administrators can select 15, 30 or 60 minutes under **Settings → Jobs & Cache**. The `job_controls` row stores the cadence, next due time, most recent successful run and queued manual job. A pending manual run can be cancelled. Housekeeping removes expired sessions, expired user invitations and old completed housekeeping jobs. Housekeeping retries transient failures after 1, 2, 4 and 8 seconds, up to five attempts.

Lidarr writes are off by default. Approved requests can still be checked against the library. **Enabling the submission worker can process previously queued approvals.** Offline [administrator recovery](authentication.md) moves queued and leased submission jobs to review.

Jobs are unique by kind, request and generation. The submission worker claims a 60-second lease, performs network operations outside transactions and rechecks authority before each write. It records intent in `submission_steps` before dispatch and stores receipt IDs when available. Interrupted leases and uncertain writes trigger read-only reconciliation. Missing proof requires review. Never replay a submission or assume a completed search proves import.

## Progress and alerts

With Lidarr configured, the monitor checks up to five due approved requests per ten-second poll. It skips leased submissions and shares one queue snapshot per batch. Active checks default to one minute and finished requests to six hours. **Settings → Jobs & Cache** changes those intervals while preserving overdue work. Slow responses and backlogs can delay checks. Failures retain the last successful observation. A failed check or a gap longer than two check intervals marks saved progress stale. Administrators may repeat a read-only check from **Delivery** or [Import Assistance](import-assistance.md).

`request_progress` retains the last attempt, successful check, next due time, coverage, local album ID, download fingerprint and any linked hold. Verified completion stays in history if a later check finds missing tracks. A new request requires a fresh eligibility check.

[Notifications](notifications.md) commit with the request change. Enabled channels capture the destination revision in `channel_delivery`. Operator Discord alerts use a separate queue. An explicit rate-limit refusal permits bounded retries. An interrupted or ambiguous send stays uncertain. Delivery failures cannot requeue Lidarr work.

## Diagnostics

- `GET /health` checks application liveness. `GET /ready` returns only a boolean `ready` property and HTTP 503 if housekeeping cannot poll storage or has gone 15 seconds without a successful poll. It does not verify submission progress or external availability.
- [Service health](administration.md) gives staff a read-only summary of worker, import and alert status. Administrators also have tests and key rotation.
- `GET /api/v1/jobs` requires an administrator session and returns readiness plus aggregate queued, leased, failed and review counts. A queued job may still be waiting for its due time. Investigate failed jobs before rescheduling. Review uncertain actions against authoritative upstream state first. Individual alert counts appear under **Settings → Notifications**.
- Worker diagnostics allow only a fixed event name, operation kind, attempt count and outcome. Handler exceptions, payloads, identities, paths and secrets are excluded. Apply the deployment retention policy to process logs.

## Verification

After `pnpm build`, run `node --test server/database.test.mts server/requests.test.mts server/request-flow.test.mts server/jobs.test.mts server/submission.test.mts server/submission-worker.test.mts server/assistance.test.mts server/notifications.test.mts server/channels.test.mts server/connection-store.test.mts`. These isolated tests cover migrations, concurrent requests, quota and decision races, rollback, leases, scoped submission, import evidence and independent alert delivery.
