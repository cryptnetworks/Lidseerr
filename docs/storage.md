# Request storage and worker operations

## Installation and upgrades

Run one Lidseerr process with its SQLite files on local storage. Use `pnpm init-db` once for a new installation. A missing database stops startup. Before upgrading from versions 1–3, stop the application and take a consistent, encrypted backup of its complete private data directory. Keep secrets outside the repository. The database upgrades automatically to version 4 when opened. Existing accounts, session digests, invitations, holds and audit events stay in place.

All schema steps run under one SQLite write transaction. Unknown versions fail closed and a migration error rolls back its changes. Check the error locally, correct the underlying problem and retry. To revert a successful upgrade, stop the app, preserve the upgraded directory for investigation and restore the complete pre-upgrade directory into an empty location using the previous build. Never mix database, WAL or shared-memory files from different snapshots. Invalidate restored sessions and outstanding account invitations before exposing the restored service. Review any state that changed after the backup.

## Data rules

- A single settings row tracks the revision, weekly quota, selected Lidarr profile and root folder IDs and whether the administrator finished the wizard. This flag is independent of the permanent first-account lock.
- The connections table records a destination digest, provider version, library ID, display summary and verification time. Changing the destination invalidates the previous selection. Credentials remain in operator-owned files. Each save checks the current revision and commits the new settings and audit event together. See [connection setup](media-libraries.md) for pinning and upgrade behavior.
- Each request references a display snapshot with its release group, external artist identifier, optional Lidarr album ID and observation time. A composite foreign key prevents binding it to a snapshot for another release group.
- The release group key is case-insensitive. Pending and approved requests stay unique until finished, including requests held for review. Withdrawal, decline or completion frees the key while preserving the record. Following the same request twice violates the follower primary key.
- The [request service](requests.md) counts each owner's new requests over a rolling seven days, including declined and withdrawn records. Following costs nothing. A null limit means unlimited and zero prevents new requests. Auto-approval requires a separate grant per account.
- Request context records the verified destination scope, verification timestamp, release type and approval details. Public history omits identities. Private audit records identify the actor. Approval commits the decision, history, audit event and one generation-1 submission job together.

## Background jobs

Hourly housekeeping removes expired sessions, expired user invitations and old completed housekeeping jobs. It preserves first-run invitations for local renewal. Housekeeping retries transient failures after 1, 2, 4 and 8 seconds, up to five attempts.

Submission is off by default. Approvals accumulate in the queue. **Enabling the submission worker can process previously queued approvals.** Leave `LIDARR_SUBMISSION_URL` unset during restore and reconcile outstanding work before enabling it. Offline [administrator recovery](authentication.md) moves queued and leased outbound jobs to review.

Jobs are unique by kind, request and generation. The submission worker claims a 60-second lease, performs network operations outside transactions and rechecks authority before each write. It records intent in `submission_steps` before dispatch and stores receipt IDs when available. Interrupted leases and uncertain writes trigger read-only reconciliation. Missing proof requires review. Never replay a submission or assume a completed search proves import. Automatic follow-up polling and notifications remain pending.

## Diagnostics

- `GET /health` checks application liveness. `GET /ready` returns only a boolean `ready` property and HTTP 503 if housekeeping cannot poll storage or has gone 15 seconds without a successful poll. It does not verify submission progress or external availability.
- `GET /api/v1/jobs` requires an administrator session and returns readiness plus aggregate queued, leased, failed and review counts. A queued job may still be waiting for its due time. Investigate failed jobs before rescheduling. Review uncertain actions against authoritative upstream state first.
- Worker diagnostics allow only a fixed event name, operation kind, attempt count and outcome. Handler exceptions, payloads, identities, paths and secrets are excluded. Apply the deployment retention policy to process logs.

## Verification

After `pnpm build`, run `node --test server/database.test.mts server/requests.test.mts server/request-flow.test.mts server/jobs.test.mts server/submission.test.mts server/submission-worker.test.mts`. These isolated tests cover migrations, concurrent requests, quota and decision races, rollback, leases, scoped submission and ambiguous outcomes.
