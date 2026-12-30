# Discover and music libraries

Discover opens after sign-in for listeners. An administrator sees Setup until someone finishes the wizard. Choose a shared library at the top right, type an artist or album in the global search box and press Enter. Select a shelf title to expand it. Use the arrows, horizontal scrolling or swipe to move through a shelf. Choose an artist to see releases or an album to inspect the credit, year and available metadata. Escape closes the album and returns focus. The source stays selected during searches.

All signed-in accounts see the same catalog within each configured source. Use credentials limited to the intended music collection wherever possible. Upstream restrictions on individual end users do not carry over. Listing an album does not verify import completeness, personal playback access or availability of a particular edition. Discover never initiates a download, changes monitoring or streams music.

## Connect from Setup or Settings

1. [Sign in as an administrator](authentication.md) within five minutes of editing a connection. Use the initial **Setup** wizard or open **Settings → Services** for Lidarr. Plex, Jellyfin and Navidrome have their own Settings tabs. Use HTTPS to access Lidseerr remotely. Keep request bodies and credentials out of proxy logs.
2. Enter the service’s literal private IPv4 address (`10.0.0.0/8`, `172.16.0.0/12` or `192.168.0.0/16`), port and optional **URL Base**, or paste a full base URL. Use simple path components containing letters, digits, dashes or underscores. On a trusted [shared Docker network](installation.md#music-services-on-a-shared-docker-network), each provider also accepts its matching name (`lidarr`, `plex`, `jellyfin` or `navidrome`). Other hostnames, localhost, public addresses, URL credentials, query strings and redirects are rejected. Keep **Use SSL** enabled with a certificate valid for that IP or name. Set `NODE_EXTRA_CA_CERTS` on the server for a private CA. Allowing HTTP requires explicit approval for that connection and exposes the key to anyone monitoring the LAN.
3. Supply a dedicated API key or Plex token. Choose **Test connection**. This makes read requests and clears the key field. A successful test belongs to the current administrator session, service and configuration revision for five minutes. The address appears in Settings. Saved keys cannot be read back.
4. For Lidarr, choose a root folder, quality profile and metadata profile. For the other services, select one library per provider and confirm sharing with all signed-in users. Check Navidrome’s account-wide scope below. **Save** rechecks the choices, verifies media browsing and switches the active connection immediately. It leaves Lidarr writes disabled unless separately approved by the operator.
5. Repeat for any other services. Skip unused services. In the wizard, choose **Finish setup** to open Discover and check the shared music before inviting listeners. A failed check leaves the active selection intact. Reload and test again after a competing change or expired test.

Use **Edit connection** and supply a fresh credential to change the destination or replace a key. Revoke the old credential at the provider after verifying the replacement. **Disconnect** removes the selection for everyone, retires the app-managed file and clears a matching default source. It preserves request history and leaves operator files untouched. Revoke the upstream key separately. The disconnect persists across restarts even if old environment variables remain. Reconnect through Settings to resume.

Lidarr blocks disconnects during active requests, queued submissions or import checks. Changing a destination or profile also has [request safeguards](administration.md#validate-changes). Saving the same destination, version and profile choices preserves existing verification.

## Optional operator configuration

For file-based setup, supply the matching environment variables below before startup. The same Docker names and ports apply to operator URLs. For example, use `JELLYFIN_URL=http://jellyfin` with `JELLYFIN_ALLOW_PRIVATE_HTTP=1` and a dedicated `JELLYFIN_KEY_FILE` on a trusted network. Use absolute paths to separate regular files owned by the service account, mode 0600, in a private directory outside the checkout. Each file contains just the credential. Operator connections additionally permit `127.0.0.1` and local HTTP. For isolated private networks, set only the relevant `PLEX_ALLOW_PRIVATE_HTTP`, `JELLYFIN_ALLOW_PRIVATE_HTTP`, `NAVIDROME_ALLOW_PRIVATE_HTTP` or Lidarr `ALLOW_PRIVATE_HTTP` variable to `1` if needed. Restart, test and save the selection. A saved UI replacement takes precedence over old operator credentials. See [credential rotation](administration.md#rotate-a-music-service-credential).

| Source | Operator variables | Scope and protocol |
| --- | --- | --- |
| Plex | PLEX_URL, PLEX_KEY_FILE | [Plex Media Server](https://developer.plex.tv/pms/) JSON API, Plex token in the request header. The wizard lists music sections only. Select a music-only account or managed share. |
| Jellyfin | JELLYFIN_URL, JELLYFIN_KEY_FILE | [Jellyfin REST API](https://api.jellyfin.org/), MediaBrowser authorization with a server-issued token. The wizard needs permission to list [media folders](https://github.com/jellyfin/jellyfin/blob/master/Jellyfin.Api/Controllers/LibraryController.cs), which may require an elevated credential. Only music folders appear. |
| Navidrome | NAVIDROME_URL, NAVIDROME_KEY_FILE | [Navidrome Subsonic API](https://www.navidrome.org/docs/developers/subsonic-api/) using an API key from Players & API keys on a compatible server. Read operations use URL-encoded POST bodies. Use the server base without /rest. Use a dedicated account. [Artist lookups](https://opensubsonic.github.io/docs/endpoints/getartist/) can span folders, so saving shares all music the account can access. Password-only servers are unsupported. |
| Lidarr | LIDARR_URL, LIDARR_KEY_FILE | [Lidarr setup](import-assistance.md). Discover reads artist metadata and discographies. Only explicitly configured Lidarr backdrops may appear before sign-in. |

Example private configuration file with fictitious addresses and file paths. Load it from the project directory after initialization and build using `node --env-file=/absolute/path/to/lidseerr.env server/server.mts`. Use any subset of the complete groups.

```dotenv
PLEX_URL=https://192.168.1.10:32400/
PLEX_KEY_FILE=/srv/lidseerr/private/plex

JELLYFIN_URL=https://192.168.1.11:8920/
JELLYFIN_KEY_FILE=/srv/lidseerr/private/jellyfin

NAVIDROME_URL=https://192.168.1.12:4533/
NAVIDROME_KEY_FILE=/srv/lidseerr/private/navidrome
```

### Operator locks

`PLEX_SECTION_ID` (numeric music section), `JELLYFIN_LIBRARY_ID` (music folder UUID) or `NAVIDROME_LIBRARY_ID=account` pins and immediately shares the chosen library at startup, bypassing wizard confirmation. Pins conflict with an app-managed or explicitly disconnected source. A matching `LIDARR_SUBMISSION_URL` authorizes [album submission](requests.md#operator-safeguards) for the active Lidarr destination. These controls lock address and key editing and disconnects. Remove the applicable lock and restart before changing that connection. Review pending work before enabling submissions.

## Search and artist identity

Choose **Lidarr** and submit an artist or album name to search its metadata service. Submitting sends your search text to Lidarr, which can forward it to its provider. Typing alone does not send a lookup. Use plain names of up to 100 characters. Direct identifier commands, URLs and control characters are rejected. The other sources search their selected library.

Optional MusicBrainz enrichment in [Settings](settings.md) sends artist or release group identifiers to MusicBrainz for supplemental descriptions. Lidarr remains the source for matching, requests and verification.

When names overlap, compare the descriptors, release year and artist credit. Expand **MusicBrainz IDs** for the artist or album's release group. Local artist pages show up to 500 releases. Lidarr 3.1.6 does not provide a full discography for an artist outside its library. **Matching Albums** includes only results with the exact artist identifier. Search by album title if a release is missing.

If the metadata provider fails, Lidseerr labels any local artist or latest and upcoming album matches and offers a retry. An outage with no local results shows an error. A successful empty lookup shows **No matches**. Only registered local artwork is fetched through authenticated, same-origin routes. Remote artwork URLs are ignored and missing covers use a placeholder.

## Verify an album in Lidarr

Open a Lidarr album to check current files. The album dialog shows the last successful check time for the displayed observation or the time of a failed attempt. **Recheck** obtains fresh evidence. A release group can include standard and deluxe editions. Lidarr chooses the edition. The check uses one monitored release and its own expected tracks, without combining counts across editions.

| Display | Meaning |
| --- | --- |
| Missing | No record for the selected artist and release group, or no files for any of the expected tracks. A missing previously known local ID requires a new selection. |
| Partial import | Some expected tracks have distinct matching files. The list identifies the gaps by disc and track. |
| In Lidarr | Every expected track in a nonempty list maps to its own positive-size album file. |
| Unknown | The release, artist, track mapping or response is incomplete or inconsistent. Check again before acting. |

The metadata profile is checked separately. The existing artist's profile takes precedence when known. Otherwise Lidseerr uses the saved default for that Lidarr destination. Excluded EPs, unsupported release types and unknown profile rules are labeled explicitly. A profile error alone cannot invalidate independently verified local file coverage. These observations describe Lidarr's records. Playback and actual filesystem access are outside the check. Plex, Jellyfin and Navidrome entries keep their source labels without guessing a Lidarr match.

## Data and limits

Select a default source under **Settings → General** or use the first active source automatically. The optional Hide Available and Hide Requested filters affect Lidarr home shelves. Explicit searches remain unfiltered. The provider receives searches within its library. Protect provider logs, where search terms may appear. The browser receives selected presentation fields and same-origin artwork paths. Artist and image requests must match entries returned by the selected source. Covers are limited to JPEG, PNG and WebP signatures and 2 MB. Missing art uses a local icon. Private responses carry no-store headers.

Plex, Jellyfin and Navidrome show recent albums, artists represented in those albums and search results, up to 40 per category. Plex and Jellyfin artist pages are capped at 200 albums. Navidrome uses getArtist. JSON reads are bounded to 4 MB for these providers. Standard reads default to 12 seconds, adjustable from 5 to 60 seconds under **Settings → Network**. Lidarr shows its latest and upcoming releases per artist, recent artists and up to 500 albums per artist. A large Lidarr catalog can take tens of seconds to load. The artist catalog refreshes hourly on demand. Lidarr metadata lookups use the standard timeout and a 4 MB response limit. Artist discographies allow 60 seconds and 12 MB.

The shared in-memory cache holds at most 64 search and browse results. Optional image caching holds up to 16 images for five minutes. Clear these caches under **Settings → Jobs & Cache**. Successful text searches expire after one minute and other browse results after five minutes. Concurrent identical requests share work. Failed and fallback searches are not cached. Discover runs up to four concurrent operations across browsing and album checks, with separate artwork limits. Searches, artist lookups and album checks share a 30-per-minute account limit in addition to per-address limits. Album coverage is never served from this cache.

Tests use isolated HTTP servers for all three media protocols. These verify request paths, credential placement, query handling, artist navigation and images against synthetic responses. They do not certify a specific installed media server version. Listener and administrator browser checks used a disposable database. Lidarr browsing was also exercised against a live read-only source.
