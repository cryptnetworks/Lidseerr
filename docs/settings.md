# Administrator settings

Sign in as an administrator and open **Settings**. On phones, use the section picker under the heading. Save each section before switching. For sensitive actions, sign out and back in if more than five minutes have elapsed. A concurrent edit can invalidate a form. Refresh and check the current values before trying again.

## Connect Lidarr and the music libraries

1. Choose **Services** for Lidarr, or **Plex**, **Jellyfin** or **Navidrome** for a shared library. The first-run **Setup** wizard uses the same forms.
2. On a [shared Docker network](installation.md#music-services-on-a-shared-docker-network), use the matching hostname `lidarr`, `plex`, `jellyfin` or `navidrome`. Otherwise paste a full private IPv4 URL or enter the address, port, SSL choice and optional URL Base separately. Use HTTPS with a trusted certificate. HTTP exposes the key to observers and needs explicit approval for that destination. Use HTTPS or direct loopback between the browser and Lidseerr.
3. Enter a fresh scoped API key or Plex token and select **Test connection**. The administrator receives a short-lived check receipt. Saved keys never appear in the response or the form.
4. Choose the Lidarr root folder, quality and metadata profiles, or confirm which music to share with **all signed-in members**. Save to apply the connection. A failed test leaves the active service unchanged. A saved service survives a restart.
5. Check **Service health** and **Discover**. To change profiles at the saved address, use the existing connection. Changing the address or credentials requires a fresh test. **Disconnect** removes the managed binding and suppresses automatic fallback to environment settings. Revoke old credentials upstream.

The server owner controls [Lidarr submission](requests.md#operator-safeguards), explicitly pinned music libraries and public artwork. A UI connection starts read-only. A write-enabled Lidarr destination is locked. The optional public artist rotation is limited to the owner-configured Lidarr address. For storage, migration and restore details see [storage](storage.md) and [music libraries](media-libraries.md).

## Settings reference

| Section | Behavior |
| --- | --- |
| General | Set the public application title and default Discover library. Hide Requested and Hide Available filter Lidarr home shelves using active requests and recent file checks. Artist pages and explicit searches still show all matches. Optional image caching keeps up to 16 protected cover images for five minutes. |
| Users | Manage [members](administration.md), invitations, roles, automatic approval and rolling request limits. Media connections share a catalog. Local accounts authenticate separately. |
| Services | Connect Lidarr and select album request defaults. |
| Plex, Jellyfin, Navidrome | Configure one music source per provider. Navidrome shares the entire visible account library. |
| Network | Set the standard API timeout to 5–60 seconds. Large catalog and discography reads have separate deadlines. DNS caching for SMTP and HTTPS notification providers is optional. The minimum and maximum TTL bound record lifetime. Cache policy changes clear stored entries. |
| Metadata Providers | Use Lidarr alone by default. MusicBrainz enrichment for artists and release groups is independently opt-in. Enabling it lets the server send the corresponding public IDs to MusicBrainz on album detail views. The test uses a public sample. Lidarr determines request identity and track coverage. Allow or disallow new EP and partial-album requests. |
| Notifications | Set the hold delay, configure [staff channels](notifications.md), choose events and review delivery counts. A confirmed test sends a real message, including for a saved disabled channel. |
| Jobs & Cache | Check active requests every 1–60 minutes and completed imports every 1–24 hours. Clear Discover feeds, thumbnail and notification DNS caches. The separate public artwork pool, artist index and request records stay intact. |
| Logs | Filter sanitized [activity](audit.md) by category, person and request. |
| About | Check application and schema versions, connected sources, notices and the link back to Setup. |

## Boundaries

Lidarr is the only request service. Seerr's movie, series, anime, streaming region and video playback fields have no music workflow here. The trusted origin, proxy handling, CSRF protection and write authority stay under server control. Lidseerr does not issue a global API key or grant sign-in through a connected library.

Notification channels deliver generic staff messages. They do not send artwork, usernames, titles or private import paths. The SMTP adapter requires verified TLS. The webhook and push adapters restrict destinations. See [delivery limits](notifications.md) before enabling a channel.
