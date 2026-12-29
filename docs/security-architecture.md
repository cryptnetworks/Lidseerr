# Lidseerr security architecture

**Accepted v0.1 design.** These are implementation requirements. See the [current implementation](../README.md) for tested behavior. This document also describes planned controls. In particular, operator recovery, managed key rotation, retention and deployment hardening are not complete. The current bootstrap uses an operator-only file and the Lidarr key stays outside SQLite.

## What we protect

Keep a listener's activity private, keep the Lidarr key and notification credentials out of the browser, and limit an approved request to one release group. An album match failure must never grant permission to move, replace or delete files.

```mermaid
flowchart LR
    B["Untrusted browser"] -->|HTTPS| P["Trusted reverse proxy"]
    P -->|Private connection| A["Static UI and REST API"]
    A -->|Session and policy checks| S["Request service"]
    S -->|Transaction| D[("Local SQLite")]
    D -->|Leased jobs| W["Worker"]
    S -->|Lookup| L["Lidarr adapter"]
    W -->|Approved action or read| L
    L -->|Fixed destination| U["Lidarr"]
    W -->|Minimal event| N["Optional Discord webhook"]
```

Run API, services and worker in one non-root container. These modules share a process and are not independent security boundaries. The operator controls deployment configuration, the proxy and a separate read-only key mount. Use local persistent storage for SQLite, a read-only application filesystem and bounded temporary space. No music, downloads, Docker socket or host configuration mounts. Only Lidarr handles media files.

A compromised host or application process can misuse credentials available at runtime. Restrict network access to required destinations, isolate Lidarr from public ingress and document credential rotation after compromise. Treat the Lidarr key as privileged even if the UI only exposes limited actions.

## Decisions

### Browser and identity

- Serve the built client and API from one configured HTTPS origin. Bind the upstream port privately. Trust forwarding headers only from configured proxies that replace inbound values. Reject unexpected hosts and cross-origin writes. Permit HTTP only for explicit loopback development.
- Supply a high-entropy bootstrap token through an operator-mounted secret. Submit it in a request body, never a URL. Atomically consume it with creation of the first administrator. Disable setup permanently after success. Fail closed on unreadable or missing initialized storage. Require explicit operator initialization for a new database.
- Use invite-only local accounts initially. Store password hashes with Argon2id using a maintained library and benchmark parameters on supported NAS hardware. Store only digests of expiring random invitation and session tokens. Rate-limit login, setup, invitation redemption and expensive lookups by source and account where applicable.
- Prefer revocable server sessions over long-lived browser tokens. Use a random opaque `__Host-lidseerr` cookie with Secure, HttpOnly, SameSite=Lax, Path=/ and no Domain. Rotate on authentication and privilege changes. Revoke on logout, disablement or password reset. Limits are 30 minutes idle and 7 days absolute. Background polling must not extend idle sessions.
- Require exact origin checks and session-bound CSRF tokens for authenticated writes. Protect unauthenticated forms with origin checks and JSON-only requests. GET routes must have no side effects. Deny cross-origin API access by default.
- Send private responses with `Cache-Control: no-store`. Clear client caches on logout or user change. Start with a same-origin content security policy that excludes inline scripts, external connections, framing, objects and base URL overrides. Serve scripts and fonts locally. Render metadata as text and use local artwork placeholders until a safe image path exists.

### Authorization and API contracts

Deny access unless both the action and the target object are authorized. Validate each request against a strict schema, reject unexpected fields, and serialize responses with role-specific allowlists. UI visibility never grants authority.

| Actor | Permitted action | Boundary |
| --- | --- | --- |
| Anonymous | Bootstrap when uninitialized, redeem invite, sign in, minimal liveness | No library, user directory or configuration access |
| Listener | Search, request, follow, read own history, withdraw own unshared pending request | Shared album state excludes requester identities, notes and download details |
| Auto-approval capability | Approve the holder's own eligible submissions automatically | Explicit grant only, subject to quota, profile and duplicate rules |
| Moderator | Review requests, decide and retry safe jobs, see sanitized match evidence | No keys, settings changes, arbitrary upstream calls or file overrides |
| Administrator | Manage users, integrations and policies, review audit records | Require recent authentication for sensitive changes. Prevent last-admin removal. Saved credentials are write-only in the UI |

Accept a release group ID as the request target. Resolve the artist, profile, root folder and current eligibility on the server. Never bind client-supplied owner, approval state, paths, command names or upstream URLs into a job. Commit quota checks, deduplication, audit event and work together. On execution, reload decision, account eligibility, target and integration revision. Pause stale work for review if the destination or authority changed.

### Outbound connections and secrets

