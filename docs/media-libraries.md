# Discover and music libraries

Discover opens after sign-in for listeners. An administrator sees Setup until someone finishes the wizard. Choose a shared library at the top right, type an artist or album in the global search box and press Enter. Select a shelf title to expand it. Use the arrows, horizontal scrolling or swipe to move through a shelf. Choose an artist to see releases or an album to inspect the credit, year and available metadata. Escape closes the album and returns focus. The source stays selected during searches.

All signed-in accounts see the same catalog within each configured source. Use credentials limited to the intended music collection wherever possible. Upstream restrictions on individual end users do not carry over. Listing an album does not verify import completeness, personal playback access or availability of a particular edition. Discover never initiates a download, changes monitoring or streams music.

## Prepare each service on the server

1. Choose a private server and create a dedicated credential with the smallest available library scope. Treat administrative keys as high privilege. Put each credential alone in its own regular, owner-only file outside the checkout. Use an absolute path, owner equal to the Lidseerr process user, mode 0600 and a private parent directory. Do not include secrets in environment values, URLs, shell history or Git.
2. Set the corresponding environment variables below. Omit all variables for unused services. Use HTTPS with a certificate valid for the private IP and an optional fixed base path. For private CAs, use NODE_EXTRA_CA_CERTS. The server accepts literal private IPv4 addresses and local loopback only. Private HTTP exposes credentials to observers and needs separate approval for each connection. For an isolated network, explicitly set only the relevant PLEX_ALLOW_PRIVATE_HTTP, JELLYFIN_ALLOW_PRIVATE_HTTP or NAVIDROME_ALLOW_PRIVATE_HTTP variable to 1. Loopback development may use HTTP. Redirects are rejected.
3. Restart Lidseerr. The browser cannot set an address, view a key or upload a key. Lidarr becomes available for read-only Discover and Import Assistance as soon as configured. By default the other services wait for an administrator to test and save a music selection.
4. Use [Service health](administration.md) to test a connection or validate a staged replacement. For single-file rotation, replace the active file, restart, test the connection and revoke the previous credential. To disconnect a service, remove its variables and restart. Revoke the old credential. Never reuse a key at a different address. Removing the variables leaves the previous selection in the database. Restoring the same service at the same address can reactivate that selection.

| Source | Required settings | Scope and protocol |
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

## Complete Setup as an administrator

1. [Create the first account](authentication.md) or sign in as an administrator. Open **Setup**. Saving or finishing requires a sign-in within five minutes. If prompted, sign out and back in.
2. In **Lidarr**, select **Test connection**. Choose the root folder, quality profile and metadata profile, then **Save Lidarr**. These defaults enable [album requests](requests.md). Saving leaves Lidarr unchanged. Re-saving invalidates the previous verification for pending and queued requests. Skip any service you do not need.
3. In **Media libraries**, choose Plex, Jellyfin or Navidrome. Select **Test connection**, pick a library and confirm that every signed-in user may see it. Select **Save** for that provider. Repeat for any others. Only one selection per provider is supported.
4. Review the saved settings. **Finish setup** opens Discover. **Finish and open People** lets you create invitations manually. Check that the intended music appears in Discover before inviting listeners. You can return to Setup later.

Each save rechecks the choices and tests browsing for media libraries. It applies immediately. **Verified** identifies the last successful save and its timestamp. A failed check leaves the previous selection intact. Tests expire after five minutes. If another administrator changes settings, reload Setup and retest.

### Operator overrides and upgrades

Operators can pin a selection with `PLEX_SECTION_ID` (numeric music section), `JELLYFIN_LIBRARY_ID` (music folder UUID) or `NAVIDROME_LIBRARY_ID=account`. Pinning makes that library active on startup for all members, bypassing wizard confirmation. The wizard only offers the pinned selection. Remove the pin and restart to choose a different library. Existing Plex and Jellyfin pins continue to work. **When upgrading Navidrome from schema 2**, confirm sharing in the wizard or explicitly pin the account. A URL and key alone no longer enable automatic sharing on upgrade.

## Search and artist identity

Choose **Lidarr** and submit an artist or album name to search its metadata service. Submitting sends your search text to Lidarr, which can forward it to its provider. Typing alone does not send a lookup. Use plain names of up to 100 characters. Direct identifier commands, URLs and control characters are rejected. The other sources search their selected library.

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

The first active source in table order opens by default. The provider receives searches within its library. Protect provider logs, where search terms may appear. The browser receives selected presentation fields and same-origin artwork paths. Artist and image requests must match entries returned by the selected source. Covers are limited to JPEG, PNG and WebP signatures and 2 MB. Missing art uses a local icon. Private responses carry no-store headers.

Plex, Jellyfin and Navidrome show recent albums, artists represented in those albums and search results, up to 40 per category. Plex and Jellyfin artist pages are capped at 200 albums. Navidrome uses getArtist. JSON reads are bounded to 4 MB and 12 seconds for these providers. Lidarr shows its latest and upcoming releases per artist, recent artists and up to 500 albums per artist. A large Lidarr catalog can take tens of seconds to load. The artist catalog refreshes hourly on demand. Lidarr metadata lookup calls have a 10-second timeout and a 4 MB response limit. Artist discographies allow 60 seconds and 12 MB.

The shared in-memory cache holds at most 64 search and browse results. Successful text searches expire after one minute and other browse results after five minutes. Concurrent identical requests share work. Failed and fallback searches are not cached. Discover runs up to four concurrent operations across browsing and album checks, with separate artwork limits. Searches, artist lookups and album checks share a 30-per-minute account limit in addition to per-address limits. Album coverage is never served from this cache.

Tests use isolated HTTP servers for all three media protocols. These verify request paths, credential placement, query handling, artist navigation and images against synthetic responses. They do not certify a specific installed media server version. Listener and administrator browser checks used a disposable database. Lidarr browsing was also exercised against a live read-only source.
