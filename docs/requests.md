# Album requests and delivery

**Lidarr writes are off by default.** The request workflow works with a saved, read-only connection. **Approved** records a decision in Lidseerr. **Queued** means the job is waiting. An operator must separately enable delivery for any commands to leave the application.

See [advanced delivery, batch review and edition safeguards](request-parity.md) and [watchlists and issues](lists.md).

## Request or follow music

1. An administrator tests and saves the root folder, quality profile and metadata profile in [Setup → Lidarr](media-libraries.md). Plex, Jellyfin and Navidrome remain browse-only sources.
2. Choose **Request music** in Discover or My Requests. This works even when a playback library is selected. **Find in catalog** on a playback library album pre-fills its title. Choose **Search Lidarr**, or explicitly choose **Search MusicBrainz** if enabled below. In v0.1.2 select Lidarr in Discover instead. Open the album or EP. Check the artist, edition and file coverage. Choose **Request album** for missing music or **Request completion** for a partial import. Partial imports need staff investigation before another search. The request covers a MusicBrainz release group, so standard and deluxe editions can share one request. Lidarr selects the edition.
3. The server refreshes the identity and eligibility before charging the request. Imported albums, unsupported types, ambiguous metadata and failed verification cannot create a new request. If another member requested the group first, **Follow progress** is free. Concurrent requests share one active record and one charge.
4. **My Requests** shows owned and followed requests, decision notes and a timestamped history. Refresh to see changes. Listeners cannot see other members’ identities. You can unfollow or withdraw your own pending request if nobody else follows it. These actions leave Lidarr unchanged.

## Optional MusicBrainz search

A recently signed-in administrator can open **Settings → Metadata Providers**, enable **MusicBrainz search**, confirm the disclosure and choose **Save Providers**. The artist and album enrichment options are independent. Enabling enrichment alone never sends member search text.

Only the MusicBrainz search action sends a search term to musicbrainz.org. Selecting a MusicBrainz artist sends that artist ID to browse albums and EPs. Results include up to 25 artists and 25 release groups per search page and up to 100 releases per artist page. Choose **Load more from MusicBrainz** for another page, up to 20 pages. Joint credits without a unique artist are display-only. Search results are cached in memory for one minute. The server uses a shared queue with at least one second between requests. An expired selection requires a fresh search after ten minutes.

When a member opens a MusicBrainz album, Lidseerr checks the exact artist ID and release group in Lidarr. Ambiguous credits and conflicting matches cannot create requests. MusicBrainz cannot choose the submission destination, album title, monitored release or quality profile. Data sent to MusicBrainz includes no Lidarr credential, library path or local account name.

## Staff controls

