# Seerr music workflows in v0.2.0

Use this guide with the [original 39 comparisons](seerr-parity.md) against Seerr v3.5.2. Each entry names the delivered behavior or the boundary of the implementation. The five decision entries record why broader authority or infrastructure remains deferred. This is a development and release record. It does not certify a production installation.

## Try the request path first

1. As an administrator, connect Lidarr under **Settings → Services**. Check **Service health** for the readiness of each step. A read-only deployment can accept and review requests. [Submission](requests.md#operator-safeguards) requires explicit operator configuration.
2. As a listener, leave a playback library selected. Choose **Request music** in Discover or My Requests. Search Lidarr for an album absent from the library. If explicitly enabled, select MusicBrainz to broaden the search. Confirm the artist, year, edition and missing tracks, then choose **Request album**. Follow an existing request instead of making a duplicate.
3. As a moderator on a phone, select the pending count on Discover, review the request and approve it. The listener can open the status from their recent requests. A paused submission, download, stalled import, verified import and known playable copy have different meanings.
4. For a deluxe mismatch, open **Import Assistance** as staff. Compare the edition and track evidence. Correct the problem in Lidarr, then recheck. Confirm a complete import only after all required files are present. Playback evidence comes from a separate library scan.

## M10 · From Discover to delivery

| ID | Behavior and verification |
| --- | --- |
| 10.1 | Setup and Settings accept short names, private DNS, IPv4 and separately approved public HTTPS domains for all four services. [Hostname tests](../server/hostname-parity.test.mts) cover saved consent, restart, DNS changes and isolated credentials. See [network rules](media-libraries.md#address-and-dns-rules). |
| 10.2 | Discover and My Requests open a separate catalog search. Library cards and empty results offer a route into the catalog. [Browser checks](../tools/beta-browser.mts) exercise all three library selections, a Plex-selected listener submission and the return to the original library. |
| 10.3 | [Metadata tests](../server/metadata.test.mts) exercise an explicit MusicBrainz search, disambiguation, discographies and a short-lived selection. Search defaults off, separately from enrichment. No automatic submission of saved queries. |
| 10.4 | Album details surface the action or an explanation. The server revalidates artist and release group, access, duplicates, policy, file evidence and quota. Standard and deluxe share a request identity. See [requests](../server/requests.test.mts) and [advanced cases](../server/request-parity.test.mts). |
| 10.5 | Shared shell, search, shelves, keyboard controls, artwork fallbacks, dialogs, status badges, feedback and phone navigation follow the [selective reuse boundary](frontend-reuse.md). The browser suite checks focus, Escape, narrow layouts, keyboard use and errors. |
| 10.6 | Role-scoped recent requests, approval count and delivery shortcuts open filtered views. The browser fixture uses distinct listener, moderator and administrator accounts through hold, restart and verified recovery. |
| 10.7 | Setup and Service health identify the blocked step and responsible role. [Readiness and permissions tests](../server/parity.test.mts) cover delivery disabled, private data and restricted administration. |

## M11 · Library accuracy and discovery

| ID | Behavior and limits |
| --- | --- |
| 11.1 | [Library scans](media-libraries.md#scan-playback-libraries) support multiple Plex sections and Jellyfin libraries, and the Navidrome account scope. Manual and scheduled scans page the full source and update changed records. Full enumeration detects removals without relying on a provider change feed. |
| 11.2 | [Library tests](../server/library-sync.test.mts) distinguish imported files from currently playable releases. Stale, title-only, ambiguous and incomplete evidence cannot prove playability. Compare track positions and durations before trusting a deluxe match. |
| 11.3 | Optional player links are member-bound and expire. Plex uses the configured server's discovered identity. No network sweep, cloud account enumeration or listening history collection. A shared token cannot establish personal playback rights. |
| 11.4 | Artist pages, compact and full album views, history and exact catalog links use verified identifiers. Credits, aliases, labels, biography, tracks, disc, duration and monitored edition depend on the source. [Tests](../server/parity.test.mts) reject unverified or blocked links. |
| 11.5 | Paged MusicBrainz results and larger discographies retain identification and credit context. Ambiguous collaborations stay read-only. [Licensed local artwork](catalog-art.md) can fill missing provider images. A generic cover remains available. Catalog limits are [documented](media-libraries.md#data-and-limits). |
| 11.6 | **Customize Discover** supports keyboard reorder, visibility, reset, private saved searches, recent work, saved music and releases. Profiles and layouts survive sign-in changes. Saved searches run only on selection. |
| 11.7 | [Local ranking](../server/catalog-info.mts) uses 30 days of request and follow activity, at least three distinct members and the current results. Related music uses genre overlap and watched artists. Ratings use available Lidarr metadata with votes. Recomputed with the catalog response. No new chart feed, global ranking claim, licensing dependency or listening-data export. |
| 11.8 | Search by artist or album, refine results by alias or credit, intersect available facets, sort, clear and browse additional pages. [Filters](../web/catalog-filters.mts) operate on loaded results. An upstream error is distinct from an empty match. |
| 11.9 | Collection views group returned material by genre, label, series, box set and other supported categories. Use per-album review for eligible matches. Completeness depends on supplied metadata. There is no third-party curated collection feed. |

## M12 · Requests and permissions

See the [workflow](request-parity.md), [permission rules](administration.md#people-and-permissions) and [request tests](../server/request-parity.test.mts).

| ID | Behavior and limits |
| --- | --- |
| 12.1 | Personal and authorized cross-member history include totals, direct links, filters, sorting and pagination with completed, declined and withdrawn decisions. One Lidarr destination makes service sorting redundant. |
| 12.2 | Role defaults and per-account overrides cover requests, review, advanced options, lists, issues, recent activity, cross-member history, invitation creation and branding. Service credentials and administrator management remain restricted. |
| 12.3 | Rolling total and per-type limits expose reset timing. Album and EP approval grants can change independently. Bulk changes revoke affected sessions. Transfers preserve historical actors and charges. |
| 12.4 | Select up to ten albums, review quota and existing requests, submit verified selections and revisit unsaved items. Following an artist cannot turn on whole-artist monitoring. |
| 12.5 | Administrators can request on behalf of another account and edit untouched jobs. Reviewers can decide a batch with a decline reason. A stale batch fails together. A lease or previous attempt prevents retargeting. |
| 12.6 | Administrators define validated profiles, roots and tags for new artists. Advanced reviewers can choose an eligible preset, a delay and an edition guard. The guard can stop a mismatch. It cannot rewrite a shared artist or force a release. |
| 12.7 | Correlated progress, conditional ETA, failure reasons and import links accompany guarded retries. Uncertain writes require reconciliation. [Submission tests](../server/submission-worker.test.mts) and the isolated browser workflow cover failure and recovery. |
| 12.8 | **Decision** — Retain one Lidarr target. A second target or separate quality copy needs a target, artist, release-group and quality identity across quotas, history, uniqueness, leases and recovery. Withdrawal is limited to eligible pending work. History remains available. No upstream deletion, queue cancellation or removal of monitoring. |

## M13 · Lists and listener support

See [lists and issues](lists.md) and [authorization and exclusion tests](../server/lists.test.mts).

| ID | Behavior and limits |
| --- | --- |
| 13.1 | Private artist and album saves, removal, watchlist shelf and dated release notices. Release discovery depends on observed catalog results. |
| 13.2 | Staff can search, expire and undo restrictions by artist, release group or known tag. Saved or stale selections cannot override current restrictions. |
| 13.3 | Members can report edition, track, tag, quality and playback issues. Search, filtering, comments, editing, hold association, resolution and reopening respect ownership and issue permissions. |
| 13.4 | **Decision** — Shared library credentials provide no verified personal watchlist. Keep sync and automatic requests off until a provider supplies account ownership, revocable consent and stable identifiers. The selected-album preview still enforces exclusions, quotas and duplicate checks. |

## M14 · Accounts and operations

| ID | Behavior and limits |
| --- | --- |
| 14.1 | [My account and People](administration.md#people-and-permissions) cover personal profile, avatar, language, zone, summary, requests, saved music, invitations, direct creation, bulk access, disabling and transfer. [Tests](../server/parity.test.mts) check isolation and administrator safeguards. |
| 14.2 | **Decision** — Retain D1 local sign-in and offline administrator recovery. Plex, Jellyfin and Navidrome credentials only authorize playback catalog reads. Federated sign-in would need verified unique provider identities, explicit linking, collision handling, revocation, outage recovery and an updated trust decision. Never link by display name. |
| 14.3 | [Optional account email](member-mail.md) supports invitation codes, verified mailbox recovery for non-administrators and a public help link. [Tests](../server/member-mail.test.mts) cover expiry, rate limits, revocation and neutral public responses. |
| 14.4 | Personal email, multiple push devices, localized event choices, tests and delivery history complement the inbox and shared [staff channels](notifications.md). Private push content is intentionally limited. Arbitrary personal webhooks, PGP and media-rich templates require separate key, recipient and disclosure policies. |
| 14.5 | Jobs & Cache shows schedules, status, manual housekeeping, cancellation of queued runs, scan cancellation at a read boundary and per-cache size, expiry and eviction. Leased writes cannot be cancelled here. See [jobs tests](../server/jobs.test.mts). |
| 14.6 | Logs supports severity, search, pause and redacted export. About includes health, totals, time zone and channel. A manual GitHub version check cannot install releases. See [audit tests](../server/audit.test.mts). |
| 14.7 | **Decision** — Keep a fixed public origin, explicit trusted ingress and fixed outbound operations. No universal API key, implicit forwarded identity, arbitrary proxy or inbound third-party activity. Future automation needs per-operation and object scopes, revocable credentials, rotation tests and attribution. Any proxy must preserve origin, CSRF, address pinning and TLS. Keep existing constrained notification destinations. |

## M15 · Consistency and portability

| ID | Behavior and limits |
| --- | --- |
| 15.1 | Shared controls and responsive layouts cover Discover, detail, review, requests, People, settings and service health. The automated suite exercises keyboard, focus, error, recovery and narrow layouts. The full state-by-screen matrix, color contrast, label agreement, physical devices, high zoom and screen readers need human verification for this revision. |
| 15.2 | English, Spanish and Arabic profile preferences, right-to-left layout, plural forms, localized numbers and timestamps, personal alert messages and English fallback. Some secondary text, operator instructions, recovery messages and server errors remain in English. |
| 15.3 | Web manifest, local icons, standalone navigation and offline feedback. Push opens the signed-in inbox so no request identity is exposed on the lock screen. [Worker](../public/push.js) has no fetch handler or private cache. Physical home-screen installation and real push delivery require device checks. |
| 15.4 | **Decision** — Keep single-process SQLite. The [ten-user benchmark](../tools/performance.mts) runs on both architectures for the exact candidate. Revisit PostgreSQL if contention, sustained latency or multi-writer requirements justify it. Require equivalent uniqueness, leases, migrations, backup, restore and rollback tests before a second backend. |

## Verification and upgrade

Run `pnpm verify`, `node tools/restore-drill.mts` and `python3 -B -m unittest tools.candidate.oci_test`. For a local visual review, install the Playwright browser binaries and run `LIDSEERR_VISUALS=1 node tools/beta-browser.mts chromium`. The suite prints a temporary directory for synthetic screenshots. Repeat with Firefox and WebKit. Keep private installations and real credentials out of these tests.

Schema 10 extends the connection and metadata migration with private profile, layout, authorization, request, library, list, issue, delivery and job state. Stop the application and take a [complete backup](storage.md) before upgrading. Restore the matching image and pre-upgrade backup together for rollback. See [release verification](release-verification.md) for signed images and the [candidate workflow](../.github/workflows/beta.yml) for native checks, the isolated Lidarr exercise and rollback. Simulated DNS, playback libraries and notification transports do not verify a particular installation or real mail delivery.
