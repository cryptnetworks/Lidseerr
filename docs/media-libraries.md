# Discover and music libraries

Discover combines the music on your selected Plex, Jellyfin or Navidrome server with albums available to request through Lidarr. Search for an artist or album at the top of the page. Open a result to see its release information and request or playback options. See [Discover and request signals](catalog.md) for the status indicators.

All signed-in accounts see the same shared catalog. Use credentials limited to the intended music collection wherever possible. A listener’s personal media server permissions still govern playback. A listing alone cannot verify import completeness, availability of a particular edition or personal playback access. Browsing leaves monitoring and downloads unchanged.

## Connect from Setup or Settings

1. [Sign in as an administrator](authentication.md) within five minutes of editing a connection. Use the initial **Setup** wizard or open **Settings → Services** for Lidarr. Choose **Media Server** to connect Plex, Jellyfin or Navidrome. Once selected, the provider name replaces **Media Server** in the settings tabs. Use HTTPS to access Lidseerr remotely. Keep request bodies and credentials out of proxy logs.
2. Paste a full base URL or enter the hostname or private IPv4 address, port and optional **URL Base**. Check the [address and DNS rules](#address-and-dns-rules) before entering a credential. Keep **Use SSL** enabled with a certificate valid for that IP or name. Set `NODE_EXTRA_CA_CERTS` on the server for a private CA. Allowing HTTP requires explicit approval for that connection and exposes the key to anyone monitoring the LAN.
3. Supply a dedicated API key or Plex token. Choose **Test connection**. This makes read requests and clears the key field. A successful test belongs to the current administrator session, service and configuration revision for five minutes. The address appears in Settings. Saved keys cannot be read back.
4. For Lidarr, choose a root folder, quality profile and metadata profile. Select up to eight music sections per Plex or Jellyfin server. Navidrome shares the entire dedicated account. Confirm the exact selection for all signed-in users. Changing a selection requires fresh confirmation. **Save** rechecks the choices, verifies media browsing and switches the active connection immediately. It leaves Lidarr writes disabled unless separately approved by the operator.
5. Use **Change server** to [switch the shared library and user directory](platform.md). The media server is optional. In the wizard, choose **Finish setup** to open Discover and check the shared music before inviting listeners. A failed check leaves the active selection intact. Reload and test again after a competing change or expired test.

Use **Edit connection** and supply a fresh credential to change the destination or replace a key. Revoke the old credential at the provider after verifying the replacement. **Disconnect** removes the selection for everyone, retires the app-managed file and clears a matching default source. It preserves request history and leaves operator files untouched. Revoke the upstream key separately. The disconnect persists across restarts even if old environment variables remain. Reconnect through Settings to resume.

Lidarr blocks disconnects during active requests, queued submissions or import checks. Changing a destination or profile also has [request safeguards](administration.md#validate-changes). Saving the same destination, version and profile choices preserves existing verification.

## Address and DNS rules

- **Private access is the default.** Enter a private IPv4 address in `10.0.0.0/8`, `172.16.0.0/12` or `192.168.0.0/16`. A custom hostname or fully qualified domain name (FQDN) must resolve to one such address. For split DNS, leave public access unchecked when Lidseerr sees the private address. The [reserved Docker names](installation.md#music-services-on-a-shared-docker-network) also require a shared Docker network.
- **Public HTTPS is opt-in per connection.** Check the spelling and ownership of the exact domain, enable **Use SSL** and select **Allow public HTTPS** for that name. Testing sends the credential to that server. All IPv4 answers must be public. A new host, port, protocol or path clears approval and the key field. Re-enter the key and test before saving.
- **Use exact DNS names.** Use ASCII letters, digits and hyphens in each label, without leading or trailing hyphens or a trailing dot. Use simple path components containing letters, digits, dashes or underscores. The wizard rejects localhost, public IP literals, IPv6, URL credentials, query strings and fragments. Redirects are never followed.
- **Check the port.** A full URL containing a dotted name or IPv4 address defaults to port 443 for HTTPS or 80 for HTTP. A short name starts with the service port. Enter a nonstandard port directly in the URL. See [connection examples](installation.md#custom-hostnames-and-domains).

For hostnames, the server queries DNS on every request and connects to a checked address. It rejects its own interface addresses and mixed public and private answers. If the DNS answers change from private to public or vice versa, Lidseerr stops sending requests. Check DNS before changing the access setting and testing again. Changing that setting counts as a destination change even when the URL stays the same.

## Optional operator configuration

For file-based setup, supply the matching environment variables below before startup. The same names and ports apply to operator URLs. For example, use `JELLYFIN_URL=http://jellyfin` with `JELLYFIN_ALLOW_PRIVATE_HTTP=1` and a dedicated `JELLYFIN_KEY_FILE` on a trusted network. Use absolute paths to separate regular files owned by the service account, mode 0600, in a private directory outside the checkout. Each file contains just the credential. Operator connections additionally permit `127.0.0.1` and local HTTP. For isolated private networks, set only the relevant `PLEX_ALLOW_PRIVATE_HTTP`, `JELLYFIN_ALLOW_PRIVATE_HTTP`, `NAVIDROME_ALLOW_PRIVATE_HTTP` or Lidarr `ALLOW_PRIVATE_HTTP` variable to `1` if needed. Restart, test and save the selection. A saved UI replacement takes precedence over old operator credentials. See [credential rotation](administration.md#rotate-a-music-service-credential).

| Source | Operator variables | Scope and protocol |
| --- | --- | --- |
| Plex | PLEX_URL, PLEX_KEY_FILE | [Plex Media Server](https://developer.plex.tv/pms/) JSON API, Plex token in the request header. The wizard lists music sections only. Select a music-only account or managed share. |
| Jellyfin | JELLYFIN_URL, JELLYFIN_KEY_FILE | [Jellyfin REST API](https://api.jellyfin.org/), MediaBrowser authorization with a server-issued token. The wizard needs permission to list [media folders](https://github.com/jellyfin/jellyfin/blob/master/Jellyfin.Api/Controllers/LibraryController.cs), which may require an elevated credential. Only music folders appear. |
| Navidrome | NAVIDROME_URL, NAVIDROME_KEY_FILE | [Navidrome Subsonic API](https://www.navidrome.org/docs/developers/subsonic-api/) using an API key from Players & API keys on a compatible server. Read operations use URL-encoded POST bodies. Use the server base without /rest. Use a dedicated account. [Artist lookups](https://opensubsonic.github.io/docs/endpoints/getartist/) can span folders, so saving shares all music the account can access. Password-only servers are unsupported. |
| Lidarr | LIDARR_URL, LIDARR_KEY_FILE | [Lidarr setup](import-assistance.md). Discover reads artist metadata and discographies. Only explicitly configured Lidarr backdrops may appear before sign-in. |

Example private configuration file with fictitious addresses and file paths. Load it from the project directory after initialization and build using `node --env-file=/absolute/path/to/lidseerr.env server/server.mts`. Choose one of the following groups for the shared music server. Configure Lidarr independently.

```dotenv
PLEX_URL=https://192.168.1.10:32400/
PLEX_KEY_FILE=/srv/lidseerr/private/plex

JELLYFIN_URL=https://music-box.home.arpa:8920/
JELLYFIN_KEY_FILE=/srv/lidseerr/private/jellyfin

NAVIDROME_URL=https://192.168.1.12:4533/
NAVIDROME_KEY_FILE=/srv/lidseerr/private/navidrome
```

For an operator-managed public HTTPS destination, set the matching `LIDARR_PUBLIC_HTTPS_HOST`, `PLEX_PUBLIC_HTTPS_HOST`, `JELLYFIN_PUBLIC_HTTPS_HOST` or `NAVIDROME_PUBLIC_HTTPS_HOST` to the exact lowercase domain only. Omit the scheme, port, path and any wildcard. Leave the corresponding HTTP exception off. For example, the following allows public HTTPS only for the named Plex server. Keep the approval variable unset for a private connection.

```dotenv
PLEX_URL=https://audio.example.org:32400/
PLEX_PUBLIC_HTTPS_HOST=audio.example.org
PLEX_KEY_FILE=/srv/lidseerr/private/plex
```

### Operator locks

`PLEX_SECTION_ID` (numeric music section), `JELLYFIN_LIBRARY_ID` (music folder UUID) or `NAVIDROME_LIBRARY_ID=account` pins one library. A sole pin can activate automatically on initial setup. Multiple saved selections or pins require an [administrator choice](platform.md). A pin cannot override a previously selected platform. Pins conflict with an app-managed or explicitly disconnected source. A matching `LIDARR_SUBMISSION_URL` authorizes [album submission](requests.md#operator-safeguards) for the active Lidarr destination. These controls lock address and key editing and disconnects. Remove the applicable lock and restart before changing that connection. Review pending work before enabling submissions.

For Lidarr submissions or public sign-in artwork, the operator must also match the saved DNS approval, including for a UI-managed connection. Set `LIDARR_PUBLIC_HTTPS_HOST` to the approved domain for public HTTPS and leave it unset for private access. A mismatch blocks startup with submissions enabled and prevents artwork publication.

## Search and artist identity

Search for an artist or album to look up matches in Lidarr and the shared library. Submitting sends your search text to Lidarr, which can forward it to its provider. Typing alone does not send a lookup. Use plain names of up to 100 characters. Direct identifier commands, URLs and control characters are rejected.

Administrators can separately enable **MusicBrainz search** in [Settings → Metadata Providers](settings.md). In Discover, explicitly choose MusicBrainz to send a search term to musicbrainz.org. Opening an artist sends the artist ID to look up albums and EPs. To request an album, Lidseerr must match both the artist and the release group in Lidarr. A MusicBrainz result alone cannot establish file coverage or start a request.

Optional MusicBrainz enrichment sends artist or release group identifiers for supplemental descriptions when members open Lidarr albums. Enabling enrichment leaves direct search off until an administrator chooses it.

When names overlap, compare the descriptors, release year and artist credit. Expand **MusicBrainz IDs** for the artist or album's release group. Local artist pages show up to 500 releases. Lidarr 3.1.6 does not provide a full discography for an artist outside its library. **Matching Albums** includes only results with the exact artist identifier. Search by album title if a release is missing.

If the metadata provider fails, Lidseerr labels any local artist or latest and upcoming album matches and offers a retry. An outage with no local results shows an error. A successful empty lookup shows **No matches**. Only registered local artwork is fetched through authenticated, same-origin routes. Remote artwork URLs are ignored. Supply licensed [catalog artwork](catalog-art.md) as a local fallback. Albums without art show a record and artists show their initials.

## Verify an album in Lidarr

Open a Lidarr album to check current files. The album dialog shows the last successful check time for the displayed observation or the time of a failed attempt. **Recheck** obtains fresh evidence. A release group can include standard and deluxe editions. Lidarr chooses the edition. The check uses one monitored release and its own expected tracks, without combining counts across editions.

| Display | Meaning |
| --- | --- |
| Missing | No record for the selected artist and release group, or no files for any of the expected tracks. A missing previously known local ID requires a new selection. |
| Partial import | Some expected tracks have distinct matching files. The list identifies the gaps by disc and track. |
| In Lidarr | Every expected track in a nonempty list maps to its own positive-size album file. |
| Unknown | The release, artist, track mapping or response is incomplete or inconsistent. Check again before acting. |

The metadata profile is checked separately. The existing artist's profile takes precedence when known. Otherwise Lidseerr uses the saved default for that Lidarr destination. Excluded EPs, unsupported release types and unknown profile rules are labeled explicitly. A profile error alone cannot invalidate independently verified local file coverage. These observations describe Lidarr's records. Playback libraries are checked independently.

## Scan playback libraries

After sharing music, open **Playback libraries** under the selected provider in Settings or **Settings → Jobs & Cache** as a recently signed-in administrator. **Scan now** reads the selected catalog and updates new, changed or deleted album records in SQLite. **Rebuild index** replaces all records for that provider on success. Both page through the complete catalog so that removals are visible even when a provider has no change feed. Scans store provider IDs, MusicBrainz references and a digest of each album title. They collect no listening history or audio.

The media server starts in **Manual only** mode. Choose hourly, every six hours or daily and save the provider options to enable automatic scans. The scheduler checks once a minute and scans the active server only. **Cancel scan** stops after the pending read and discards uncommitted results. A scan is limited to 25,000 albums, 500 pages of up to 100 albums and 15 minutes checked between reads.

An empty catalog clears the prior index. A failed or oversized scan keeps the last successful snapshot but marks availability unknown. Results expire after two scan intervals, or 48 hours for manual scans. If a selected section disappears or a known Plex or Jellyfin server ID changes during a scan, Lidseerr revokes the whole provider share. Test, select and save the libraries again before rescanning. Disconnecting or replacing a connection also invalidates its index, schedule and player links.

Open an album in Discover to compare the Lidarr edition with the scanned music collection.

- **Playable** requires a matching artist and release MBID, consistent release-group information and fresh track evidence from the provider. An exact release can identify the group through Lidarr if the library omits the group ID. Track counts, unique positions and available durations must agree within three seconds. If Lidarr supplies only an edition and count, the provider must have all positions in sequence. A standard release cannot fill deluxe-only gaps.
- **Unknown** includes stale scans, title-only matches, conflicting tags, incomplete tracks or unavailable evidence. Check the tags and rescan. At most three candidate copies per provider are checked in detail, each with up to 500 tracks.
- **Unavailable** means no matching copy was found in the current index. A different edition can be listed separately. These checks never change the Lidarr import status or submit requests.

Player links are optional. Enable **Open Plex albums on app.plex.tv** to use the identity discovered on the configured Plex server. For Jellyfin or Navidrome, set the trusted browser-facing HTTPS URL, including any base path. Use a full domain without credentials, tokens or query strings. Save and confirm before sharing. Members can see the player address, album ID and, where applicable, server ID when opening a link. The link expires after two minutes and is bound to the member and current scan. Recheck the album for a fresh link. Each player still requires its own sign-in and permissions. The badge describes the shared catalog, without testing playback for individual accounts.

## Data and limits

The optional Hide Available and Hide Requested filters affect Lidarr home shelves. Explicit searches remain unfiltered. The provider receives searches within its library. Protect provider logs, where search terms may appear. The browser receives selected presentation fields and same-origin artwork paths. Artist and image requests must match entries returned by the selected source. Covers are limited to JPEG, PNG and WebP signatures and 2 MB. Missing art uses a local icon. Private responses carry no-store headers.

Plex, Jellyfin and Navidrome show recent albums, artists represented in those albums and search results, up to 40 per category. Plex and Jellyfin artist pages are capped at 200 albums. Navidrome uses getArtist. JSON reads are bounded to 4 MB for these providers. Standard reads default to 12 seconds, adjustable from 5 to 60 seconds under **Settings → Network**. Lidarr shows its latest and upcoming releases per artist, recent artists and up to 500 albums per artist. A large Lidarr catalog can take tens of seconds to load. The artist catalog refreshes hourly on demand. Lidarr metadata lookups use the standard timeout and a 4 MB response limit. Artist discographies allow 60 seconds and 12 MB.

The shared in-memory cache holds at most 64 search and browse results. Optional image caching holds up to 16 images for five minutes. Clear these caches under **Settings → Jobs & Cache**. Successful text searches expire after one minute and other browse results after five minutes. Concurrent identical requests share work. Failed and fallback searches are not cached. Discover runs up to four concurrent operations across browsing and album checks, with separate artwork limits. Searches, artist lookups and album checks share a 30-per-minute account limit in addition to per-address limits. Album coverage is never served from this cache.

Tests use isolated HTTP servers for all three media protocols. These verify request paths, credential placement, query handling, artist navigation and images against synthetic responses. They do not certify a specific installed media server version. Listener and administrator browser checks used a disposable database. Lidarr browsing was also exercised against a live read-only source.
