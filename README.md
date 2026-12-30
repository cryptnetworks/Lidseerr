# Lidseerr

A self-hosted music request application for Lidarr, inspired by [Seerr](https://docs.seerr.dev/).

Discover music from Lidarr and one shared Plex, Jellyfin or Navidrome server in a [single catalog](docs/catalog.md). Check availability directly on the artwork, [request albums and EPs](docs/requests.md) and follow progress from approval to [verified track files](docs/media-libraries.md#verify-an-album-in-lidarr). **Lidarr writes and external alerts are off by default.**

When an import stalls, [Import Assistance](docs/import-assistance.md) compares the monitored and detected editions, including standard and deluxe releases. Administrators can review missing tracks, correct the match in Lidarr and recheck the import. Members get [notifications](docs/notifications.md) without seeing private queue diagnostics.

See the [Seerr feature comparison and delivery plan](docs/seerr-parity.md) for music workflows and acceptance tests.

**Start a request** from the search bar or an album card. A green check marks a library listing or a verified import. Open the album for edition and playback details. Find an album in Lidarr or explicitly search MusicBrainz when enabled. Check the artist, edition and files. Request one album or review selected albums together. Follow existing requests without another charge.

See the [workflow and permissions](docs/request-parity.md), [library scans and player links](docs/media-libraries.md), [watchlists and issues](docs/lists.md), [personal alerts and recovery](docs/member-mail.md) and [milestone evidence and limitations](docs/parity-delivery.md). Upgrading to v0.2.0 requires a [complete backup before schema 10](docs/storage.md).

**Development branch** — The redesigned catalog and [user imports](docs/provisioning.md) require schema 11. Back up the stopped data directory before upgrading. If more than one media server was active, [choose one in Settings](docs/platform.md). The installation instructions below refer to the tagged release.

## Install with Docker Compose

For Linux amd64 or arm64, start with the [v0.2.0 release](https://github.com/cryptnetworks/Lidseerr/releases/tag/v0.2.0), [verify the image](docs/release-verification.md) and follow the [installation guide](docs/installation.md). If the release or evidence is missing, wait for a verified release. From the directory containing the tagged [compose.yaml](compose.yaml), run these commands for a **new** installation.

```sh
docker compose pull lidseerr
docker compose run --rm --no-deps lidseerr node server/bootstrap.mts operator
docker compose up -d --wait lidseerr
```

Replace `operator` with your administrator username. Enter the password twice in the terminal and wait for confirmation before starting Lidseerr. Sign in at [http://127.0.0.1:5056](http://127.0.0.1:5056). Compose publishes only on the host's loopback interface. See [remote access](docs/installation.md#access-through-a-trusted-proxy), [upgrades and rollback](docs/installation.md#upgrade-and-rollback) and [administrator recovery](docs/installation.md#administrator-recovery).

Use [Lidarr 3.1.6.5079](docs/lidarr-compatibility.md) for tested album submissions. Keep other versions read-only. See [Settings](docs/settings.md), [member policies and service health](docs/administration.md), [activity history](docs/audit.md) and [private security reporting](SECURITY.md).

## Run locally

For development from source, use Node 24.12 or later in the Node 24 line and pnpm 11.25. Run from the repository root on a trusted, isolated host. **Anyone with direct local access can claim an uninitialized administrator account after `pnpm init-db`.** Keep the reverse proxy disconnected and `PUBLIC_ORIGIN` unset until you create that account. No Lidarr connection is required.

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm build
pnpm test
pnpm init-db
pnpm start
```

Run `pnpm init-db` only once. Open [Lidseerr directly on loopback](http://127.0.0.1:5056) or use a [same-port SSH tunnel](docs/authentication.md#first-sign-in). Create the first administrator with just a username and a password of 15–256 characters. First-account creation rejects forwarded HTTP requests. For HTTPS, set `PUBLIC_ORIGIN` after creating the account, restart with `pnpm start` and sign in again.

## Connect your library

Use **Setup** to connect Lidarr and choose one of Plex, Jellyfin or Navidrome. Enter a private IPv4 address and port or use a [shared Docker network](docs/installation.md#music-services-on-a-shared-docker-network). Paste the matching Docker URL (`http://lidarr`, `http://plex`, `http://jellyfin` or `http://navidrome`). Prefer HTTPS when supported. HTTP requires separate approval for each service. Enter the API key or Plex token last. Choose **Test connection**, then select the Lidarr root folder and profiles or the music library to share. **Save** applies each service immediately. All services are optional. **Finish setup** opens Discover.

To change connections later, open **Settings → Services** for Lidarr or **Settings → Media Server** for playback. This tab takes the selected server’s name. See the [four-service setup guide](docs/media-libraries.md) for transport requirements, operator controls and disconnect behavior.

Use **Users → Import Users** to select listeners from the active server or **Users** to generate a one-use invitation, share the code privately and have the recipient select **Use an invitation**. Invitations expire after 24 hours. Administrators can revoke unused codes. Changes to roles, access or invitations require an administrator sign-in within five minutes. Changing someone's access signs them out. Self-demotion and self-disablement are blocked.

| Access | Capabilities |
| --- | --- |
| Listener | Browse and search, open albums and discographies, check Lidarr file coverage, request or follow music, view personal history and change own password. No import diagnostics or staff data. |
| Trusted listener | Listener access with an explicit automatic approval grant. Quotas still apply. |
| Moderator | Listener access plus request review, delivery status, aggregate service health and read-only Import Assistance. |
| Administrator | Moderator access plus import scans, service setup, accounts, invitations, request limits, auto-approval grants and activity. |

Changing a password revokes other sessions. Sessions expire after 30 minutes idle or seven days absolute. If locked out, follow the offline administrator recovery procedure for [Compose](docs/installation.md#administrator-recovery) or [source installations](docs/authentication.md#recover-an-existing-administrator). Recovery signs out everyone and revokes outstanding invitations. Keep a second trusted administrator and protected backups.

## Configuration

Use only libraries intended for **every signed-in user**. Media connections do not provide login or playback. The server stores credentials entered in Settings in owner-only files under the private data directory. [Operator-supplied credentials](docs/media-libraries.md#optional-operator-configuration) remain supported.

**Upgrading from schemas 1–7** requires a backup of the stopped data directory. Startup migrates SQLite to schema 8 and preserves existing accounts, settings, grants, holds and request history. For all future backups, keep SQLite and the matching `managed-credentials/` directory together. Restoring a snapshot can revive invitations, sessions and queued deliveries. Follow the [backup and recovery guide](docs/storage.md) before reconnecting services.

| Variable | Purpose |
| --- | --- |
| LIDSEERR_IMAGE | Compose image override. Defaults to `ghcr.io/cryptnetworks/lidseerr:v0.2.0`. Pin the verified digest for repeatable deployments. |
| LIDSEERR_DATA | Local persistent directory, default `~/.lidseerr` from source. Compose mounts its private volume at `/data`. |
| LIDSEERR_BIND | Defaults to `127.0.0.1` from source. Compose uses `0.0.0.0` inside its private bridge only after terminal setup. |
| PORT | Application port, default 5056. |
| PUBLIC_ORIGIN | Leave unset for first sign-in. For an HTTPS reverse proxy on the same host, use the exact HTTPS origin without a trailing slash, preserve its Host and keep the upstream private. |
| LIDARR_URL | Optional operator-supplied Lidarr address. See the [integration guide](docs/import-assistance.md). |
| Optional service-specific `*_KEY_FILE_B` | Second operator-provisioned path for [validated key rotation](docs/administration.md#rotate-a-music-service-credential). Leave unset for single-file operation. |
| LIDARR_KEY_FILE | Owner-only key file for an operator-configured Lidarr connection. Omit for setup through the UI. |
| DISCORD_WEBHOOK_FILE | Optional absolute path to an owner-only [staff webhook file](docs/notifications.md). Enabling staff alerts also requires an administrator action. |
| LIDARR_SUBMISSION_URL | Leave unset for read-only access. An exact match with the active Lidarr base URL at startup locks connection editing, enables [album-only delivery](docs/requests.md#operator-safeguards) and can release queued approvals. |
| PUBLIC_BACKDROPS | Optional. Use `random` for library-wide artist fanart or choose up to eight IDs such as `artist:12,album:45`. **Anyone who can reach sign-in can see the selected art. Random mode includes current and future artists.** Leave unset to use only the bundled concert scene. |

The [Compose file](compose.yaml) forwards selected settings. File-based integrations require separate private mounts and explicit variables. Use plain HTTP only for local access to Lidseerr. The reverse proxy must terminate TLS for remote access. Login limits apply by username and connecting IP, so users sharing a proxy also share that limit. `GET /health` checks liveness and `GET /ready` checks local worker readiness.

## From the standalone Import Assistance preview

Stop the old console. Back up its database and keep the original. **Instead of** the fresh initialization command, run this once with a new data directory.

```sh
pnpm init-db "$HOME/.lidseerr-assistance/holds.sqlite"
```

This copies the trusted preview database through SQLite backup, then adds accounts, invitations and sessions in a versioned transaction. It refuses to overwrite an existing application database. The old access code has no authority here. Create the first administrator and use the same Lidarr base URL to see the original holds. If you need to roll back, stop the new application and use the untouched original with the old version. New account and event changes do not transfer back.

## Development

The client lives in `web/`, the API in `server/` and shared data contracts in `shared/`. The build rejects server and lab code in the browser bundle. The current implementation uses Node SQLite in WAL mode and explicit versioned SQL. Account data, hashed sessions, invitations, holds, requests, jobs and audit events share one database. The API uses Argon2id for passwords and stores only hashes of invitation codes.

- [Developer workflow and CI](docs/development.md)
- [Linux arm64 and amd64 beta images and verification](docs/beta-verification.md)
- [Lidarr compatibility matrix](docs/lidarr-compatibility.md)
- [Import Assistance and Lidarr configuration](docs/import-assistance.md)
- [Product and architecture](docs/design.md)
- [Security architecture](docs/security-architecture.md) and [verification plan](docs/security-verification.md)
- [Frontend reuse policy](docs/frontend-reuse.md)
- [Disposable matching lab](probes/lidarr/README.md)
- [GitHub milestones](https://github.com/cryptnetworks/Lidseerr/milestones) · [MIT license](LICENSE)

### Sign-in artwork

Set `LIDARR_URL` to the exact active Lidarr base and explicitly set `PUBLIC_BACKDROPS`, then restart to load the selected artwork. A different destination selected in Settings cannot automatically publish art before sign-in. Only JPEGs up to 2 MB are accepted. Missing artwork falls back to the bundled scene when no selection loads. Multiple selections fade every six seconds unless reduced motion is enabled. Browsers load images from Lidseerr without contacting Lidarr or an external image service.

Set `PUBLIC_BACKDROPS=random` and restart for automatic selection. Lidseerr reads the full artist list on startup and refreshes it hourly on demand. The catalog alone has a 64 MB limit and 90-second timeout. Sign-in remains available while it loads. Only artists with fanart enter the shuffle, including unmonitored artists. No remote image URLs from the catalog are followed.

The server draws up to eight images at a time without repeating artists until the pool is exhausted. Each visit shuffles the shared batch. Visible sign-in pages request another batch every 48 seconds unless reduced motion is enabled. Concurrent visits share a refresh, capped at 12 image attempts per batch and at most one batch every 42 seconds. Only the current and preceding image batches stay in server memory. If Lidarr is unavailable, the last usable batch or the concert scene remains visible. Restart with the variable unset to stop serving library artwork.
