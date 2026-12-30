# Changelog

## Unreleased

- Browse and request from a single catalog. Artist and release identifiers match library copies to Lidarr albums. The cards show library, file, import and request status.
- Navigate with Seerr-style desktop and mobile menus, global search, separate Albums and Artists views, a profile menu and permission-aware queue counts.
- Choose one playback server for the shared catalog, playback checks and user imports. An existing single selection carries over. With several previously active providers, choose one before resuming playback and imports.
- Invite listeners from the active Plex, Jellyfin or Navidrome directory. Navidrome also supports a local roster export. Members set a local password with a private one-time invitation.
- Back up the complete stopped data directory before schema 11. Restore the matching pre-upgrade data and image together for rollback.

## v0.2.0

- Review one or more albums, follow existing requests and track delivery from Discover. Request history includes filters, direct links, approval options, edition checks, queue estimates and a guarded retry.
- Select multiple Plex or Jellyfin libraries, schedule scans and verify playback by artist, edition and tracks. Navidrome uses the connected account’s view.
- Customize Discover, filter results, browse related music, keep a private watchlist, report issues and receive release notices. Staff can block music and manage issue threads.
- Manage role defaults, individual access, bulk account changes, quota windows and delivery presets. Configure optional verified account email, browser devices and event preferences.
- Inspect jobs, caches and redacted diagnostics. Add the app to a home screen. Spanish and Arabic cover core navigation and workflows with English fallback.
- Open **Request music** from Discover or My Requests, including when a playback library is selected. Album details explain request restrictions and paused delivery.
- Enable MusicBrainz search separately in Metadata Providers. Members choose when to search for artists and albums. Only an exact Lidarr artist and release-group match can enter the request flow.
- Use custom hostnames and FQDNs for Lidarr, Plex, Jellyfin and Navidrome. DNS stays private by default. Public HTTPS requires approval for an exact domain. Recheck DNS and pin the address on every operation.
- Schema 10 preserves existing connections and starts new network permissions, email recovery and playback scans off. Back up the stopped data directory before upgrade. Roll back with the previous image and its matching backup.

## v0.1.2

- Plex, Jellyfin and Navidrome now accept their own Docker service names in Setup, Settings and operator configuration. The short URLs are `http://plex`, `http://jellyfin` and `http://navidrome`. Each connection still needs its own HTTP approval.
- Lidseerr resolves each provider’s name through Docker on every request. Custom ports and URL bases are preserved across restarts. Jellyfin defaults to 8096 over HTTP and 8920 over HTTPS.
- Updated the Alpine musl runtime to 1.2.6-r9 for amd64 and arm64 builds.
- Existing IP connections need no changes or database migration. Before returning to v0.1.1, change any new media aliases back to private IPs or restore the pre-upgrade backup.

## v0.1.1

- Fixed [#62](https://github.com/cryptnetworks/Lidseerr/issues/62). Lidarr setup and service settings now accept `http://lidarr` on a shared Docker network. The default port is 8686. The saved name follows container address changes.
- Connection tests now explain a timeout or missing Docker peer. HTTP still requires explicit approval. Other media integrations keep their existing address rules.
- No database migration is required. Existing IP connections remain unchanged. Back up the data directory before upgrading. Before rolling back to v0.1.0, switch any saved Docker name back to a supported private IP or restore the pre-upgrade backup.

## v0.1.0

First public release of Lidseerr, a self-hosted music request app for Lidarr.

- Browse music from Lidarr and optional Plex, Jellyfin and Navidrome libraries. Request albums and EPs, follow existing requests and review progress.
- Administer local accounts, invitations, permissions, quotas, connections and notifications. Automatic Lidarr submissions require explicit operator configuration.
- Use Import Assistance to compare standard and deluxe editions and identify missing tracks. Correct matches in Lidarr. A clean preview never completes a request without verified track files.
- Run the same release on Linux arm64 or amd64. Both architectures include non-root images, Compose setup, signed verification material, provenance and software bills of materials.

### Installation and limits

Start with the [installation guide](docs/installation.md) and [verification instructions](docs/release-verification.md). Use one instance and a local SQLite volume. First-run Compose setup requires an interactive terminal. Keep the host port on loopback and put remote access behind a trusted HTTPS proxy. Shared catalog entries are visible to every signed-in user.

The isolated import lab covers Lidarr 3.1.6.5079 using generated audio and a seeded submitted request. Other upstream versions should remain read-only until tested. No production download, notification delivery or third-party service account is required for the test suite.

Back up the stopped data directory and matching credential files before migrating to schema 8. To roll back, restore the previous image and its own pre-upgrade snapshot together. Report security issues [privately](SECURITY.md).
