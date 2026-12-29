# Lidseerr product and architecture

| Status                | v0.1 scope and design, implementation in progress. The maintainer accepted D1–D7 for development in the #3 decision record. |
| --------------------- | ---------------------------------------------------------------------------------------------------- |
| Primary user          | A listener with access to a shared music library                                                     |
| First end-to-end goal | Request one album and verify its import without changing other albums                                |

The [administration guide](administration.md) covers member presets, per-account limits, integration checks and [audit history](audit.md).

## One album from invitation to import (#1)

This is the release target. [Requests and moderation](requests.md) work with Lidarr writes disabled. The monitor can track an approved request through manual import while submission stays paused. A live end-to-end import still requires verification in an isolated library.

1. The administrator claims the local installation, verifies the Lidarr destination, sets the allowed profiles and rolling quota, and issues an individual, expiring invitation. A listener redeems it once, chooses local credentials and signs in.
2. The listener browses Discover or searches, distinguishes same-name artists and selects an album or eligible EP. The server resolves its release group and checks coverage and existing requests. Only a new eligible submission consumes quota.
3. The moderator checks the album, requester, eligibility and latest observation. Approval queues scoped work. Decline ends the request with a listener-safe reason. A stale decision or changed configuration requires a fresh review. Explicit auto-approval still performs the same eligibility checks.
4. The worker checks the target again before a change, then reconciles the result. When an edition mismatch stalls import, listeners see **Import under review**. Only staff see the diagnostic. The administrator fixes it in Lidarr and rechecks it in Lidseerr.
5. Only verified, complete file coverage finishes the request. Notify the requester and followers individually. Neither another listener's identity nor the download path belongs in a public status.

## Listener experience

A listener searches for an artist, opens their discography and selects an album. The album page shows the cover when available, artist credit, year, release type, track list when available, and current library status. Direct album search leads to the same page. Show identifying details for similar names and never select an ambiguous match automatically.

Offer one primary action based on the latest known state.

| Situation                    | Action                                           |
| ---------------------------- | ------------------------------------------------ |
| Missing, no active request   | Request album                                    |
| Missing tracks               | Request completion or follow an existing request |
| Someone already requested it | Follow progress without consuming quota          |
| Already imported             | Show **In Lidarr** and hide the request button   |
| Library check failed         | Show last check time and retry                   |

**My Requests** shows requests and follows, a timestamped history, and any public decision reason. A listener may withdraw a pending request with no other followers or unfollow a shared one. Withdrawal never removes music or reverses a Lidarr operation. Keep other listeners' identities private. All core screens should work on a phone with keyboard and screen reader support.

