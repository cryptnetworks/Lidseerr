# Testing a Lidseerr candidate image

The candidate listens on **127.0.0.1 inside its container**. Publishing a port does not expose that listener. The acceptance tests use `docker exec` in a container with networking disabled. These commands are for disposable testing. Keep production data, API keys and the Docker socket out of the container.

## Build on each architecture

Use a native Linux worker with Docker, Buildx and Node 24.12 or later in the Node 24 line. Run these commands at the repository root. Set `arch=arm64` on the Arm worker.

```sh
arch=amd64
docker buildx build --platform "linux/$arch" --load --tag lidseerr:smoke .
node tools/image-smoke.mts lidseerr:smoke "linux/$arch"
```

The [Dockerfile](../Dockerfile) pins both base images by multi-platform index digest. The build checks the pnpm tarball against an explicit SHA-512 value and matches its version to `package.json`. Both installs use the frozen lockfile and skip dependency lifecycle scripts. TypeScript and Vite run without network access. The [build context](../.dockerignore) admits only application inputs.

The runtime uses the official Node 24.24.0 Alpine executable. A separate build stage installs pinned Alpine 3.25 packages into an empty filesystem using Alpine's repository signing keys. It includes musl, libstdc++, libgcc, libatomic and the CA bundle. The complete installed package database and Alpine release files remain available to image scanners.

The final image starts from scratch and includes this runtime, the application, compiled assets, bundled notices, runtime modules, the album matcher and the project license. Build tools, the test harness, shell, package managers and uncompiled browser components stay outside the runtime. Use `node` on the container PATH for maintenance commands. The working directory is `/app`.

## What the smoke test verifies

- [The host runner](../tools/image-smoke.mts) resolves an existing local image to its immutable image ID and checks the requested platform, startup command, user and health check. It never pulls a substitute image.
- A unique Docker volume at `/data` persists between disposable containers. The runner invokes `node server/database.mts` once, then starts the default `node server/server.mts` command. Initialization is explicit. Starting on an uninitialized volume must fail.
- The runtime uses UID and GID 65532, a read-only root filesystem, no capabilities, no privilege escalation, a private 128 MiB temporary filesystem and a 128-process limit. The runner checks the process privileges and the owner-only modes on the volume and database.
- The [loopback probe](../tools/image-smoke-probe.mts) verifies health, readiness, assets, the exact SHA-256 of the distributed notices, anonymous access denial and forwarded first-run rejection. It claims a disposable administrator, checks CSRF and logout, then signs in again after the first container has been removed. First-run registration must remain closed.
- A separate isolated container runs the [restore drill](../tools/restore-drill.mts) with read-only mounts for the drill and its prior-schema fixture. A successful result confirms the expected platform and schema with zero submissions. The harness removes its temporary volume on exit.

Success produces a JSON line with `event=image_smoke_passed`, the platform, local image ID, notices checksum and restore result. Keep the output with the [performance report](performance.md) and the per-architecture build evidence. The local image ID identifies its **configuration**. Use the separately verified OCI **manifest digest** in the [candidate workflow](../.github/workflows/beta.yml) for signature and provenance checks.

## Updating pins

Inspect both registry indexes with `docker buildx imagetools inspect` and verify Linux amd64 and arm64 entries. Review the chosen Node versions and the runtime's Node path, user and CA configuration. Check the Node Alpine build's runtime requirements and compare package pins with the Alpine main repository for both `x86_64` and `aarch64`. When Alpine replaces an exact package version, the build stops until the replacement is reviewed. Verify that the scanner still identifies Alpine and the installed packages.

For a pnpm update, review the version in `package.json` and its matching npm tarball integrity, then update the Dockerfile pins together. Repeat both platform builds, the smoke and rollback drills, the benchmark, dependency and image scans, and the attestation checks before promoting a candidate.
