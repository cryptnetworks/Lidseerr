# Request storage and worker operations

## Installation and upgrades

Run one Lidseerr process with its SQLite files on local storage. Use `pnpm init-db` once for a new installation. A missing database stops startup. Before upgrading from versions 1–6, stop the application and take a consistent, encrypted backup of its complete private data directory. Keep secrets outside the repository. The database upgrades automatically to version 7 when opened. Existing accounts, session digests, member invitations, requests, holds and audit events stay in place. Schema 5 introduced request progress, inbox and alert tables. Schema 6 added member policy overrides and service health. Review [event expiry](audit.md) and back up any required historical evidence before the first run.

Schema 7 retires setup codes. If nobody claimed the installation, isolate the host before starting it and follow the [local first sign-in](authentication.md#first-sign-in) with the existing database, even if the old code expired. Initialization no longer creates a code file. Lidseerr ignores any old `setup-code` file in the data directory. You can remove that file manually.

All schema steps run under one SQLite write transaction. Unknown versions fail closed and a migration error rolls back its changes. Check the error locally, correct the underlying problem and retry. To revert a successful upgrade, stop the app, preserve the upgraded directory for investigation and restore the complete pre-upgrade directory into an empty location using the previous build. Never mix database, WAL or shared-memory files from different snapshots. Invalidate restored sessions and outstanding account invitations before exposing the restored service. Review any state that changed after the backup.

## Data rules

- A single settings row tracks the revision, weekly quota, selected Lidarr profile and root folder IDs and whether the administrator finished the wizard. This flag is independent of the permanent first-account lock.
- The member_policy table records the edit revision and optional individual allowance. Existing members inherit the default. A custom null allowance is explicitly unlimited.
- The service_health table records normalized checks and the active credential slot for a destination. Keep the corresponding file and environment configuration available for recovery. See [administration](administration.md).
- The connections table records a destination digest, provider version, library ID, display summary and verification revision. Re-saving identical Lidarr choices preserves that revision. Changing the destination invalidates the previous selection. Credentials remain in operator-owned files. Each save checks the current revision and commits the new settings and audit event together. See [connection setup](media-libraries.md) for pinning and upgrade behavior.
- Each request references a display snapshot with its release group, external artist identifier, optional Lidarr album ID and observation time. A composite foreign key prevents binding it to a snapshot for another release group.
- The release group key is case-insensitive. Pending and approved requests stay unique until finished, including requests held for review. Withdrawal, decline or completion frees the key while preserving the record. Following the same request twice violates the follower primary key.
- The [request service](requests.md) counts each owner's new requests over a rolling seven days, including declined and withdrawn records. Following costs nothing. A null limit means unlimited and zero prevents new requests. Auto-approval requires a separate grant per account.
- Request context records the verified destination scope, verification timestamp, release type and approval details. Public history omits identities. Private audit records identify the actor. Approval commits the decision, history, inbox updates, audit event and one generation-1 submission job together.

## Background jobs

Hourly housekeeping removes expired sessions, expired user invitations and old completed housekeeping jobs. Housekeeping retries transient failures after 1, 2, 4 and 8 seconds, up to five attempts.

Lidarr writes are off by default. Approved requests can still be checked against the library. **Enabling the submission worker can process previously queued approvals.** Leave both `LIDARR_SUBMISSION_URL` and `DISCORD_WEBHOOK_FILE` unset during restore. Reconcile outstanding work before enabling either. Offline [administrator recovery](authentication.md) moves queued and leased submission jobs to review and disables Discord delivery.

Jobs are unique by kind, request and generation. The submission worker claims a 60-second lease, performs network operations outside transactions and rechecks authority before each write. It records intent in `submission_steps` before dispatch and stores receipt IDs when available. Interrupted leases and uncertain writes trigger read-only reconciliation. Missing proof requires review. Never replay a submission or assume a completed search proves import.

## Progress and alerts

With Lidarr configured, the monitor checks up to five due approved requests per ten-second poll. It skips leased submissions and shares one queue snapshot per batch. Active checks are due after one minute and finished requests after six hours. Slow responses and backlogs can delay checks. Failures retain the last successful observation. A failed check or a gap longer than two check intervals marks saved progress stale. Administrators may repeat a read-only check from **Delivery** or [Import Assistance](import-assistance.md).

`request_progress` retains the last attempt, successful check, next due time, coverage, local album ID, download fingerprint and any linked hold. Verified completion stays in history if a later check finds missing tracks. A new request requires a fresh eligibility check.

[Notifications](notifications.md) commit with the request change. Discord staff alerts default to disabled and use their own queue. An explicit rate-limit refusal permits bounded retries. An interrupted or ambiguous send stays uncertain. Delivery failures cannot requeue Lidarr work.

## Diagnostics

- `GET /health` checks application liveness. `GET /ready` returns only a boolean `ready` property and HTTP 503 if housekeeping cannot poll storage or has gone 15 seconds without a successful poll. It does not verify submission progress or external availability.
- [Service health](administration.md) gives staff a read-only summary of worker, import and alert status. Administrators also have tests and key rotation.
- `GET /api/v1/jobs` requires an administrator session and returns readiness plus aggregate queued, leased, failed and review counts. A queued job may still be waiting for its due time. Investigate failed jobs before rescheduling. Review uncertain actions against authoritative upstream state first. Discord counts appear separately in **Notifications → Alert settings**.
- Worker diagnostics allow only a fixed event name, operation kind, attempt count and outcome. Handler exceptions, payloads, identities, paths and secrets are excluded. Apply the deployment retention policy to process logs.

## Verification

After `pnpm build`, run `node --test server/database.test.mts server/requests.test.mts server/request-flow.test.mts server/jobs.test.mts server/submission.test.mts server/submission-worker.test.mts server/assistance.test.mts server/notifications.test.mts`. These isolated tests cover migrations, concurrent requests, quota and decision races, rollback, leases, scoped submission, import evidence and independent alert delivery.
