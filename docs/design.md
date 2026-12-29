# Lidseerr product and architecture

Status | Accepted v0.1 design, implementation pending
--- | ---
Primary user | A listener with access to a shared music library
First end-to-end goal | Request one album and verify its import without changing other albums

## Listener experience

A listener searches for an artist, opens their discography and selects an album. The album page shows the cover when available, artist credit, year, release type, track list when available, and current library status. Direct album search leads to the same page. Show identifying details for similar names and never select an ambiguous match automatically.

Offer one primary action based on the latest known state.

| Situation | Action |
| --- | --- |
| Missing, no active request | Request album |
| Missing tracks | Request completion or follow an existing request |
| Someone already requested it | Follow progress without consuming quota |
| Already imported | Show **In Lidarr** and hide the request button |
| Library check failed | Show last check time and retry |

**My requests** shows requests and follows, a timestamped history, and any public decision reason. A listener may withdraw a pending request with no other followers or unfollow a shared one. Withdrawal never removes music or reverses a Lidarr operation. Keep other listeners' identities private. All core screens should work on a phone with keyboard and screen reader support.

Start with albums and EPs supported by the configured metadata profile. A request targets a [MusicBrainz release group](https://musicbrainz.org/doc/Release_Group), so different editions share a request. Explain that the edition depends on Lidarr. Defer individual tracks, exact editions, artist-wide monitoring and bulk requests.

## Administration

- A single-use setup secret protects first account creation. The wizard tests one Lidarr connection, loads root folders and quality and metadata profiles, and saves validated defaults. Show the detected version and last successful sync.
- Start with invite-only local accounts. Listeners request and follow. Moderators approve, decline with a reason, and retry failed requests. Administrators manage users, settings and integrations. Auto-approval is a separate permission, off by default.
- Apply a configurable rolling seven-day limit to new requests per listener, including auto-approved ones. Show the remaining allowance before submission. Count submissions even after withdrawal or decline. Reject duplicates before charging quota.
- The review queue shows age, artist, album, requester, latest check and any action needed. Record who approved, declined or retried. Keep technical diagnostics separate from public messages.
- Include in-app updates and an optional Discord webhook for a private staff channel. Send album, event and a link. Omit listener identity and raw error text. Delivery failure must never retry a Lidarr operation.

## Import Assistance is required for v0.1

[Issue #42](https://github.com/cryptnetworks/Lidseerr/issues/42) tracks the dedicated dashboard. A completed download with a confirmed matching hold suspends acquisition retries. Listeners see **Import under review**. Staff see a sanitized reason, monitored and detected editions, mapped track counts, last observation and guidance.

Administrators open Lidarr to resolve the issue, then request a fresh verification. A corrected preview moves to **Ready for review**. Only full library coverage for the original trusted target can transition the hold to **Verified** and notify followers. Preserve the target across restart and audit each check. Changed or missing evidence requires review. Do not add a force-complete action.

The [local administrator preview](../tools/import-assistance/README.md) proves this workflow before shared authentication and request binding. Release acceptance includes the incomplete deluxe album scenario, access controls, restart, outage and recovery tests.

## How a request progresses

Keep moderation, processing and library evidence separate. A search may finish without finding anything. A manual import may satisfy a request without any search.

| Dimension | Values and evidence |
| --- | --- |
| Decision | Pending, approved, declined or withdrawn. Only approval permits automated changes. |
| Processing | Queued, submitted, waiting for files, needs attention or finished. Show downloading only with matching active queue evidence. |
| Library | Unknown, missing, partial or imported. A complete import requires a known nonempty track list for the selected release and a file for every expected track. Ambiguous release mappings stay unknown. |

Show the last successful observation time. Preserve the original completion event if files later disappear, update the library badge and allow a fresh request. Never silently reacquire removed music. Reserve **Available to play** for a future check against the listener's media server.

## Architecture and stack

The [selective Seerr reuse decision](frontend-reuse.md) covers presentation only. Keep authorization, sessions, API contracts and music workflows local.

Run one application process serving the compiled web client, REST API and background worker. A single container and one persistent local volume should be enough alongside an existing Lidarr instance.

| Layer | Selected technology | Reason |
| --- | --- | --- |
| Client | React 19, TypeScript, Vite, React Router, TanStack Query, Tailwind CSS, Headless UI, Heroicons, React Intl | Static assets, responsive screens and cached status queries |
| Server | Node.js 24 LTS, strict TypeScript, Fastify, JSON Schema and OpenAPI | One language across the app, validated boundaries and a documented REST API |
| Storage | SQLite via better-sqlite3 in WAL mode, Drizzle and versioned SQL migrations | Transactional writes, no separate database service for a single replica |
| Background work | SQLite jobs with leases, bounded retries and backoff | Work survives restarts without Redis |
| Tooling | pnpm workspace, Vitest, Playwright, GitHub Actions | Shared lockfile, integration tests and browser coverage |
| Distribution | Non-root Docker image for amd64 and arm64, Compose example | Straightforward installation on home servers and NAS hosts |

Use pnpm with a committed lockfile, ESLint and Prettier. Validate both native SQLite and Argon2id dependencies on linux/amd64 and linux/arm64 before release. Use Node’s built-in test runner for dependency-free integration probes. The full application uses Vitest and Playwright.

The cost of this choice is a single writable instance on local storage. Revisit PostgreSQL when concurrent writers or multiple replicas become a real requirement.

### Boundaries and data

- The browser calls same-origin /api/v1 endpoints for sessions, search, albums, requests, moderation and settings. Generate client types from the API contract. Keep Lidarr credentials on the server.
- The request service owns permissions, quota, decisions and events. In one write transaction, enforce quota, insert a request or follow, append the event and enqueue any approved work. A partial unique index permits one active request per release group. A unique follower pair prevents duplicate subscriptions.
- Store users, sessions, invites, integration settings, album snapshots, requests, followers, events and jobs. Persist stable external IDs separately from Lidarr's local numeric IDs. Keep a display snapshot so history survives metadata outages.
- Only the Lidarr adapter knows upstream payloads. Use Lidarr lookup first with a short cache and bounded concurrency. Do not require a separate music service account. Keep provider lookup failure distinct from zero results.
- A worker leases each job, performs network calls outside database transactions, and persists outcomes. Use separate job keys for submission, reconciliation and notifications. Poll active requests more frequently than library refreshes. Expose worker health, backlog and last sync to administrators.

### Lidarr contract to verify

The [API documentation](https://lidarr.audio/docs/api/) and [upstream OpenAPI specification](https://github.com/Lidarr/Lidarr/blob/develop/src/Lidarr.Api.V1/openapi.json) identify candidate endpoints. Pin a tested release and record sanitized fixtures before declaring compatibility. The development schema alone cannot establish runtime behavior.

1. Resolve artist and album through artist/lookup and album/lookup. Verify that the external album identifier maps to a release group and round-trips on the tested version.
2. On approval, re-read the library and configured profiles. Finish immediately if already complete. For an existing artist preserve path, profiles, tags and unrelated monitoring. For a new artist verify that adding the album leaves other albums unmonitored. Stop for review if the operation would broaden scope.
3. Use album creation or targeted monitoring as appropriate and issue one album-scoped search through command if needed. Verify whether creation already initiates a search. Never fall back to an artist-wide search.
4. Reconcile using album, track, trackfile, queue and command evidence. Retry transient reads with backoff. After an ambiguous write timeout, check upstream state before retrying. If search acceptance cannot be established, require review. Do not promise exactly-once external calls.
5. Keep unmatched searches in waiting status with a visible last check. Flag invalid credentials, incompatible profiles or persistent sync failures for staff. Never infer import from command success or queue disappearance.

## Security and operations

See the [security architecture](security-architecture.md) and [threat model and verification plan](security-verification.md) for required controls, assumptions and residual risks.

Use Argon2id for passwords, expiring single-use hashed invitations, revocable server sessions and HttpOnly SameSite cookies with Secure under HTTPS. Require HTTPS for remote access. Validate origin and CSRF tokens on writes. Rate-limit login, lookup and request creation. Enforce role and object access on every route.

Allow private LAN Lidarr hosts through explicit administrator configuration. Restrict upstream requests to configured destinations and fixed paths, disable redirects, enforce timeouts and response size limits, and never forward credentials to artwork hosts. Encrypt stored integration secrets with an established authenticated encryption library and a separate mounted key. Redact credentials, cookies and webhook URLs from logs. Protect backups and retain the key separately.

Ship a SQLite-aware backup and restore procedure, test migrations against a restored copy, and document rollback using the previous image and pre-upgrade backup. Run formatting, lint, type checks, tests, build, secret detection, CodeQL and dependency checks on pull requests. Scan release images, generate an SBOM, sign images and publish provenance. Verify both architectures before claiming support.

## Delivery order and acceptance

The security architecture applies to all milestones. Keep disposable integration probes outside shipped application code.

1. **Lidarr compatibility test.** Use an isolated disposable instance and test library. Compare before and after state for new and existing artists, excluded EPs, partial albums and already imported albums. Confirm no unrelated changes and no broad searches. Record the version and remaining limitations.
2. **One complete request.** Build setup, login, search, album detail, approval, submission and status. Demonstrate a real import in the isolated library. Test a search with no result and a manual import. Neither a mock response nor a successful command proves import.
3. **Shared household beta.** Add invitations, quotas, following, moderation history, notifications and recovery. Test simultaneous submissions, forbidden access, restart after upstream acceptance, stale data, webhook outage and backup restoration. Verify the mobile flow from invite to completion.
4. **Later releases.** Prioritize Plex and Jellyfin login and library checks, Navidrome playback links, OIDC, discovery feeds and artist subscriptions based on user demand. Keep playback, indexer configuration and download management outside Lidseerr.
