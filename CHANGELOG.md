# Changelog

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
