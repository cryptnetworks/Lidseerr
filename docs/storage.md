# Request storage and worker operations

## Installation and upgrades

Run one Lidseerr process with its SQLite files on local storage. Use `pnpm init-db` once for a new installation. A missing database stops startup. For an existing version 1 or 2 installation, stop the application and take a consistent, encrypted backup of its complete private data directory before starting the new build. Keep secrets outside the repository. The database upgrades automatically to version 3 when opened. Existing accounts, session digests, invitations, holds and audit events stay in place.

All schema steps run under one SQLite write transaction. Unknown versions fail closed and a migration error rolls back its changes. Check the error locally, correct the underlying problem and retry. To revert a successful upgrade, stop the app, preserve the upgraded directory for investigation and restore the complete pre-upgrade directory into an empty location using the previous build. Never mix database, WAL or shared-memory files from different snapshots. Invalidate restored sessions and outstanding account invitations before exposing the restored service. Review any state that changed after the backup.

## Data rules

- A single settings row tracks the revision, weekly quota, selected Lidarr profile and root folder IDs and whether the administrator finished the wizard. This flag is independent of the permanent first-account lock.
- The connections table records a destination digest, provider version, library ID, display summary and verification time. Changing the destination invalidates the previous selection. Credentials remain in operator-owned files. Each save checks the current revision and commits the new settings and audit event together. See [connection setup](media-libraries.md) for pinning and upgrade behavior.
- Each request references a display snapshot with its release group, external artist identifier, optional Lidarr album ID and observation time. A composite foreign key prevents binding it to a snapshot for another release group.
- The release group key is case-insensitive. Pending and approved requests stay unique until finished, including requests held for review. Withdrawal, decline or completion frees the key while preserving the record. Following the same request twice violates the follower primary key.
- These constraints support the upcoming request service. Quotas, permissions, moderation and creation of related events and jobs still need to be applied together by that service.

## Background jobs

The worker currently runs hourly local housekeeping. It removes expired sessions, expired user invitations and old completed housekeeping jobs. It preserves first-run invitations for local renewal. Deployment does not enable outbound submissions, notifications or automatic retries against Lidarr.

The queue stores one operation per kind, request and generation. A generation identifies an approval, a reconciliation check or a notification event. Enqueue the operation in the same transaction as its source event. Repeating an enqueue preserves the earlier operation and its outcome. Workers claim jobs under a short write transaction and release the database before invoking a handler. Only the current lease can complete an operation within its 60-second window.

An interrupted check becomes retryable after lease expiry and a delay. Retry delays are 1, 2, 4 and 8 seconds, with a maximum of five attempts. Polling may add latency. An uncertain submission enters review immediately. Future outbound handlers must check authority and current target state on each attempt, finish within the lease and handle duplicate delivery safely.

## Diagnostics

- `GET /health` checks application liveness. `GET /ready` returns only a boolean `ready` property and HTTP 503 if the worker cannot poll storage or has gone 15 seconds without a successful poll. External service availability is checked separately.
- `GET /api/v1/jobs` requires an administrator session and returns readiness plus aggregate queued, leased, failed and review counts. A queued job may still be waiting for its due time. Investigate failed jobs before rescheduling. Review uncertain actions against authoritative upstream state first.
- Worker diagnostics allow only a fixed event name, operation kind, attempt count and outcome. Handler exceptions, payloads, identities, paths and secrets are excluded. Apply the deployment retention policy to process logs.

## Verification

After `pnpm build`, run `node --test server/database.test.mts server/requests.test.mts server/jobs.test.mts`. These use disposable databases and cover upgrades, rollback, concurrent SQLite writers, stale workers, retry exhaustion, redaction and authorization. They do not contact a media server.
