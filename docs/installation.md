# Install Lidseerr with Docker Compose

Use a trusted Linux **amd64** or **arm64** host with a current Docker Engine (28 or later), Docker Compose v2 with `--wait`, and a local volume for SQLite. Earlier Docker versions have a [localhost publishing caveat](https://docs.docker.com/engine/network/port-publishing/). Keep the service on a trusted LAN or VPN. Run one instance per volume.

## Fresh installation

1. Open the [v0.3.0 release](https://github.com/cryptnetworks/Lidseerr/releases/tag/v0.3.0) and [verify its image and release evidence](release-verification.md). If the release is unavailable or verification fails, stop. Use the previously verified build for an existing installation.
2. Create a private directory, save the tagged [Compose file](../compose.yaml) there as `compose.yaml` and run the commands below from that directory. Keep the directory and Compose project name stable so future deployments find the same volume. The default image is `ghcr.io/cryptnetworks/lidseerr:v0.3.0`. To pin a verified digest, put `LIDSEERR_IMAGE=ghcr.io/cryptnetworks/lidseerr@sha256:…` in a private `.env`, replacing the ellipsis with the verified digest.
3. In an interactive terminal, replace `operator` with your administrator username. Run each command only after the previous one succeeds.

```sh
docker compose pull lidseerr
docker compose run --rm --no-deps lidseerr node server/bootstrap.mts operator
docker compose up -d --wait lidseerr
docker compose ps
```

Bootstrap creates the database and the first administrator. Type the same unique 15–256 character password twice at the hidden prompts. No setup token is involved. Keep the password out of arguments, environment variables and pipes. Wait for **Administrator created** before starting the service. A claimed database requires [recovery](#administrator-recovery) if you lose access.

4. Open [http://127.0.0.1:5056](http://127.0.0.1:5056) on the host and sign in. For a remote server, first run `ssh -NT -L 127.0.0.1:5056:127.0.0.1:5056 user@server` from your workstation and open the same address there. Use the literal IPv4 address and port. Leave `PUBLIC_ORIGIN` unset for this first login.
5. In **Setup**, connect Lidarr and optionally choose one media server from Plex, Jellyfin or Navidrome. Use a private IPv4 address reachable from the container or the [matching Docker service name](#music-services-on-a-shared-docker-network). [Custom hostnames and domains](#custom-hostnames-and-domains) are also supported. Prefer HTTPS with a trusted certificate for that IP or name. Approve HTTP only on a trusted isolated LAN because it exposes the key in transit. Enter the API key or token in the form, choose **Test connection**, select Lidarr's root folder and quality and metadata profiles or the music library, then **Save**. Choose **Finish setup**.

Every signed-in member can browse each selected library. Review [provider scope](media-libraries.md), especially the Navidrome account, before sending one-use invitations from **Users**. To provision listeners from the active media server, follow [Import Users](provisioning.md). Media credentials do not grant Lidseerr login. The container needs no music or download mounts.

## Music services on a shared Docker network

For the built-in names below, Lidseerr and the service must share a trusted user-defined Docker network. Each name is reserved for its matching provider. The three media library aliases require Lidseerr v0.1.2 or later.

| Service | Hostname | HTTP example | HTTP port | HTTPS port |
| --- | --- | --- | --- | --- |
| Lidarr | `lidarr` | `http://lidarr` | 8686 | 8686 |
| Plex | `plex` | `http://plex` | 32400 | 32400 |
| Jellyfin | `jellyfin` | `http://jellyfin` | 8096 | 8920 |
| Navidrome | `navidrome` | `http://navidrome` | 4533 | 4533 |

Paste a URL into **Hostname or IP Address** or enter the hostname and check **Use SSL** and **Port**. Prefer HTTPS when the service presents a trusted certificate valid for its Docker name. For example, `https://jellyfin` selects port 8920. Use the internal port even if the host publishes a different one. An explicit port and path, such as `http://navidrome:4534/music`, override the defaults. Leave **URL Base** empty unless the service uses a path prefix. Approve HTTP only on a trusted network. Enter the API key or token last, test, choose the music library or Lidarr profiles and save.

If the services belong to different Compose projects, attach Lidseerr to the existing network where the provider has the matching name or alias. Merge this example into the Lidseerr Compose file and replace `music-network` with the existing network name.

```yaml
services:
  lidseerr:
    networks: [default, music]
networks:
  music:
    external: true
    name: music-network
```

Docker must return a single private IPv4 address on an attached network. Only trusted containers should join that network. A container that takes a service name could receive its credential. Lidseerr checks the address again for each request. If a built-in name fails, check that both containers share a network and that only one peer owns the name.

## Custom hostnames and domains

All four providers accept custom names. Keep your existing DNS names if the Lidseerr container can resolve them.

| Address pasted into Setup | What to check |
| --- | --- |
| `http://music-box` for Lidarr | A short name defaults to the service port, here 8686. Confirm the port and approve HTTP only on a trusted private network. |
| `https://plex.home.arpa:32400` | The private DNS name must resolve to a single private IPv4 address. Keep public HTTPS approval off. |
| `https://audio.example.org/jellyfin` | A full URL with a dotted hostname uses the web port by default, here 443. If DNS returns one private address inside your network, use private mode. |
| `https://music.example.org` for Navidrome | If the name resolves publicly, verify the domain and select **Allow public HTTPS for music.example.org** before entering a credential. All IPv4 answers must be public. |

Lidseerr queries the configured DNS servers for the exact name on each request. It does not expand search domains or consult `/etc/hosts` or multicast DNS. Check DNS from the container if a name only works on your workstation. For [operator settings](media-libraries.md#optional-operator-configuration), pass the matching public hostname separately in the service environment.

To replace a saved address, open the provider’s Settings tab or **Settings → Services** for Lidarr. Choose **Edit connection**, enter the new URL and supply a fresh credential. Test and save the library selection again. Changing the Lidarr URL or switching between private and public access changes the scope of existing requests and import holds. Review pending work before switching. Keep writes disabled until you have reviewed the new destination and approvals.

## Access through a trusted proxy

Compose binds the application to `0.0.0.0` **inside** its private bridge and publishes only `127.0.0.1:5056:5056` on the host. Keep other workloads off that bridge. Do not expose the backend on a public interface.

For remote access, set `PUBLIC_ORIGIN=https://music.example.com` in `.env` and recreate the service with `docker compose up -d --wait --force-recreate lidseerr`. Use your exact origin with no path or trailing slash. On the same host, configure a TLS reverse proxy. This [NGINX example](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_set_header) assumes standard port 443. Replace the hostname, certificate paths and trusted client subnet.

```nginx
server {
    listen 443 ssl;
    server_name music.example.com;
    ssl_certificate /etc/nginx/tls/fullchain.pem;
    ssl_certificate_key /etc/nginx/tls/privkey.pem;

    if ($http_host != "music.example.com") { return 421; }
    allow 192.168.1.0/24;
    deny all;

    location / {
        proxy_pass http://127.0.0.1:5056;
        proxy_set_header Host $http_host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header Forwarded "";
        proxy_set_header X-Real-IP "";
    }
}
```

Check the proxy configuration before reloading. Preserve the browser's Origin header and keep credentials, request bodies and cookies out of logs. Sign in again over HTTPS. A host mismatch can cause HTTP 403. Check the origin and Host together. To return to local access, disconnect the proxy, clear `PUBLIC_ORIGIN`, recreate the service and use the tunnel.

## Requests and import holds

Use **Lidarr 3.1.6.5079** for the [tested album submission paths](lidarr-compatibility.md). Keep other versions read-only. The **Settings → Services** connection starts read-only. In Discover, select Lidarr, check the artist, edition and track coverage, then request an album or follow an existing request. Staff approve or decline in **My Requests → Review queue**.

Before enabling delivery, inspect **Delivery** for existing approvals. Set `LIDARR_SUBMISSION_URL` to the exact saved Lidarr base URL and recreate the service only when ready to submit those albums. This locks connection edits and may release earlier approvals. Clear the variable and recreate to pause future submissions. Already sent commands may still complete.

For a blocked import, open **Delivery → Review import** or **Import Assistance → Scan queue** as an administrator. Compare the monitored and detected editions and missing tracks. **Open Lidarr**, sign in separately and review **Activity → Queue**. Correct the match or missing files there, then choose **Recheck import** in Lidseerr. A corrected preview remains on hold until actual files are verified. If the identity is uncertain, leave the hold open and investigate. [Import Assistance](import-assistance.md) never forces an import.

For optional sign-in art, first save Lidarr in Settings. Then set `LIDARR_URL` to its exact base and `PUBLIC_BACKDROPS=random` and recreate the service. This exposes artwork from current and future artists before sign-in. Leave both unset for the bundled background.

For a public HTTPS Lidarr connection, both features also require `LIDARR_PUBLIC_HTTPS_HOST` in the container environment to match the exact approved hostname, even for a URL saved in Settings. Leave it unset for private DNS. Neither public access approval nor artwork selection enables submissions.

## Back up before upgrades

Stop the service and disable any automation that could restart it. Save the **whole** project volume, including SQLite sidecars and `managed-credentials/`, as one snapshot. Keys and subscription data are plaintext. Use encrypted storage, restrict access and record the image digest, Compose file, project name, operator settings and separate key files alongside it. Never run `docker compose down -v` on data you need.

Run this example from the project directory with a new filename on protected storage. [Docker archive mode](https://docs.docker.com/reference/cli/docker/container/cp/) preserves ownership. Check that the archive contains `lidseerr.sqlite` at its root and the matching private files when configured.

```sh
umask 077
docker compose stop lidseerr
container=$(docker compose ps -aq lidseerr)
backup="$HOME/lidseerr-$(date -u +%Y%m%dT%H%M%SZ).tar"
docker cp -a "$container:/data/." - > "$backup"
tar -tf "$backup" | grep -E '(^|/)lidseerr[.]sqlite$'
```

If any command fails, stop and preserve the original volume. Rehearse [restore and rollback](restore-drill.md) before relying on a snapshot.

## Upgrade and rollback

Verify the new release. Keep the original project name and volume, update the Compose file and image reference, and leave submissions disabled. Run `docker compose pull lidseerr` followed by `docker compose up -d --no-deps --wait lidseerr`. Skip bootstrap on upgrades. The [schema 11 migration](storage.md#installation-and-upgrades) supports schemas 1–10 on startup. One configured media server carries over. If multiple servers were active, [choose one in Settings](platform.md) to resume playback and user imports. Existing accounts and saved connections are preserved. Check sign-in, service health and outstanding requests before allowing delivery. If the service reports an empty database, stop and confirm the project and volume.

If startup or migration fails, stop the new service and retain the failed volume. Roll back with the **previous verified image and its matching pre-upgrade snapshot**. Never run older code against a migrated volume. Follow the recovery instructions for that version.

## Restore a claimed backup

Keep network access isolated and automatic restarts off. Disable submissions, public backdrops and external webhook configuration. Use the matching verified build and a **new, unused** Compose project name so the existing volume stays untouched. Set `backup` to the absolute path of your trusted archive. Stop the original instance before changing over.

```sh
export COMPOSE_PROJECT_NAME=lidseerr-restored
docker compose create lidseerr
target=$(docker compose ps -aq lidseerr)
docker cp -a - "$target:/data/" < "$backup"
docker compose run --rm --no-deps lidseerr node server/recover.mts operator
docker compose up -d --wait lidseerr
```

Use an existing enabled administrator in place of `operator`. Run recovery **before first startup** because the snapshot can revive sessions, invitations and queued notifications. Preserve UID and GID 65532, directory mode 0700 and database mode 0600. If a key is missing, restore the matching snapshot instead of mixing snapshots. Verify the restored account and [reconcile deliveries](storage.md#backup-and-restore) with Lidarr before reconnecting. Keep the restored project name for future Compose commands.

## Administrator recovery

Stop the application, take a fresh backup and remove any submission opt-in. In a trusted terminal use an existing enabled administrator username.

```sh
docker compose stop lidseerr
docker compose run --rm --no-deps lidseerr node server/recover.mts operator
docker compose up -d --wait lidseerr
```

Recovery resets the selected password, signs out everyone, revokes invitations, disables external notifications and moves pending submission jobs to review. Recheck [access and outstanding work](authentication.md#recover-an-existing-administrator) before restoring alerts or delivery. If recovery fails, keep the original data intact. Never delete the lock or initialize a replacement database over it.
