# Discover and music libraries

Discover opens after sign-in. Choose a shared library at the top right, type an artist or album in the global search box and press Enter. Select a shelf title to expand it. Use the arrows, horizontal scrolling or swipe to move through a shelf. Choose an artist to see releases or an album to inspect the credit, year and available metadata. Escape closes the album and returns focus. The source stays selected during searches.

All signed-in accounts see the same catalog within each configured source. Use credentials limited to the intended music collection wherever possible. Upstream restrictions on individual end users do not carry over. Listing an album does not verify import completeness, personal playback access or availability of a particular edition. Discover never initiates a download, changes monitoring or streams music.

## Connect a source

1. Choose a private server and create a dedicated credential with the smallest available library scope. Treat administrative keys as high privilege. Put each credential alone in its own regular, owner-only file outside the checkout. Use an absolute path, owner equal to the Lidseerr process user, mode 0600 and a private parent directory. Do not include secrets in environment values, URLs, shell history or Git.
2. Set the corresponding environment variables below. Omit all variables for unused services. Use HTTPS with a certificate valid for the private IP and an optional fixed base path. For private CAs, use NODE_EXTRA_CA_CERTS. The server accepts literal private IPv4 addresses and local loopback only. Private HTTP exposes credentials to observers and needs separate approval for each connection. For an isolated network, explicitly set only the relevant PLEX_ALLOW_PRIVATE_HTTP, JELLYFIN_ALLOW_PRIVATE_HTTP or NAVIDROME_ALLOW_PRIVATE_HTTP variable to 1. Loopback development may use HTTP. Redirects are rejected.
3. Restart Lidseerr with the configuration. Sign in as administrator, open **Connection → Media libraries** and test each configured service. A successful empty response is distinct from a failed check. Confirm the intended content under Discover with a listener account before sharing access.
4. To rotate a key, revoke it at the source, replace the file and restart. Remove a connection by unsetting its variables and restarting. Revoke the old credential. Never reuse a key at a different address.

| Source | Required settings | Scope and protocol |
| --- | --- | --- |
| Plex | PLEX_URL, PLEX_KEY_FILE, PLEX_SECTION_ID | [Plex Media Server](https://developer.plex.tv/pms/) JSON API, Plex token in the request header. Set the numeric section ID for Music, not a server identifier. Select a music-only account or managed share. |
| Jellyfin | JELLYFIN_URL, JELLYFIN_KEY_FILE, JELLYFIN_LIBRARY_ID | [Jellyfin REST API](https://api.jellyfin.org/), MediaBrowser authorization with a server-issued token. Set the music folder UUID as the parent. Use a restricted service identity where possible. |
| Navidrome | NAVIDROME_URL, NAVIDROME_KEY_FILE | [Navidrome Subsonic API](https://www.navidrome.org/docs/developers/subsonic-api/) using an API key from Players & API keys on a compatible server. Read operations use URL-encoded POST bodies. Use the server base without /rest. Password-only servers are unsupported. |
| Lidarr | LIDARR_URL, LIDARR_KEY_FILE | [Lidarr setup](import-assistance.md). Discover reads artist metadata and discographies. Only explicitly configured Lidarr backdrops may appear before sign-in. |

Example private configuration file with fictitious addresses and file paths. Load it from the project directory after initialization and build using `node --env-file=/absolute/path/to/lidseerr.env server/server.mts`. Use any subset of the complete groups.

```dotenv
PLEX_URL=https://192.168.1.10:32400/
PLEX_KEY_FILE=/srv/lidseerr/private/plex
PLEX_SECTION_ID=4

JELLYFIN_URL=https://192.168.1.11:8920/
JELLYFIN_KEY_FILE=/srv/lidseerr/private/jellyfin
JELLYFIN_LIBRARY_ID=00000000-0000-0000-0000-000000000001

NAVIDROME_URL=https://192.168.1.12:4533/
NAVIDROME_KEY_FILE=/srv/lidseerr/private/navidrome
```

## Data and limits

The first configured source in table order opens by default. The provider receives searches within its library. Protect provider logs, where search terms may appear. The browser receives selected presentation fields and same-origin artwork paths. Artist and image requests must match entries returned by the selected source. Covers are limited to JPEG, PNG and WebP signatures and 2 MB. Missing art uses a local icon. Private responses carry no-store headers.

Plex, Jellyfin and Navidrome show recent albums, artists represented in those albums and search results, up to 40 per category. Plex and Jellyfin artist pages are capped at 200 albums. Navidrome uses getArtist. JSON reads are bounded to 4 MB and 12 seconds for these providers. Lidarr shows its latest and upcoming releases per artist, recent artists and up to 500 albums per artist. Its search covers artist names and those latest and upcoming records. Browse discographies for older albums. A large Lidarr catalog can take tens of seconds to load. The artist catalog refreshes hourly on demand. Browse results share a bounded five-minute cache within the process.

Tests use isolated HTTP servers for all three media protocols. These verify request paths, credential placement, query handling, artist navigation and images against synthetic responses. They do not certify a specific installed media server version. Listener and administrator browser checks used a disposable database. Lidarr browsing was also exercised against a live read-only source.