- **Review queue** shows the requester, album, artist, release group and observation time to moderators and administrators. Confirm approval or give a reason for declining. Notes are visible to the requester and followers. Omit private or technical details. A changed destination or saved Lidarr configuration prevents approval of a stale request. Decline it with an explanation and request the album again after checking setup.
- **Delivery** lists approved requests, including paused and held work. A successful album search shows **Submitted to Lidarr**. A verified existing import can finish the request without a search. Search success alone does not establish a download, import or playable album. See [progress checks](#progress-checks) and [notifications](notifications.md).

## Request limits and approval

Administrators can set the default allowance in **My Requests → Request policy**. Leave it blank for unlimited requests, set it to 0 to pause new requests or enter 1–1000 for a rolling seven-day allowance. Changes require signing in within the last five minutes.

Use **People → Edit access → 7-day request limit** to choose an allowance for another member.

| Choice | Effect |
| --- | --- |
| Use default | Follows the current installation limit and any future changes. |
| Unlimited | Allows unlimited requests even when the default is zero. |
| Custom limit | Sets a fixed allowance from 0 to 1000. Zero pauses new requests for this member. |

Declined, withdrawn and automatically approved requests count until they age out. Following an existing request is free even at zero remaining allowance. Changing the limit preserves the last seven days of usage.

Automatic approval starts off for every role. The [Trusted listener preset](authentication.md#manage-people) explicitly enables it. Eligibility checks, duplicate detection and the member’s limit still apply. Removing a grant moves queued requests that relied on it to staff review. Losing staff privileges likewise suspends queued requests that relied on that member’s manual approval. Disabling a member also suspends their own queued requests. Re-enabling a member does not resume these requests or restore their approval grant.

## Operator safeguards

Use a separately authorized disposable **Lidarr 3.1.6.5079** instance to exercise writes. Review everything in **Delivery** first. **Starting with writes enabled can submit previously queued approvals.** Keep the variable unset on read-only previews and during restores. Only after approving the destination and outstanding work, set `LIDARR_SUBMISSION_URL` to the exact active Lidarr URL shown in **Settings → Services** (a saved connection can supersede `LIDARR_URL`) and restart. A mismatched URL stops startup. The usual private IP, TLS and owner-only key rules still apply. Removing the variable and restarting pauses future delivery. It cannot cancel a command already sent.

For each approval, Lidseerr queues a single job in the decision transaction. The worker checks the lease, enabled accounts, current approval authority and saved destination before each operation. It rechecks the artist, release group, profiles, edition, files, other commands and downloads. The worker follows the [tested paths](lidarr-compatibility.md) for existing and new artists.

- For an existing, monitored artist, enable monitoring only for the single unmonitored album. Verify the existing artist settings and sibling album selections remain unchanged.
- For an absent artist, add with only the requested release group monitored, automatic search disabled and future monitoring set to none. Wait for the artist refresh and verify the resulting selection.
- Resolve the exact local album again and issue one `AlbumSearch` with one album ID. No artist-wide search, deletion, retagging or manual import is available.

**Needs staff review** can mean the release is partial, already monitored, previously searched, ambiguous, outside the tested configuration or in an uncertain state. Compare the release group with Lidarr's monitored edition, track files, queue and command history. Use [Import Assistance](import-assistance.md) when there is a matching download hold. A prior operation may have changed monitoring even if no search was confirmed. Never reset the job or repeat the command based on an empty queue.

The worker records intent before each write. On interruption it reconciles expired work with read-only checks against a recorded command ID and exact album, or independently verified full import coverage. Insufficient evidence leaves the request held. Staff can investigate and administrators can retry evidence checks. A recheck cannot replay acquisition.

## Progress checks

**My Requests** shows the decision, processing state, current library coverage and last successful observation separately. An empty search can leave a request waiting for files. Downloading requires a matching active queue item. A completed download can still be processing or waiting for [Import Assistance](import-assistance.md). Listeners see **Import under review** for a matching hold.

With a verified Lidarr setup, the server checks up to five due approved requests per ten-second poll. Active checks are due after one minute and completed requests after six hours. A backlog or slow upstream can delay either. Automatic checks still run with submission disabled. A manual import can satisfy an approved request without a search. Once a completed request loses files, the original decision and completion remain in history. The listener can request the missing music again in Discover. No automatic reacquisition occurs.

In **Delivery**, administrators can choose **Recheck progress** to retry a read after an outage. Stale results retain the previous successful timestamp. Check connectivity and the original saved configuration if the warning persists. Changed connection revisions, conflicting downloads and unverified identities prevent completion. A recheck never changes the saved request destination. An unresolved approval needs operator investigation.

## API and verification

Routes under `/api/v1/requests` use the existing session. POSTs require the configured origin, JSON with exact string fields and the session CSRF header. Ordinary requests cannot supply a destination, path, profile, credential or raw Lidarr operation. A separate recent-administrator route accepts verified profile, folder and tag IDs for [delivery presets](request-parity.md).

| Access | Route | Purpose |
| --- | --- | --- |
| Member | GET base path | Own and followed history, remaining allowance and delivery mode |
| Member | POST /status or /create | Use the selected Lidarr source, id, artist and group. Creation also takes follow, empty for a new request or the active request ID for an explicit follow. |
| Member | POST /withdraw or /unfollow | Supply the request id. Ownership and sharing are checked on the server. |
| Staff | GET /review or /delivery | Pending decisions or approved deliveries |
| Administrator | POST /recheck | Supply the approved request id for an audited, read-only check. |
| Staff | POST /decide | Supply id, decision (approved or declined) and reason, up to 240 characters. |
| Administrator | GET /policy | Enabled accounts, grants and limit |
| Recently signed-in administrator | POST /quota or /auto | Supply limit, or userId and enabled (0 or 1). |

The separate administrator endpoint `GET /api/v1/access` returns the default limit, pending invitations and per-member settings. To edit another account, send `POST /api/v1/member/policy` with string fields `id`, `role`, `enabled`, `automatic`, `limit` and `revision`. Use the role `listener`, `moderator` or `admin`, flags `0` or `1` and a limit of `inherit`, `unlimited` or a decimal integer from 0 to 1000. Send the member’s latest revision. On HTTP 409, reload the member and review the changes again. Enabling or disabling requires the saved role and limit with `automatic` set to `0`.

Run `pnpm verify` for local coverage. See the [disposable UI preview](frontend-reuse.md#desktop-and-mobile-preview), [isolated request lab](../probes/lidarr/README.md#request-workflow) and [backup and rollback guide](storage.md).
