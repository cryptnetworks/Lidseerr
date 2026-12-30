# Lidseerr security architecture

**Accepted development baseline for v0.1.** This document records the intended boundaries and current implementation choices. See the [current implementation](../README.md) for tested behavior. This document also describes planned controls. In particular, managed key rotation, retention and deployment hardening are not complete. The first account requires direct loopback access. Service credentials stay outside SQLite.

## Schema 11 development changes

The single active [playback server](platform.md) also supplies the [user directory](provisioning.md). Import is a recent-admin action. Each selected listener claims a private, single-use invitation with a local password. Verify the person before handing over the code. The directory does not grant staff rights, replace account authentication or disable previously activated members on removal. An operator must disable those members separately. Live claims recheck provider identity. Navidrome exports rely on administrator review. Changing the active connection invalidates pending imported invitations.

Catalog search sends the submitted query to Lidarr and the selected playback library. Only an explicit MusicBrainz search contacts MusicBrainz for search. [Listing badges](catalog.md) do not bypass the server’s identity, permission, edition, file or delivery checks.

## Schema 10 development changes

The accepted D1–D7 record below remains the v0.1 baseline. Review these changes before enabling optional services on a deployment.

- Local accounts remain authoritative. Profile and layout data belongs to the member. Review and delegated actions use server-side grants, including after long-running provider reads. Permission changes revoke sessions and interrupt affected approvals. Preserve original actors, beneficiaries and transfer charges in the [request history](request-parity.md).
- Shared [playback scans](media-libraries.md#scan-playback-libraries) store bounded catalog identifiers and album title digests. A player link identifies an album and server to the browser. Configure links only for destinations the audience may see. Revoking the share invalidates access. Scans do not collect listening history.
- Account email extends D1 and D7 for consenting non-administrators. It trusts the SMTP operator and the verified mailbox. [Setup, limits and recovery](member-mail.md) describe one-use secrets, revocation, optional browser delivery and private recipient files. Administrators still require offline recovery.
- Saved search text, issues, comments, block reasons, release watches and device names are private data. Keep sensitive information out of free text. Include the database and owner-only files in protected backups. Job retention does not remove active member content.
- The optional update check sends a request to GitHub for the release version. It cannot install an update. Optional metadata, approved art and delivery each have separate boundaries. None grants a music provider authority to authenticate a member, change a target or bypass a review.

## What we protect

Keep a listener's activity private, keep saved integration credentials out of responses and browser storage, and limit an approved request to one release group. An album match failure must never grant permission to move, replace or delete files.

```mermaid
flowchart LR
    B["Untrusted browser"] -->|HTTPS| P["Trusted reverse proxy"]
    P -->|Private connection| A["Static UI and REST API"]
    A -->|Session and policy checks| S["Request service"]
    S -->|Transaction| D[("Local SQLite")]
    D -->|Leased jobs| W["Worker"]
    S -->|Music search and album reads| L["Lidarr adapter"]
    W -->|Opt-in approved submission or read-only reconciliation| L
    L -->|Fixed destination and Lidarr key| U["Lidarr"]
    S -->|Selected shared music source| M["Server-side media clients"]
    M -->|Separate credentials and read operations| C["Plex, Jellyfin or Navidrome"]
    U -->|Selected covers and fanart| I["Validated artwork and bounded cache"]
    C -->|Source-scoped thumbnails| I
    I -->|Authenticated covers or opted-in Lidarr backdrops| A
    A -->|Same-origin JSON, UI and images| P
    P -->|HTTPS responses| B
    O["Operator secret files"] --> L
    O --> M
    W -->|Opt-in hold and recovery alerts| N["Private Discord staff webhook"]
    O -->|Webhook file| W
    A -->|Validated administrator changes| F["Owner-only managed files"]
    F --> L
    F --> M
    F --> W
    W -->|Opt-in generic staff messages| E["Notification providers"]
    A -->|Opt-in identifiers and explicit searches| MB["MusicBrainz"]
```

Housekeeping runs locally. Only the optional Lidarr submission worker can change monitoring or initiate an album search. Plex, Jellyfin and Navidrome remain read-only. The progress monitor and [Import Assistance](import-assistance.md) read diagnostic evidence. [Notifications](notifications.md) use local inboxes and separate optional delivery queues.

Run API, services and worker in one non-root container. These modules share a process and are not independent security boundaries. The operator controls deployment configuration, the proxy and a separate read-only key mount. Use local persistent storage for SQLite, a read-only application filesystem and bounded temporary space. No music, downloads, Docker socket or host configuration mounts. Only Lidarr handles media files.

A compromised host or application process can misuse credentials available at runtime. Restrict network access to required destinations, isolate Lidarr from public ingress and document credential rotation after compromise. Treat the Lidarr key as privileged even if the UI only exposes limited actions.

## Decision records (#3)

The [risk and acceptance matrix](security-verification.md) names the owner and required evidence for each boundary. The alternatives below describe tradeoffs, including features deferred beyond the first release. See [outbound connections and secrets](#outbound-connections-and-secrets) for subsequent changes to D3 and D5.

| Decision         | Accepted baseline                                                                                                                                                            | Alternative and consequence                                                                                                                                                            |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1 Identity      | Local invitations, Argon2id, revocable opaque sessions and explicit first-run initialization                                                                                 | External sign-in adds provider availability, linking and recovery rules. A media library connection does not authenticate listeners.                                                   |
| D2 Authorization | Server-owned role and object checks, separate auto-approval privilege, recent authentication for administrative changes                                                      | Per-provider user mapping could support private libraries. It requires identity linking and user-scoped caches. Share only collections intended for all members today.                 |
| D3 Secrets       | One owner-only credential file per destination. Store only non-secret settings in SQLite. Rotate credentials at their source and replace the mounted file before restarting. | An encrypted database vault would support runtime edits but requires independent master-key custody, backup, key versioning and verified rotation. Defer it until those controls ship. |
| D4 TLS           | One HTTPS origin through an operator-controlled reverse proxy, with the application reachable only privately                                                                 | In-process TLS requires a separate certificate automation path. Plain HTTP is restricted to local development and individually approved private upstream exceptions.                   |
| D5 Egress        | Operator-defined literal private IPv4 destinations and fixed operations. Verify HTTPS by default. Allow 127.0.0.1 only for local integrations.                               | Arbitrary hostnames permit unintended destinations. Before adding DNS or IPv6 support, validate each resolved address and bind the connection to the approved address.                 |
| D6 Artwork       | Authenticated Discover images by default. Login art defaults to a bundled scene. Public library artwork requires an operator selection.                                      | Unrestricted remote images disclose browser addresses and invite arbitrary fetches. Random public fanart intentionally discloses current and future artist imagery.                    |
| D7 Recovery      | Local operator recovery, controlled backup restoration and reconciliation before resuming outbound work                                                                      | Remote reset and automatic replay add takeover and duplicate-submission risk. Keep both disabled.                                                                                      |

**Decision record for [#3](https://github.com/cryptnetworks/Lidseerr/issues/3).** On 2026-12-29 the project maintainer accepted D1–D7 as written for development at [da79c94](https://github.com/cryptnetworks/Lidseerr/blob/da79c945f81d8dc182ad821196cce8e9799a648e/docs/security-architecture.md). No exceptions were requested. The decision includes the shared catalog, opt-in public art, owner-controlled credentials and recovery, and the 30-day operational and 90-day audit retention targets. Each deployment still needs its own review of destinations, key custody and retention. This acceptance does not authorize deployment, new live connections or production writes. Vault adoption, per-provider identity mapping and DNS support require separate decisions.

## Required controls

### Browser and identity

- Serve the built client and API from one configured HTTPS origin for remote access. Bind the upstream port privately. Reject unexpected hosts and cross-origin writes. Permit HTTP only for direct loopback setup and development.
- Initialize a new database explicitly. Before connecting a proxy or setting `PUBLIC_ORIGIN`, [create the first administrator](authentication.md#first-sign-in) with a username and password. Require direct loopback access and reject forwarded requests. Anyone who can reach the local port can claim the account, so isolate the host until registration succeeds. Atomically close first-account creation on success. Only administrators may revisit service setup. Fail closed on unreadable or missing initialized storage.
- Require an invitation for each later account. Store password hashes with Argon2id using a maintained library and benchmark parameters on supported NAS hardware. Store only digests of expiring random invitation and session tokens. Rate-limit login, setup, invitation redemption and expensive lookups by source and account where applicable.
- Prefer revocable server sessions over long-lived browser tokens. Use a random opaque `__Host-lidseerr` cookie with Secure, HttpOnly, SameSite=Lax, Path=/ and no Domain. Rotate on authentication and privilege changes. Revoke on logout, disablement or password reset. Limits are 30 minutes idle and 7 days absolute. Background polling must not extend idle sessions.
- Require exact origin checks and session-bound CSRF tokens for authenticated writes. Protect unauthenticated forms with origin checks and JSON-only requests. GET routes must have no side effects. Deny cross-origin API access by default.
- Send private responses with `Cache-Control: no-store`. Clear client caches on logout or user change. Start with a same-origin content security policy that excludes inline scripts, external connections, framing, objects and base URL overrides. Serve scripts and fonts locally. Render metadata as text and use local artwork placeholders until a safe image path exists.

### Authorization and API contracts

Deny access unless both the action and the target object are authorized. Validate each request against a strict schema, reject unexpected fields, and serialize responses with role-specific allowlists. UI visibility never grants authority.

| Actor                    | Permitted action                                                                 | Boundary                                                                                                                                               |
| ------------------------ | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Anonymous                | Direct local first sign-in, redeem invite, sign in, minimal liveness            | Only the public title, selected login artwork and boolean probes are public in addition to sign-in and enrollment. No private catalog, directory or settings. |
| Listener                 | Search, request, follow, read own history, withdraw own unshared pending request | Shared album state excludes requester identities, notes and download details                                                                           |
| Auto-approval capability | Approve the holder's own eligible submissions automatically                      | Explicit grant only, subject to quota, profile and duplicate rules                                                                                     |
| Moderator                | Decide pending requests, see match evidence and aggregate service health                 | No keys, settings changes, arbitrary upstream calls, job replay or file overrides                                                                        |
| Administrator            | Manage users, integrations and policies, review audit records                    | Require recent authentication for sensitive changes. Prevent last-admin removal. Only recent administrators can submit replacement credentials. No API returns stored secrets                            |

The [request service](requests.md) binds the release group and artist to a server-registered Lidarr result. It verifies eligibility, checks the session again after upstream reads and commits quota, deduplication, audit and any approved work together. Explicit follows target a specific active request and cannot create a new charge. Only staff see requester names in the review and delivery views. Public history contains progress and screened decision notes. Keep personal and operational details out of notes.

Auto-approval is off for all roles by default. A recently authenticated administrator can change a grant, revoking the affected user's sessions. Before each Lidarr write, the submission worker checks the current lease, decision, enabled requester, approver authority and verified destination revision. A change requires review. Never accept a browser-supplied owner, path, command or upstream URL.

### Outbound connections and secrets

**Schema 8 development change to D3 and D5.** The maintainer requested [UI-managed server settings](settings.md) after the baseline decision. A recently signed-in administrator can now submit a destination and new credential together. This expands administrative authority to make fixed read requests to private services. Use a trusted administrator device and an egress firewall that permits only intended services. A compromised administrator could probe private service availability, publish a different shared library or configure a notification recipient. Never forward request bodies to access logs, traces or error reporters. Review this change before deployment.

**D5 Docker names.** The [Lidarr rule](https://github.com/cryptnetworks/Lidseerr/issues/62) covers all music services. Each built-in alias from the [service table](installation.md#music-services-on-a-shared-docker-network) is reserved for its provider. Query Docker’s embedded resolver at `127.0.0.11` directly for one A record on an attached private IPv4 subnet. Treat network membership and alias ownership as part of credential custody. Keep the Docker URL out of browser navigation.

**Schema 9 extension to D5.** The maintainer requested custom names and separately approved public HTTPS domains. Treat DNS administration and any TLS-terminating proxy as part of the trust boundary. A compromised resolver can redirect a private HTTP credential to another private peer. Restrict egress at the network layer and use verified TLS wherever possible. Review the [connection rules](media-libraries.md#address-and-dns-rules) before enabling access.

| Connection | Allowed resolution |
| --- | --- |
| Custom private hostname or FQDN, the default | Exactly one RFC 1918 IPv4 answer. A routed LAN is allowed. HTTP still requires separate approval. |
| Explicitly approved public FQDN | HTTPS only. The approved domain must match exactly. Check every A record against the public IPv4 policy and reject the entire set for any private, reserved or local answer. No wildcard, subdomain inheritance or public IP literal. |

For each named request, including separately authorized Lidarr writes, query the exact name without search-domain expansion. Reject empty results, local interface addresses and mixed public and private answers. Connect to the first verified address with the original Host and TLS server name. Do not perform a second lookup, reuse a socket, follow redirects or fall back between resolution modes. Bind the saved destination to provider, scheme, host, port, path and private or public access. A change of access mode requires fresh verification.

- Music service edits accept canonical private IPv4 addresses or validated names as above, a checked port and a restricted base path. Literal loopback remains operator-only. A different destination never inherits a stored credential. Testing a public destination sends the newly supplied credential to that domain. A short-lived in-memory receipt binds service, session, account and revision. Saving rechecks upstream choices and authorization. Failed commits roll back new credential files.
- Store each private configuration under a random, purpose-bound handle in an owner-only directory. Files are plaintext and readable by the service account. Restore the directory and SQLite from the same protected backup. Never silently fall back to a retired operator file. A crash during the file and database handoff can leave an unreferenced private file.
- Opt-in external destinations are a separate boundary. SMTP and HTTPS notification adapters validate and pin public IPv4 responses and require TLS. Optional notification DNS caching is bounded to 64 entries and adjustable record lifetimes. Web Push restricts endpoints to browser push services and uses the library's VAPID implementation. MusicBrainz enrichment sends public identifiers to a fixed HTTPS host. Separately enabled Discover searches can disclose members’ submitted terms and artist IDs to that host. Both use bounded responses. Require a current user selection and exact Lidarr artist and release-group identifiers before offering a request.
- A managed connection alone cannot enable writes. The operator controls public artwork destinations, explicit library pins and write approval. For submissions and public artwork, the configured Lidarr base and `LIDARR_PUBLIC_HTTPS_HOST` must match the active destination and DNS approval, even for a saved UI connection. Replace a credential by entering it again for the intended destination.

For operator-provisioned credentials, M7 adds an opt-in [staged replacement](administration.md#rotate-a-music-service-credential) for development. A second owner-only file can supply a candidate key for the same destination. Only one file is active at a time. A recently authenticated administrator can test and activate the staged replacement. The operator still controls both paths and issues and revokes credentials at the source. Review this additional capability before enabling it on a deployment.

Leave `LIDARR_SUBMISSION_URL` unset for read-only operation. Enabling the writer requires matching the configured Lidarr base URL and can release previously queued approvals. The adapter permits a scoped artist add, single-album monitoring and one album search. It records intent before dispatch. Interrupted or uncertain operations use read-only reconciliation and go to review without sufficient evidence. There is no automatic write replay, manual import or compensating delete.

- For media servers, apply the same destination checks during setup, health checks and background work. Build fixed routes with encoded parameters. Reject userinfo, redirects, unexpected ports and unapproved paths. Limit literal addresses to RFC 1918 IPv4 or operator-configured `127.0.0.1`. Reject unspecified, link-local and metadata destinations. Bound connection time, response time, bytes and concurrency.
- Prefer verified HTTPS, including a private CA when needed. Private LAN HTTP requires a separate explicit opt-in per destination. Observers on that network can read the credential and metadata. Never disable certificate validation.
- Use separate credentials for each provider, with read-only music access wherever available. Plex uses a music section and its token header. Jellyfin uses a music library ID and its own token header. Navidrome uses a dedicated API key in the OpenSubsonic form body. Disable request body logging and redact upstream query strings and headers at proxies. No credential belongs in a browser, redirect or a different service's request.
- The legacy Discord integration is separate from UI-managed notification channels and remains disabled by default. Only an operator-owned `DISCORD_WEBHOOK_FILE` can supply the canonical HTTPS webhook on `discord.com`. A recently authenticated administrator must enable delivery for that destination. Replacing the URL revokes enablement. The sender rejects redirects, disables mentions and sends fixed text without names, IDs, album details or links. Only an explicit rate-limit refusal allows retries. A timeout or interrupted send is quarantined.
- Treat all source metadata as hostile. Display text only. Resolve Discover art from server-registered IDs and validated provider paths, accept bounded raster images and show placeholders on failure. Public login images are a separate, opt-in Lidarr cache. Fixed IDs publish those images. Random mode draws from every artist with fanart, including future additions. Never enable either mode implicitly. Anonymous visitors cannot select arbitrary upstream IDs.
- Search and cover caches are shared only within the common catalog audience. Bound cache size and upstream concurrency. Keep staff views, histories, secrets and identities out of shared caches. Check permission again after upstream waits. If user-specific access is needed, isolate caches and revalidate membership before enabling that mode.
- If a future vault is enabled, store integration secrets using a maintained authenticated-encryption library with independent nonces, key version and integration identity bound to the encrypted record. Keep the master key separate from SQLite. If unavailable, stop affected work and report a sanitized configuration error. Never regenerate the key silently.
- Log event IDs, internal actor and target IDs, outcomes and reason codes. Omit request bodies, raw upstream responses, filesystem paths, search terms, tokens and webhook URLs. Restrict audit access to administrators. Retain operational logs for 30 days and audit events for 90 days. Keep request history until account deletion, then remove follows and anonymize retained requests. Treat inbox and delivery records as application data. Expire unredeemed invitations after 24 hours. Require authentication within the last five minutes for sensitive changes.

The current housekeeping job prunes expired sessions and user invitations. The [audit service](audit.md) filters expired events immediately. Housekeeping deletes automated observations after 30 days and other audit events after 90 days. Audit history includes usernames. Account deletion and anonymization remain pending. Treat backups and audit rows as personal data. Operators manage process log and backup retention separately.

## Album matching holds

Approved requests use a read-only monitor even when submissions are paused. An administrator can retry a failed check. Moderators can inspect evidence. Listeners receive a sanitized status and their own inbox updates. See [#9](https://github.com/cryptnetworks/Lidseerr/issues/9). The [Lidarr schema](https://github.com/Lidarr/Lidarr/blob/develop/src/Lidarr.Api.V1/openapi.json) is a starting point. Confirm behavior against a pinned disposable instance.

1. Check the saved destination, verification revision, release group, artist, local album ID and unique download fingerprint. A similar title, elapsed time or a different track count alone cannot establish the cause.
2. Read queue evidence and, only where supported, read-only manual import diagnostics scoped to the known download. Never accept a path from a listener. If the check fails or correlation is ambiguous, retain the last evidence and mark it stale. A retry must not trigger a search or alter Lidarr.
3. Distinguish matching rejection, permission or path failure, transient processing and incomplete evidence. Persist a normalized reason and optional counts. Discard raw paths, tags and errors. A matching hold blocks automatic searches and submission retries.
4. Show listeners **Import under review**. Give staff a sanitized reason and confirmed counts. Only administrators receive the configured Lidarr link. A confirmed persistent hold produces one notice per episode after the configured delay, even across restarts. Only a delivered staff alert can trigger a corresponding Discord recovery message.
5. An administrator resolves the match in Lidarr. Lidseerr does not call manual import writes, force a release switch, delete queue items or replace tracks. Reconcile after intervention. Clear a resolved hold and mark imported only with full file coverage for the selected release. Disappearance from the queue alone proves nothing.

## Recovery and open risks

Use consistent SQLite snapshots and encrypted backups with separate key custody. For current file-based deployments, restore the matching credential files from independent protected storage or issue replacements before reconnecting. Missing or invalid credential files must stop the configured connection. No encryption key is generated by the current file-based design. On restore, invalidate sessions and outstanding invitations, pause outbound jobs, reconcile existing Lidarr state, then explicitly resume. Never replay an uncertain submission after a timeout or restore. Losing both the key and its recovery copy requires re-entering integration credentials.

The [offline recovery command](authentication.md) requires local operator access and a stopped application. Take an encrypted snapshot first. The command checks the current database, takes an exclusive service lock and accepts a new password via hidden terminal input for an existing enabled administrator. It revokes all sessions and outstanding invitations, audits recovery and moves queued or leased submission jobs to review. It also disables external channel delivery and Web Push subscriptions, cancels queued alerts and marks interrupted sends uncertain. It cannot reopen bootstrap. There is no remote recovery endpoint.

For example, trust only the ingress proxy address on a dedicated bridge. Permit each configured private address and port individually on its own network. For operator files LAN HTTP requires a deployment flag. For managed connections a recent administrator must explicitly acknowledge the risk for that address. A local test harness may use an isolated loopback fixture with disposable credentials. It is excluded from the shipped server.

For a future encrypted vault, use the Node crypto API for AES-256-GCM with fresh random 96-bit nonces, authenticated context and a dedicated versioned 32-byte key. Rotate by verifying all records under the new key before retiring the old key. For passwords start at Argon2id with 19 MiB, two iterations and parallelism one or stronger. Bound concurrent hashing to a NAS-safe memory budget.

Defer separate worker isolation until the deployment needs stronger protection against a compromised web process. See the [verification plan](security-verification.md).

## References

- OWASP guidance on [sessions](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html), [CSRF](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html), [password storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) and [outbound request controls](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html)
