# Selective Seerr frontend reuse

**Accepted direction.** Adapt presentation components and familiar navigation while keeping Lidseerr's API, security policy and music workflows independent. Track the first ports in [#39](https://github.com/cryptnetworks/Lidseerr/issues/39).

## Source and scope

Review baseline is [Seerr v3.5.2 at 18a90b4](https://github.com/seerr-team/seerr/tree/18a90b4ed962cc56abc9087e305da5c18a3c7275). Pin source revisions so each change can be reviewed. A full fork would couple Lidseerr to movie and TV models, Next.js routing and Seerr's permission and session code. Recreating every basic control would duplicate work.

| Area | Decision |
| --- | --- |
| [Common](https://github.com/seerr-team/seerr/tree/v3.5.2/src/components/Common) | Evaluate Button, Alert, LoadingSpinner and Table first. Port on demand after accessibility and dependency review. |
| [Layout](https://github.com/seerr-team/seerr/tree/v3.5.2/src/components/Layout) | Adapt sidebar, mobile menu, search placement and spacing. Supply local routes, counts and actions. |
| [Slider](https://github.com/seerr-team/seerr/tree/v3.5.2/src/components/Slider) | Evaluate scrolling behavior with a generic placeholder and keyboard controls. Avoid importing TitleCard through its default placeholder. |
| Album cards and requests | Build square artwork, release group identity, edition guidance, library evidence and matching holds around Lidseerr contracts. |
| Login, permissions, settings and jobs | Implement locally. Do not import Seerr server models, authentication, API calls, tracking, service workers, logos or unreviewed assets. |

## Client boundary

Use React, Vite and Tailwind with Headless UI and Heroicons where a port needs them. Keep routing and server state in the application layer. Evaluate dependencies individually before adoption. Preserve local design tokens and test dynamically constructed styles in a production build.

1. Shared UI receives typed data, accessible names and callbacks. Enforce an import allowlist for shared modules, including transitive imports. Reject network calls, browser credential storage and server dependencies.
2. Screen components map local API responses into view models. The API client owns same-origin requests, CSRF handling and session expiry. Do not prefetch staff data for listeners.
3. The server enforces object permissions and serializes only allowed fields. Hiding a control provides no access protection.
4. Test keyboard and pointer behavior, focus restoration, accessible names and states, mobile layouts and account changes. Check that downloaded assets contain no server settings or credentials.

## Port inventory and distribution

With the first copied component, create a repository inventory with local path, upstream permalink at a full commit, modifications, dependencies, license and tests. Preserve the complete [upstream MIT notice](https://github.com/seerr-team/seerr/blob/v3.5.2/LICENSE), including the original copyright, in THIRD_PARTY_NOTICES.md alongside Lidseerr's own license. Ship applicable notices with the image and distributed client and verify both in release checks. Check icons, fonts and dependencies separately. Review upstream changes manually against the inventory before updating ports.

### Unified music interface

`web/app.tsx` and `web/seerr.css` adapt [Layout](https://github.com/seerr-team/seerr/tree/18a90b4ed962cc56abc9087e305da5c18a3c7275/src/components/Layout) including Sidebar, MobileMenu, SearchInput and UserDropdown. The port uses React, Heroicons, Inter, native anchors and a local history router. Lidseerr provides permissions, issue counts, quotas, library checks and explicit MusicBrainz searches.

`web/Discover.tsx`, `web/Cover.tsx`, `web/DiscoverRows.tsx`, `web/Requests.tsx`, `web/request-discovery.tsx` and `web/request-parity.css` adapt the [TitleCard](https://github.com/seerr-team/seerr/tree/18a90b4ed962cc56abc9087e305da5c18a3c7275/src/components/TitleCard), [Slider](https://github.com/seerr-team/seerr/tree/18a90b4ed962cc56abc9087e305da5c18a3c7275/src/components/Slider) and [RequestList](https://github.com/seerr-team/seerr/tree/18a90b4ed962cc56abc9087e305da5c18a3c7275/src/components/RequestList) patterns for album jackets, artists, request filters and edition-specific actions. A listing and a verified import have separate accessible labels. Only the Lidseerr backend authorizes a request.

`web/Setup.tsx`, `web/Settings.tsx`, `web/settings.css` and `web/platform.css` adapt [Setup](https://github.com/seerr-team/seerr/tree/18a90b4ed962cc56abc9087e305da5c18a3c7275/src/components/Setup) and [Settings](https://github.com/seerr-team/seerr/tree/18a90b4ed962cc56abc9087e305da5c18a3c7275/src/components/Settings) with a single media choice. `web/ImportUsers.tsx` and `web/import-users.css` adapt the [UserList](https://github.com/seerr-team/seerr/tree/18a90b4ed962cc56abc9087e305da5c18a3c7275/src/components/UserList) import dialogs. See [provisioning](provisioning.md) for authentication differences. The components use the same local stack and [MIT notices](../public/THIRD_PARTY_NOTICES.md). Validate with `pnpm verify` and `node tools/beta-browser.mts chromium` against disposable data.

### First presentation adaptations

`web/app.tsx` and `web/style.css` adapt [Login](https://github.com/seerr-team/seerr/tree/18a90b4ed962cc56abc9087e305da5c18a3c7275/src/components/Login), [ImageFader](https://github.com/seerr-team/seerr/tree/18a90b4ed962cc56abc9087e305da5c18a3c7275/src/components/Common/ImageFader) and [Layout including Sidebar and SearchInput](https://github.com/seerr-team/seerr/tree/18a90b4ed962cc56abc9087e305da5c18a3c7275/src/components/Layout). React and plain CSS implement the layout with local Inter and Heroicons. Lidseerr supplies its own logo, concert scene, local account forms, page search and role-aware navigation. [Distributed notices](../public/THIRD_PARTY_NOTICES.md) include the Seerr MIT license. Run the production build and server tests for public artwork and account boundaries. Check sign-in, the account menu and Import Assistance at desktop and phone widths.

### Common controls and Discover

`web/components/Controls.tsx` adapts the [Seerr Common controls](https://github.com/seerr-team/seerr/tree/18a90b4ed962cc56abc9087e305da5c18a3c7275/src/components/Common) at the review baseline. All paths in the table are relative to that immutable directory. The port uses React (MIT), Heroicons (MIT) and local CSS. See [distributed notices](../public/THIRD_PARTY_NOTICES.md).

| Upstream path | Choice and local changes |
| --- | --- |
| Button/index.tsx | Use native typed button props and callbacks with a disabled busy state. Drop link polymorphism and tailwind-merge. |
| Alert/index.tsx | Use the warning icon, visible text and alert role for failed library reads. Omit unused variants. |
| LoadingSpinner/index.tsx | Reuse the small circle and arc geometry, with a named status and reduced-motion CSS in place of SVG animation. |
| Table/index.tsx | Defer. Shelf cards and mobile role controls have no tabular sorting or column semantics. |

`web/Discover.tsx` adapts the presentation of [Slider](https://github.com/seerr-team/seerr/tree/18a90b4ed962cc56abc9087e305da5c18a3c7275/src/components/Slider) using native scrolling, arrow keys and an expandable grid. Check the title toggle, disabled edge arrows, album dialog Escape and focus return, error retry, missing covers and mobile layout. CI checks module boundaries, the production bundle and the shipped license text.

## Desktop and mobile preview

Run `pnpm build` and `node tools/preview.mts` to serve the [isolated preview](../tools/preview.mts). Open the printed loopback address directly in a private browser window and create a disposable administrator with a username and unique test password. Select **Discover** in the navigation to leave Setup. The preview uses an in-memory database and a fictional catalog. No external accounts, integration configuration, actual music or existing data directory are used. Stop with Control-C to discard the session.

- At 1280 × 720, check the sidebar, named arrows, disabled first arrow and expanded shelf. Tab to a card, press Enter to open it, then Escape to return focus. Open an artist and return.
- At 390 × 844, verify bottom navigation, swiping within the shelf, placeholders, readable album details and no horizontal page overflow.
- Search for `outage` for the simulated error and retry action, then search for `Winter` to recover. The real loading indicator appears while a source is responding. Run `pnpm verify` for the import, provenance, API and startup checks.

For M4, search `Soft Focus` and compare the Canadian duo with the British quartet. Open the duo's **Winter Sky** for a deluxe edition with four of six files. Recheck, use Escape and then Back to verify focus return. **Ocean Drive** shows an excluded EP with missing files, **After Hours** shows complete coverage, and **Mirror Lake** has ambiguous monitored editions. The preview passes synthetic API responses through the production lookup and verification code.

For M5, test and save the fictional Lidarr settings in Setup. Set a weekly limit in **My Requests → Request policy**. Request completion of **Winter Sky**, check the remaining allowance and open History. From a second disposable account follow the same album for free. As staff, confirm a decision with a public note. Check **Delivery** for the queued approval. The synthetic preview has no writer. Request views use the shared local Button, Alert and LoadingSpinner components. No additional upstream source was copied.

For M6, approve the synthetic Winter Sky request and select **Delivery → Recheck progress**. Use the keyboard to open **Review import**. Compare the five mapped tracks with the four imported tracks, then recheck. The request stays on hold. Check the notification bell, mark updates read and switch to the listener. Confirm the listener has a separate inbox and sees **Import under review** without staff controls or guidance. Test 390 × 844 and 1280 × 720. The hold delay defaults to 15 minutes. Use zero in the disposable preview to see the alert on the first confirmed check.

For M7, use a disposable second account in **People**. Apply **Trusted listener** with a custom limit, review and save. Reopen the dialog and press Escape to check focus return. In **Service health**, test Lidarr and open a specific service in Setup. In **Activity**, filter by Configuration and your username. Check that the connection test appears without the member edits. On mobile use **More** to navigate. These three screens use local components and the existing shared controls.

Desktop and phone checks during M2 used the same client with a disposable account and live read-only Lidarr data. Source switching, failure feedback and keyboard focus return were checked separately with synthetic data. No personal library screenshots are distributed.

## Settings

[Seerr Settings](https://github.com/seerr-team/seerr/tree/18a90b4ed962cc56abc9087e305da5c18a3c7275/src/components/Settings) informed the section order, service fields and notification picker in `web/Settings.tsx`, `web/Setup.tsx`, `web/Channels.tsx` and `web/Metadata.tsx`. Lidseerr supplies its own forms, validation, roles, request policies and transport adapters. See the [field guide](settings.md) for music-specific choices and deployment boundaries.
