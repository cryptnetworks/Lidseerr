# Beta security review

Use the [development decisions D1–D7](security-architecture.md#decision-records-3) and [acceptance matrix](security-verification.md) to review a candidate. This guide maps controls to reproducible checks. Release evidence must identify the commit, build, platform, test outcome and unresolved risks.

## Direct API review

After building, run `node --test tools/beta-security.test.mts`. The [API tests](../tools/beta-security.test.mts) inject requests into the assembled Fastify app with disposable SQLite data and synthetic upstream responses. They require no integration credentials or listening ports.

- **Roles and response privacy.** Compare anonymous, listener, moderator and administrator access across four staff and nine administrator read routes. Check `no-store`, framing, content sniffing and referrer headers on successes and denials. A saved import card retains supported display fields. Extra legacy diagnostics and embedded request links are discarded. Only administrators receive the configured Lidarr address.
- **Object access.** Read staff delivery information before checking the owner, follower and unrelated listener. A hold exposes neutral progress without requester identity, hold keys, edition guidance or track counts. Unfollowing removes the previous follower’s request and inbox access.
- **Caches and revocation.** An administrator warms a shared shelf and thumbnail. Current members may read the same shared catalog. Anonymous and revoked sessions must fail even on a cache hit. Repeat revocation during a catalog read and account disablement during image loading. Check the independent 30-minute idle and seven-day absolute limits.
- **Import checks.** Revoke the administrator session during a queue scan and during a later preview read for an unlinked hold. Both requests must return 401 and leave the prior cards and audit unchanged. An unavailable upstream returns a generic error.

## Control coverage

Test filenames in this table are relative to [server/](../server/) unless prefixed with another directory.

| Control | Test files and expected behavior |
| --- | --- |
| D1 first administrator and sessions | `database.test.mts`, `app.test.mts` and `recover.test.mts` cover explicit initialization, one direct local claim, rejection of forwarded requests, single-use invitations, throttling, hashed sessions, cookie rotation, idle polling and revocation. |
| D2 authorization | `member-policy.test.mts`, `request-flow.test.mts`, `preferences.test.mts` and `setup.test.mts` check recent sign-in, CSRF, stale revisions, role and grant changes, ownership, quotas, concurrent decisions and one approval job. |
| D3 private credentials | `connection-store.test.mts`, `connection-settings.test.mts`, `health.test.mts` and `channels.test.mts` check owner-only storage, destination binding, rollback, replacement, disconnect, masked API data and disabled fallback to retired credentials. |
| D4 origin and transport | `app.test.mts` checks the host, origin, CSRF and HTTPS cookie attributes. `lidarr-setup.test.mts` and `media-setup.test.mts` check upstream response validation and failure handling. |
| D5 outbound operations | `media.test.mts`, `lookup.test.mts` and `discovery.test.mts` cover scoped music queries, approved origins, credential placement and library isolation. `channel-adapters.test.mts`, `push.test.mts` and `metadata.test.mts` check pinned public IPv4 answers for email and HTTPS agents, cache expiry, browser push destinations and opt-in metadata identifiers. |
| D6 public and private artwork | `artwork.test.mts`, `discovery.test.mts` and `connection-settings.test.mts` cover explicit public opt-in, bounded image types, server-registered private artwork, cache clearing and invalidation after a library change. |
| D7 recovery and durable work | `jobs.test.mts`, `submission.test.mts`, `submission-worker.test.mts`, `recover.test.mts` and `tools/restore-drill.test.mts` check lease expiry, deduplication, scoped writes, interrupted receipts, exclusive recovery, separate key custody and quarantine before resuming. See the [two-image rehearsal](restore-drill.md). |
| Import Assistance | `probes/lidarr/edition.test.mts`, `probes/lidarr/match.test.mts`, `album-status.test.mts`, `assistance.test.mts`, `progress.test.mts` and `tools/beta.test.mts` check exact edition identity, partial coverage, stale evidence, outage recovery and no automatic replay. |
| Notifications and audit | `notifications.test.mts`, `channels.test.mts`, `audit.test.mts` and `jobs.test.mts` cover recipient changes, independent retries, uncertain sends, diagnostics redaction, filtered Activity and separate 30- and 90-day retention. |
| Client isolation and attribution | `tools/boundaries.test.mts` checks shared control import and storage rules. `vite.config.mts` excludes server and probe modules from the client build. `tools/notices.mts` verifies the [port inventory](frontend-reuse.md), pinned Seerr MIT notice, client licenses and built copy. `tools/image-smoke.mts` checks the distributed notices. |

## Remaining verification

- The browser walkthrough checks private response headers, cross-tab logout, switching to a listener, Back and reload. Repeat on a shared device behind the intended TLS proxy, including suspended tabs. Inspect the actual browser cache and proxy headers and confirm that credentials, request bodies and search terms stay out of access logs. Server injection cannot establish those properties.
- Review the schema 8 extensions to D3 and D5 before deployment. Administrators can choose private music destinations and optional notification recipients. Decide which public notification, DNS, browser push and MusicBrainz traffic is permitted. Inspect deployment egress rules and file permissions separately. Credential files are plaintext and the service account can read them.
- Share only collections intended for every signed-in member. Per-user upstream library entitlements are outside this design. Review public artwork separately, especially automatic inclusion of future artists.
- Run `pnpm verify` and retain the candidate’s platform-specific image, dependency, attribution and restore results. Some integration tests use disposable loopback servers. Keep raw keys, credentials, paths, request bodies and database snapshots out of evidence. Apply the [release gates](security-verification.md) to any failure or missing evidence.
