# Lidseerr feature gap and delivery plan

**First release gate** — A listener with Plex selected can find an album missing from their library, identify the correct artist, request the album, and see its progress. A moderator can approve it on a phone. A stalled deluxe import goes to staff for review. The listener sees an accurate status throughout.

**v0.2.0 work record** — See [delivery, tests and provider limits](parity-delivery.md) for each row. The status column below preserves the original comparison.

## Baseline and scope

Compare the deployed v0.1.2 baseline with [Seerr v3.5.2](https://github.com/seerr-team/seerr/tree/18a90b4ed962cc56abc9087e305da5c18a3c7275). This inventory groups related controls into testable work items. It covers the [page inventory](https://github.com/seerr-team/seerr/tree/v3.5.2/src/pages), [API](https://github.com/seerr-team/seerr/blob/v3.5.2/seerr-api.yml), [Discover shelves](https://github.com/seerr-team/seerr/blob/v3.5.2/server/constants/discover.ts), [permission checks](https://github.com/seerr-team/seerr/blob/v3.5.2/server/lib/permissions.ts), [settings](https://github.com/seerr-team/seerr/tree/v3.5.2/src/components/Settings) and [feature overview](https://docs.seerr.dev/). Compare behavior, including denial and recovery, before counting a feature as complete.

- **Partial** means an existing path needs work. **Missing** means the member or admin has no equivalent workflow. **Decision** flags a change in trust, data sharing, destructive behavior or operating model. Each row describes the remaining work and how to prove it. IDs below are proposed backlog keys, not GitHub issue numbers.
- The proposed order was M10 through M15. P0 unblocks requests, P1 makes everyday operation dependable, P2 adds breadth. Start with M10. M11 and M12 can proceed in parallel. M13 depends on stable identities and roles. M14 builds on M11–M13. M15 can proceed alongside earlier work.
- The starting branch included connection validation, opt-in MusicBrainz search, exact matching and an initial request entry point. Deployment is independent of this plan.

### Backlog at a glance

| Order | Milestone | Items | Stop condition |
| --- | --- | ---: | --- |
| 1 | [M10 · Search to request](#m10--p0--search-to-request) | 7 | A listener can find, request and track missing music with any library selected. |
| 2 | [M11 · Library accuracy](#m11--p1--library-accuracy-and-discovery) | 9 | Verify imported files and playable copies independently across all three library providers. |
| 2 | [M12 · Requests and permissions](#m12--p1--requests-and-permissions) | 8 | Staff can triage, review and recover requests without duplicate actions. |
| 3 | [M13 · Lists and support](#m13--p1--lists-and-listener-support) | 4 | Members can save music and report issues. Staff can enforce exclusions. |
| 4 | [M14 · Administration](#m14--p2--accounts-notifications-and-administration) | 7 | Account, notification, job and diagnostic workflows respect permissions. |
| Ongoing | [M15 · Consistency](#m15--p2--consistency-accessibility-and-portability) | 4 | All released screens pass visual and accessibility checks on desktop and phone. |

Of 39 items, 12 are missing, 22 are partial and 5 require a decision. Begin with 10.1–10.4 in one review. Then schedule 10.5–10.7 with a screenshot and a working listener-to-moderator demonstration. Split the scope of any decision item before estimating or enabling it.

### What already works

Preserve [local sign-in and invitation recovery](authentication.md), [operator and UI connections](settings.md), [request, follow and moderation](requests.md), [roles and quotas](administration.md), [notifications](notifications.md) and [Import Assistance](import-assistance.md). A verified Lidarr connection with root folder and profiles is needed to create requests. Submission is a second, separately approved capability. Approval while delivery is paused must never be shown as a successful download.

**Why requests look missing.** The current [Discover](../web/Discover.tsx) starts on a selected source, which can be a playback library. Searching a library only searches what it contains. In v0.1.2 only Lidarr album details mounted the request path. [AlbumAction](../web/Requests.tsx) could then disappear when eligibility was unknown. That makes a missing album especially hard to request.

## M10 · P0 · Search to request

| ID and baseline | What to build | Acceptance check |
| --- | --- | --- |
| 10.1 Partial | Accept custom service names, private DNS and explicitly approved public HTTPS in Setup, Settings and operator config. | Test and save each of the four providers. Restart. Check an ordinary read, artwork and a separately authorized Lidarr write. Reject mixed DNS, redirects, wrong-domain approvals and stale credentials. |
| 10.2 Partial | Give Discover and My Requests a visible **Request music** entry. Separate catalog search from the active library. Offer a search from empty results and library album details. | Start with each playback library selected. Find a missing release without changing the default library. No silent forwarding to external metadata services. |
| 10.3 Partial | Add MusicBrainz artist and release-group search, disambiguation, album/EP discographies and an explicit provider choice. Existing enrichment sends IDs only. | Default off. Enable separately. Prove a search never leaves the server before member selection. Reject fabricated IDs, stale choices and conflicting credits. Keep local browsing working during an outage. |
| 10.4 Partial | Match selections in Lidarr before showing actionable status. Keep the request or a clear explanation prominent in the details dialog. | Test imported, partial, missing, unconfigured, ambiguous, unsupported, excluded, exhausted, paused, pending and approved states. Only an exact artist plus release group can create a request. Two editions share one request. |
| 10.5 Partial | Give cards, dialogs, navigation, filters, forms, empty states and action feedback a consistent Seerr-style layout. | Compare desktop and phone screenshots using real cover shapes and missing art. Keyboard focus returns to the originating card. No horizontal page overflow at 320 px. |
| 10.6 Partial | Show pending approvals and personal recent requests on Discover, with links to review and delivery. | A moderator can reach pending work in one action. A listener never sees another member’s identity. Refresh after approval, withdrawal and import. |
| 10.7 Partial | Make preflight readiness visible in Setup and Service health. Distinguish catalog access, request creation, review, delivery and verified import. | Each blocked step names the responsible role and links administrators to the correct fix. A disabled writer stays disabled and existing requests remain visible. |

**M10 test script** — Use disposable services, two listeners and a moderator. Search for two artists with the same name. Choose the correct artist and album. Let both listeners request it simultaneously. Assert one request, one follower, one quota charge and one review item. Approve on a phone. Simulate a lost Lidarr response, then an import with five of six tracks and the wrong edition. Reconcile without repeating the write. Verify all six files before marking it imported. Repeat with delivery disabled, expired sign-in and a changed service destination.

## M11 · P1 · Library accuracy and discovery

| ID and baseline | Work after 10.1–10.4 | Acceptance check |
| --- | --- | --- |
| 11.1 Partial | Select multiple Plex sections and Jellyfin music libraries. Define Navidrome scope by account unless the API can enforce folder isolation. Add scheduled, manual and incremental scans. | Empty, offline and removed libraries differ. A failed scan preserves the last good snapshot. Revoking a share removes results, covers and links. |
| 11.2 Missing | Join library albums to Lidarr by verified artist and release-group IDs, then use edition and track evidence. Add per-service availability badges and separate imported, playable and unavailable states. | A standard edition cannot satisfy a deluxe-only gap. A title collision or stale scan shows unknown. A playable duplicate offers the right library instead of a new request. |
| 11.3 Missing | Add trusted external player links for available music, Plex server discovery and optional playback activity where supported. | Open the correct album on desktop and phone. Never expose a token or internal Docker name. Respect access boundaries and keep private listening history opt-in. |
| 11.4 Partial | Add full artist and album pages, stable deep links, back/forward navigation, credits, labels, biographies, alternate names, track durations, disc grouping, editions and provider links. | Refresh a deep link, return to the prior scroll position, handle same-name artists and show which edition Lidarr monitors. |
| 11.5 Partial | Complete outside-library artwork, large discographies and collaborative releases. Add licensed, cached cover and artist fallbacks. | Browse beyond the first 100 releases without repeats. Distinguish solo, joint and compilation credits. No cross-origin browser loads or ambiguous writes. |
| 11.6 Missing | Add customizable Discover rows with reorder, hide, reset and saved searches. Include recent requests, followed artists, new arrivals, upcoming albums, genres and labels. | Rows persist after restart, respect hide rules and permissions and can be reordered without a pointer. |
| 11.7 Missing | Add charts, popularity, ratings, related artists, similar albums and recommendations using a reviewed music data source. | Record provider, licensing, attribution, consent, time window and refresh policy. A missing feed falls back to local shelves. Do not present local counts as global trends. |
| 11.8 Partial | Expand global search with type filters, aliases, pagination, sort and facets for year, release type, genre, label, language, country, tags, duration and availability. | Filters intersect, can be cleared and survive navigation. Empty results differ from a provider failure. Avoid sending keystrokes to third parties. |
| 11.9 Missing | Add collection pages for box sets, series, labels and curated lists with per-album selection. | Show unavailable items separately. Revalidate each group, cover permissions, duplicates and quota before submitting any selection. Requires 12.4. |

## M12 · P1 · Requests and permissions

| ID and baseline | Work after M10 | Acceptance check |
| --- | --- | --- |
| 12.1 Partial | Add request totals, deep links, searchable history, pagination and sorting by requester, date, state and service. Include completed, declined and withdrawn work for authorized staff. | Counts and results agree across page boundaries and role changes. A listener can only see allowed history. |
| 12.2 Partial | Add individual grants and configurable defaults for requesting, viewing, reviewing, advanced options, issues, lists, recent activity, account and settings management. | Exercise every action in both UI and API with denied and permitted accounts. Existing presets keep their access. Prevent escalation and last-admin lockout. |
| 12.3 Partial | Add configurable quota windows, per-type limits, bulk member edits, reset visibility and per-type automatic approval. | Test limits at boundaries, concurrent saves and mid-window changes. Following an existing request remains free. |
| 12.4 Missing | Support selected albums from an artist or collection with a review step. Separate future-release following from monitoring a whole artist. | Show the exact targets, existing requests, costs and exclusions. Test partial failure and resumption. Never enable whole-artist monitoring implicitly. |
| 12.5 Missing | Add privileged requests on behalf of a user, audited edits before delivery, batch review and decline reasons. | Record actor and beneficiary. Recheck quota, profile and identity after edits. In-flight work cannot be silently retargeted. |
| 12.6 Partial | Add advanced request choices for approved quality and metadata profiles, root folders, tags, release preferences and search timing. Add rule ordering and a preview of the applied overrides. | Only permitted options reach Lidarr. An unsupported per-album change on a shared artist is blocked. Snapshot decisions and recheck before any write. |
| 12.7 Partial | Add safe retry and reconciliation actions, queue progress, ETA when known, failure reasons and direct staff links to Import Assistance. | A confirmed failure retries once. Unknown outcomes reconcile first. Test renamed downloads, stalled queues, lost replies, standard/deluxe conflicts and missing files. |
| 12.8 Decision | Evaluate multiple Lidarr targets, routing by profile and separate quality copies. Define cancellation, archival and removal separately. | Approve destination-specific identity and deduplication rules first. No library deletion, destructive queue changes or monitoring changes through an ordinary withdrawal. |

## M13 · P1 · Lists and listener support

| ID and baseline | Work after 11.2 and 12.2 | Acceptance check |
| --- | --- | --- |
| 13.1 Missing | Add a personal watchlist for albums and artists, a saved shelf, remove action and new-release notices. | Save before a request exists, persist across devices and remove without affecting a request. Private by default. |
| 13.2 Missing | Add staff blocklists for artist, group and tags with reason, search, expiry and undo. | Enforce in search, direct links, approval, batch flows and automation. A stale result cannot bypass a new restriction. |
| 13.3 Missing | Add issue reports for wrong edition, missing tracks, bad tags, audio quality and playback. Include counts, filters, comments, editing, resolve and reopen. | A member reports from an album. Staff link an import hold, reply and resolve. Private notes, paths and other users stay hidden. |
| 13.4 Decision | Add optional watchlist sync and auto-request only where the music provider exposes a reliable list. | Explicit account consent, preview and revocation. Enforce quotas, blocklists and duplicate protection on every run. |

## M14 · P2 · Accounts, notifications and administration

| ID and baseline | Work and dependencies | Acceptance check |
| --- | --- | --- |
| 14.1 Partial | Add display names, avatars, email preferences, language, time zone, profile summaries and personal request/list history. Add admin-created accounts, bulk actions, transfer and deactivation. | Preserve historical attribution and audit records. A user cannot edit another account or expose private profile data. |
| 14.2 Decision | Review the local-only sign-in decision before adding Plex sign-in, Jellyfin Quick Connect, linked accounts, provider user import and optional Navidrome identity. | Require verified account ownership and explicit linking. Handle revocation, duplicate names and provider outages. Keep a local recovery administrator. |
| 14.3 Missing | Add verified email recovery, invitation delivery and configurable password-help links after mail is configured. | Expiring single-use links, rate limits, no account enumeration and session revocation after reset. Retain offline recovery. |
| 14.4 Partial | Add personal notification agents, event preferences, multiple push subscriptions, localization, issue and list events, delivery history, opt-in rich content and provider-specific options. | Verify per-recipient test delivery, deduplication, retries, unsubscribe and safe template fields. Review PGP and webhook compatibility separately. |
| 14.5 Partial | Add job status, next run, run now, cancel and schedules. Show per-cache sizes, TTL and selective eviction. | Concurrent triggers cannot duplicate jobs. Cancelling stops at a safe boundary. Clearing one cache leaves the others intact. |
| 14.6 Partial | Expand Logs and About with diagnostic severity, search, live pause/resume, redacted export, installation health, totals, time zone, release channel and opt-in update checks. | No secrets, search text or raw provider responses in exports. Update checks are transparent and cannot deploy releases. |
| 14.7 Decision | Review a scoped automation API, rotating credentials, reverse proxy trust, outbound proxy, public URL controls, third-party activity integrations and external webhooks. | Document trust boundaries before implementation. Prove revocation and least privilege. Keep CSRF, TLS, DNS validation and fixed operations enforced. |

## M15 · P2 · Consistency, accessibility and portability

| ID and baseline | Work | Acceptance check |
| --- | --- | --- |
| 15.1 Partial | Apply shared spacing, typography, loading, menus, tabs, status colors, confirmation, feedback and navigation across every member and admin screen. | Snapshot each screen on phone and desktop with empty, loading, full and failed states. Verify keyboard, reduced motion, high zoom and a screen reader. |
| 15.2 Missing | Extract translated messages, plural rules, date/number formatting, right-to-left layout and user locale overrides. | A second locale and RTL fixture fit all dialogs and notification templates. Missing strings fall back cleanly. |
| 15.3 Partial | Review installable web app behavior, icons, standalone navigation, notification deep links and offline feedback. | Opening a notification restores the right route after sign-in. The service worker never caches protected catalog, account or request data. |
| 15.4 Decision | Evaluate PostgreSQL only if scale or concurrency justifies a second storage backend. | Benchmark first. Require import/export parity, migrations, rollback, backup recovery and the same uniqueness and lease tests on both engines. |

## Scope and delivery rules

- A movie maps to a release group. A season picker maps to selected albums. A person maps to an artist or credit. Studios and networks map to labels. Video resolution maps to an approved audio quality profile where Lidarr supports it. Individual-track requests, fixed-edition guarantees and playback statistics need provider capability checks.
- Keep Radarr, Sonarr, anime routing, video certifications, movie streaming regions and TV episode tracking outside the music product. Emby would be a separate provider decision. Exclude insecure equivalents such as disabling certificate checks, disabling CSRF or issuing a universal browser key.
- Track each row as a separately reviewable change. Record the UI path, API permission, migration impact, fixtures, negative tests and screenshot for each completed item. Run the app checks, browser suite and restore drill. Before release, verify native amd64 and arm64 images, deployment rollback and an isolated Lidarr workflow. Publish and deploy only on separate release approval.
- Recheck against the pinned baseline after each milestone. Mark a row complete only with evidence, or record the specific provider limitation and owner decision. Revisit the comparison when upgrading the Seerr baseline.