A blanket private-address ban would prevent common home installations. Instead, the operator permits a specific Lidarr destination including scheme, host, port and optional base path. The setup wizard tests only this destination. Changing it requires operator approval in deployment configuration and a fresh credential. Do not send an existing key to a new host.

- Apply the same destination checks during setup, health checks and background work. Build fixed routes with encoded parameters. Reject userinfo, redirects, unexpected ports and unapproved paths. Validate all resolved IPv4 and IPv6 addresses against operator-approved addresses or networks and connect to a validated address while preserving hostname verification. Reject loopback, unspecified, link-local and metadata destinations. Bound connection time, response time, bytes and concurrency.
- Prefer verified HTTPS, including a private CA when needed. A private HTTP Lidarr endpoint requires explicit operator opt-in on an isolated network and exposes the API key to observers there. Never disable certificate validation.
- Use separate clients for Lidarr, optional Discord delivery and artwork. Discord accepts only approved HTTPS webhook destinations. Never forward Lidarr headers. Prefer Lidarr-hosted cover routes by ID. Reject arbitrary image URLs, oversized payloads and active content. Use a placeholder on failure.
- Store integration secrets using a maintained authenticated-encryption library with independent nonces, key version and integration identity bound to the encrypted record. Keep the master key separate from SQLite. If unavailable, stop affected work and report a sanitized configuration error. Never regenerate the key silently.
- Log event IDs, internal actor and target IDs, outcomes and reason codes. Omit request bodies, raw upstream responses, filesystem paths, search terms, tokens and webhook URLs. Restrict audit access to administrators. Default retention is 30 days for operational logs and 90 days for audit events. Keep request history until account deletion, then remove follows and anonymize retained requests. Expire unredeemed invitations after 24 hours. Require authentication within the last five minutes for sensitive changes.

## Album matching holds

This is the first safety-sensitive integration case to prove in [#9](https://github.com/cryptnetworks/Lidseerr/issues/9). The [Lidarr schema](https://github.com/Lidarr/Lidarr/blob/develop/src/Lidarr.Api.V1/openapi.json) is a starting point. Confirm behavior against a pinned disposable instance.

1. Correlate a completed download to a known request using identifiers from Lidarr. A similar title, elapsed time or a different track count alone cannot establish the cause.
2. Read queue evidence and, only where supported, read-only manual import diagnostics scoped to the known download. Never accept a path from a listener. If correlation is ambiguous, report unknown and suspend speculative writes.
3. Distinguish matching rejection, permission or path failure, transient processing and incomplete evidence. Persist a normalized reason and optional counts. Discard raw paths, tags and errors. A matching hold blocks automatic searches and submission retries.
4. Show listeners **Import under review**. Give staff a sanitized reason, confirmed counts and a credential-free link to the configured Lidarr UI when available. After a configurable grace period, deduplicate staff notifications by hold episode across restarts.
5. Staff resolve the match in Lidarr. Lidseerr does not call manual import writes, force a release switch, delete queue items or replace tracks. Reconcile after intervention. Clear a resolved hold and mark imported only with full file coverage for the selected release. Disappearance from the queue alone proves nothing.

## Recovery and open risks

Use consistent SQLite snapshots and encrypted backups with separate key custody. On restore, invalidate sessions and outstanding invitations, pause outbound jobs, reconcile existing Lidarr state, then explicitly resume. Never replay an uncertain submission after a timeout or restore. Losing both the key and its recovery copy requires re-entering integration credentials.

Operator recovery is local only. Stop the web service and take an encrypted snapshot. An offline administrative command with exclusive database access and the mounted master key verifies the store, selects an existing administrator and accepts a new password via hidden terminal input. Revoke sessions and invitations, audit recovery and leave outbound work paused until an administrator reviews it. Never re-enable bootstrap or offer a remote recovery endpoint.

For example, trust only the ingress proxy address on a dedicated bridge. Permit the configured Lidarr DNS name and port on its own private network, never every host on that network. Fail closed on unapproved DNS answers. LAN HTTP requires a deployment flag, never a browser switch. A local test harness may use an isolated loopback fixture with disposable credentials. It is excluded from the shipped server.

Use the Node crypto API for AES-256-GCM with fresh random 96-bit nonces, authenticated context and a dedicated versioned 32-byte key. Rotate by verifying all records under the new key before retiring the old key. For passwords start at Argon2id with 19 MiB, two iterations and parallelism one or stronger. Bound concurrent hashing to a NAS-safe memory budget.

Defer separate worker isolation until the deployment needs stronger protection against a compromised web process. See the [verification plan](security-verification.md).

## References

- OWASP guidance on [sessions](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html), [CSRF](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html), [password storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) and [outbound request controls](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html)
