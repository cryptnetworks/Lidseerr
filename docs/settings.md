# Administrator settings

Sign in as an administrator and open **Settings**. On phones, use the section picker under the heading. Save each section before switching. For sensitive actions, sign out and back in if more than five minutes have elapsed. A concurrent edit can invalidate a form. Refresh and check the current values before trying again.

## Connect Lidarr and one media server

1. Choose **Services** for Lidarr. Choose **Media Server** to connect Plex, Jellyfin or Navidrome. This tab takes the name of the selected server. Use **Change server** to [switch providers](platform.md). The first-run **Setup** wizard uses the same forms.
2. Paste a URL or enter a private IPv4 address, hostname or fully qualified domain name, port and optional **URL Base**. Verify the [DNS and port rules](media-libraries.md#address-and-dns-rules). Use HTTPS with a trusted certificate. Leave public access unchecked for private DNS. For a public endpoint, select **Allow public HTTPS** for the displayed domain only after verifying it. HTTP exposes the key to observers and needs separate approval on a trusted LAN. Use HTTPS or direct loopback between the browser and Lidseerr.
3. Enter a fresh scoped API key or Plex token and select **Test connection**. The administrator receives a short-lived check receipt. Saved keys never appear in the response or the form.
4. Choose the Lidarr root folder, quality and metadata profiles, or confirm which music to share with **all signed-in members**. Save to apply the connection. A failed test leaves the active service unchanged. A saved service survives a restart.
5. Check **Service health** and **Discover**. To change profiles at the saved address, use the existing connection. Changing the address or credentials requires a fresh test. **Disconnect** removes the managed binding and suppresses automatic fallback to environment settings. Revoke old credentials upstream.

The server owner controls [Lidarr submission](requests.md#operator-safeguards), explicitly pinned music libraries and public artwork. A UI connection starts read-only. A write-enabled Lidarr destination is locked. Submissions and public artist rotation require the [operator’s destination and DNS approval](media-libraries.md#operator-locks) to match the active connection. See [storage](storage.md) for migration and restore details.

## Settings reference

| Section | Behavior |
| --- | --- |
| General | Set the public application title. Discover combines the shared library with requestable releases. Hide Requested and Hide Available filter Lidarr home shelves using active requests and recent file checks. Artist pages and explicit searches still show all matches. Optional image caching keeps up to 16 protected cover images for five minutes. |
| Users | Manage [members](administration.md), invitations, roles, [access overrides, per-type approvals and rolling limits](request-parity.md). [Import users](provisioning.md) from the selected provider by invitation. Each listener gets a separate local sign-in. |
| Services | Connect Lidarr and select album request defaults. Use My Requests to manage advanced delivery presets. |
| Media Server | Configure one active server. Select the shared Plex sections or Jellyfin libraries. Navidrome shares the entire visible account library. |
| Network | Set the standard API timeout to 5–60 seconds. Large catalog and discography reads have separate deadlines. Optional DNS caching and minimum and maximum TTL apply to SMTP and HTTPS notification providers. Cache policy changes clear stored entries. Music services check DNS on every request to a hostname. |
| Metadata Providers | Use Lidarr alone by default. Enable [MusicBrainz search](media-libraries.md#search-and-artist-identity) to let members explicitly send search terms from Discover. Separately enable artist or release group details to send those IDs on Lidarr album views. The test uses a public sample. Lidarr determines request identity and track coverage. Allow or disallow new EP and partial-album requests. |
| Notifications | Set the hold delay, configure [staff channels](notifications.md), choose events and review delivery counts. [Member email](member-mail.md) is a separate choice. A confirmed test sends a real message, including for a saved disabled channel. |
| Jobs & Cache | Check active requests every 1–60 minutes and completed imports every 1–24 hours. [Scan playback libraries](media-libraries.md#scan-playback-libraries), schedule housekeeping, cancel a queued manual run and inspect or clear individual Discover, thumbnail and notification DNS caches. The separate public artwork pool, artist index and request records stay intact. |
| Logs | Filter sanitized [activity](audit.md), pause updates, search by severity and export the redacted view. |
| About | Check application and schema versions, connected sources, totals, time zone and release channel. An explicit update check contacts GitHub. Installation remains manual. |

## Boundaries

Lidarr is the only request service. Seerr's movie, series, anime, streaming region and video playback fields have no music workflow here. The trusted origin, proxy handling, CSRF protection and write authority stay under server control. Lidseerr does not issue a global API key or grant sign-in through a connected library.

Notification channels deliver generic staff messages. They do not send artwork, usernames, titles or private import paths. The SMTP adapter requires verified TLS. The webhook and push adapters restrict destinations. See [delivery limits](notifications.md) before enabling a channel.