Start with albums and EPs supported by the configured metadata profile. A request targets a [MusicBrainz release group](https://musicbrainz.org/doc/Release_Group), so different editions share a request. Explain that the edition depends on Lidarr. Defer individual tracks, exact editions, artist-wide monitoring and bulk requests.

## Administration

- The operator creates the first administrator through [direct loopback setup](authentication.md#first-sign-in) on an isolated host. The wizard tests one Lidarr connection, loads root folders and quality and metadata profiles, and saves validated defaults. Show the detected version and last successful sync.
- Local accounts are invite-only. Listeners request and follow. Moderators and administrators can approve or decline. Declines require a public reason. Administrators manage users, settings and integrations. Auto-approval is a separate permission, off by default.
- Apply a configurable rolling seven-day limit to new requests per listener, including auto-approved ones. Show the remaining allowance before submission. Count submissions even after withdrawal or decline. Reject duplicates before charging quota.
- Staff see pending items in **Review queue** and approved work in **Delivery**. Both show the requester and original observation time. Private audit events identify the decision maker. Listeners see only the public decision reason and progress. Manual submission retries remain disabled.
- [Notifications](notifications.md) reach the requester and current followers on a decision, persistent hold and verified completion or recovery. Optional Discord staff alerts default to off. They describe only the hold or recovery event. The default hold delay is 15 minutes.

## Import Assistance is required for v0.1

[Issue #42](https://github.com/cryptnetworks/Lidseerr/issues/42) tracks the dedicated dashboard. A completed download with a confirmed matching hold suspends acquisition retries. Listeners see **Import under review**. Staff see a sanitized reason, monitored and detected editions, mapped track counts, last observation and guidance.

Administrators open Lidarr to resolve the issue, then request a fresh verification. A corrected preview moves to **Ready for review**. Only full library coverage for the original trusted target can transition the hold to **Verified** and notify followers. Preserve the target across restart and audit each check. Changed or missing evidence requires review. Do not add a force-complete action.

The [integrated dashboard](import-assistance.md) links eligible holds to approved requests by destination, album and download evidence. Unrelated queue items can still appear in a staff scan. Ambiguous matches stay unresolved. Release acceptance includes the incomplete deluxe album scenario, access controls, restart, outage and recovery tests.

## How a request progresses

Keep moderation, processing and library evidence separate. A search may finish without finding anything. A manual import may satisfy a request without any search.

| Dimension  | Values and evidence                                                                                                                                                                                  |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Decision   | Pending, approved, declined or withdrawn. Only approval permits automated changes.                                                                                                                   |
| Processing | Queued, submitted, waiting for files, needs attention or finished. Show downloading only with matching active queue evidence.                                                                        |
| Library    | Unknown, missing, partial or imported. A complete import requires a known nonempty track list for the selected release and a file for every expected track. Ambiguous release mappings stay unknown. |

A failed check preserves the last successful observation and marks it stale. If a later check confirms missing tracks, the completion event remains and the listener can make a fresh request. The monitor never reacquires removed music. A provider catalog entry alone cannot establish **Available to play**. Playback access can vary by account.

### Discovery sources

The operator may connect Plex, Jellyfin and Navidrome independently of Lidarr. Each source exposes a shared music catalog to all authenticated Lidseerr members. Limit credentials to music intended for that entire audience. A source connection provides browse, search and artwork. It confers no Lidseerr identity and authorizes no changes to a library. Requests require a Lidarr Discover selection. Never infer that two items match from their titles or local numeric IDs.

Lidarr remains the authority for monitoring and import evidence. Discover submits names to Lidarr artist and album lookup. It preserves distinct artist and release-group IDs, labels partial remote discographies and uses local latest and upcoming matches during outages. A missing result in these bounded lists does not establish an absent album.

## Architecture and stack

The [selective Seerr reuse decision](frontend-reuse.md) covers presentation only. Keep authorization, sessions, API contracts and music workflows local.

Run one application process serving the compiled web client, REST API and background worker. A single container and one persistent local volume should be enough alongside an existing Lidarr instance.

| Layer           | Selected technology                                                                       | Reason                                                                                            |
| --------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Client          | React 19, TypeScript, Vite, local CSS, Heroicons and Inter                                | Static assets and responsive screens with same-origin requests                                    |
| Server          | Node.js 24, strict TypeScript, Fastify                                                    | Shared types, explicit route validators and response mapping. OpenAPI generation remains planned. |
| Storage         | Node SQLite in WAL mode and versioned SQL migrations                                      | Transactional writes, no separate database service for a single replica                           |
| Background work | SQLite jobs with leases, bounded retries and backoff                                      | Work survives restarts without Redis                                                              |
| Tooling         | pnpm, Node test runner, GitHub Actions                                                    | Locked dependencies, isolated integration tests and smoke checks                                  |
| Distribution    | Release target of a non-root Linux Docker image for amd64 and arm64 and a Compose example | Straightforward installation on home servers and NAS hosts                                        |

### Stack decision and review triggers (#4)

- A single TypeScript process permits shared contracts, one deployment and transactions spanning policy, request and job state. Splitting the API and worker into services could isolate failures and credentials, at the cost of a second runtime, transport and operational dependencies. Bound upstream reads and concurrent hashing. Measure event-loop delays during large catalog refreshes because synchronous SQLite and JSON parsing share the API thread.
- SQLite WAL on local storage allows concurrent reads and one writer. Keep writes short and network calls outside transactions. PostgreSQL would support multiple writers and replicas but requires another service and its own backups. Revisit it if the target deployment needs multiple writable replicas, lacks local storage, or misses the [concurrency budget](security-verification.md) after query and transaction tuning.
- SQLite jobs avoid a separate broker and allow enqueue and state changes to commit together. A separate broker or worker becomes useful if long operations repeatedly exceed leases or CPU-heavy checks delay interactive requests. Recovery requires a consistent database snapshot plus separate credentials. Reconcile ambiguous external effects before resuming work. See [storage and worker operations](storage.md).
- Budget for a small NAS with two CPU cores and 1 GiB allocated to Lidseerr. Four concurrent password operations at 19 MiB each require about 76 MiB of working memory before runtime overhead. A 64 MB catalog limit does not bound decoded object memory. Profile both CPU architectures before claiming support.
- Reuse selected Seerr presentation conventions under its MIT notice. A full fork would also inherit unrelated domain and authorization code. Shared controls accept typed props and callbacks. Their runtime imports are restricted to React and the approved Heroicons outline or solid packages. Keep API calls and credentials out of shared controls. Record the pinned source, adaptations, dependency licenses and distributed notices per [#39](frontend-reuse.md).

### Boundaries and data

- The browser calls same-origin `/api/v1` endpoints for sessions, Discover, setup, requests, moderation, notifications and import diagnostics. Use [shared TypeScript contracts](../shared/contracts.mts) and validate inputs again in Fastify. Keep provider credentials on the server. Future generated types must preserve these role-specific projections.
- `GET /api/v1/libraries` returns configured source names after authentication. `POST /api/v1/discover` accepts source, query and artist strings. Return typed shelves of artists and albums with the source and any search limitation. Use a clean empty result for zero matches, a validation error for invalid selections, a busy response for throttling and an unavailable response for upstream failure. `GET /api/v1/art/:key` resolves registered source IDs server-side. Administrators can view masked state at `GET /api/v1/setup` and use `POST /api/v1/setup/check`, `/save` and `/finish` under the same setup path. See the [setup guide](media-libraries.md).
- `POST /api/v1/album` accepts the string fields `source` (Lidarr), `id`, `group` (release-group MBID) and `artist` (artist MBID) from one registered Discover result. It requires a session and CSRF token. The server binds all four values to the selection and rechecks the actual upstream identities. Invalid or evicted selections require a fresh search. See [album status and limits](media-libraries.md#verify-an-album-in-lidarr). No file paths or upstream credentials are returned.
- `GET /api/v1/holds` returns sanitized staff cards. Administrators can scan or recheck through `POST /api/v1/holds/:action`. Administrators can also repeat a read-only check with `POST /api/v1/requests/recheck`. `GET /ready` reports housekeeping readiness. `GET /api/v1/jobs` exposes aggregate counts to administrators.
- The request service owns permissions, quota, decisions and events. In one write transaction, enforce quota, insert a request or follow, append the event and enqueue any approved work. A partial unique index permits one active request per release group. A unique follower pair prevents duplicate subscriptions.
- Store users, sessions, invites, integration settings, album snapshots, requests, followers, events and jobs. Persist stable external IDs separately from Lidarr's local numeric IDs. Keep a display snapshot so history survives metadata outages.
- Each library adapter maps its own payloads. New requests use a fresh, concurrency-limited Lidarr lookup and coverage check. Do not require a separate music service account. Keep provider lookup failure distinct from zero results.
- A worker leases each job, performs network calls outside database transactions and persists outcomes. The submission worker reconciles uncertain writes through reads only. A separate read-only monitor checks active requests roughly every minute and finished requests every six hours. Discord delivery uses an independent queue. See [storage and worker operations](storage.md).

### Lidarr contract and release gates

The [API documentation](https://lidarr.audio/docs/api/) and [upstream OpenAPI specification](https://github.com/Lidarr/Lidarr/blob/develop/src/Lidarr.Api.V1/openapi.json) identify candidate endpoints. See the [pinned compatibility decision](lidarr-compatibility.md) for tested paths and limitations. The optional writer targets Lidarr 3.1.6.5079. Partial albums can be requested but require review before further action. The worker also stops on uncertain edition or queue evidence, previous search activity or an already monitored missing album. A successful search records submission. The monitor then checks queue and file evidence independently of search completion.

1. Resolve artist and album through artist/lookup and album/lookup. Verify that the external album identifier maps to a release group and round-trips on the tested version.
2. Before dispatch, re-read the library and configured profiles. Finish immediately if already complete. For an existing artist preserve path, profiles, tags and unrelated monitoring. For a new artist verify that adding the album leaves other albums unmonitored. Stop for review if the operation would broaden scope.
3. Follow the tested single-album paths for an existing artist with that album or a new artist. An absent album on an existing artist requires review. Re-read the resulting monitoring state before issuing one scoped search if still needed. Check whether creation already initiated a search. Never fall back to an artist-wide search.
4. After an ambiguous write, use read-only reconciliation against durable command receipts and album coverage. Require review when evidence is insufficient. Never automatically replay an uncertain write.
5. Keep unmatched searches in waiting status with a visible last check. Preserve previous evidence when configuration or identity no longer matches. Never infer import from command success or queue disappearance.

Revisit the adapter and block the affected automation if the pinned proof cannot round-trip release-group identity, preserve unrelated monitoring, distinguish a partial edition or establish file coverage. If adding an album implicitly searches, suppress any second search. If safe scope cannot be established, retain a read-only workflow with administrator handoff. A new Lidarr API version or metadata behavior requires re-running the proof before extending support.

## Security and operations

See the [security architecture](security-architecture.md) and [threat model and verification plan](security-verification.md) for required controls, assumptions and residual risks.

Use Argon2id for passwords, expiring single-use hashed invitations, revocable server sessions and HttpOnly SameSite cookies with Secure under HTTPS. Require HTTPS for remote access. Validate origin and CSRF tokens on writes. Rate-limit login, lookup and request creation. Enforce role and object access on every route.

Allow private LAN Lidarr hosts through explicit administrator configuration. Restrict upstream requests to configured destinations and fixed paths, disable redirects, enforce timeouts and response size limits, and never forward credentials to artwork hosts. Mount owner-only credentials separately from SQLite. Any future database-backed secret vault requires authenticated encryption and a separate mounted key. Redact credentials, cookies and webhook URLs from logs. Protect backups and retain the key separately.

Ship a SQLite-aware backup and restore procedure, test migrations against a restored copy, and document rollback using the previous image and pre-upgrade backup. Run formatting, lint, type checks, tests, build, secret detection, CodeQL and dependency checks on pull requests. Scan release images, generate an SBOM, sign images and publish provenance. Verify both architectures before claiming support.

## Delivery order and acceptance

The security architecture applies to all milestones. Keep disposable integration probes outside shipped application code.

1. **Lidarr compatibility test.** Use an isolated disposable instance and test library. Compare before and after state for new and existing artists, excluded EPs, partial albums and already imported albums. Confirm no unrelated changes and no broad searches. Record the version and remaining limitations.
2. **One complete request.** Exercise setup, login, search, album detail, approval, submission and status. Demonstrate a real import in the isolated library. Test a search with no result and a manual import. Neither a mock response nor a successful command proves import.
3. **Shared household beta.** Verify invitations, quotas, following, moderation history, notifications and recovery. Test simultaneous submissions, forbidden access, restart after upstream acceptance, stale data, webhook outage and backup restoration. Verify the mobile flow from invite to completion.
4. **Later releases.** Defer external login including Plex, Jellyfin and OIDC, playback and playback links, per-user library entitlements, artist subscriptions, bulk actions and external recommendation feeds. Keep indexer configuration and download management outside Lidseerr.
