# Candidate performance check

Run [the workload](../tools/performance.mts) once on each native Linux architecture after the [image smoke test](candidate-image.md). The full run takes ten minutes after warmup. Keep the JSON line with the corresponding image digest and worker details. Run from the repository root and set `arch=arm64` on the Arm worker.

```sh
arch=amd64
docker run --rm --pull=never --platform "linux/$arch" \
  --cpus=2 --memory=1g --pids-limit=128 --network=none \
  --read-only --no-healthcheck --cap-drop=ALL --security-opt=no-new-privileges \
  --tmpfs /tmp:rw,noexec,nosuid,nodev,size=128m,mode=0700,uid=65532,gid=65532 \
  --mount "type=bind,src=$PWD/tools/performance.mts,dst=/app/tools/performance.mts,readonly" \
  lidseerr:smoke node tools/performance.mts
```

For a local development check, build the browser assets with `pnpm build` and run `node tools/performance.mts --quick`. This eight-second check verifies the harness and lowers the minimum sample count to four. A result with `quick=true` cannot satisfy the [release gates](security-verification.md).

## Workload

Ten signed-in listeners each have a distinct test IP, password, session cookie and CSRF token. The application opens a disposable SQLite database. A synthetic Lidarr reader serves 2,000 artists and 20,000 albums with release identities, profiles and track evidence. Discover presents the same limited home shelves used by the application. No submission client, real credentials or outside services participate.

Fastify injects requests in process. Timings include authentication, application logic, SQLite and response serialization. The process uses a temporary database on the writable temporary filesystem. Network, reverse proxy, durable disk latency, browser rendering and real upstream latency need separate testing.

Warmup exercises login, account reads, cold discovery and a full create/withdraw pair. Each subsequent second, ten clients concurrently read their sessions and browse Discover. A rotating client creates a request and withdraws it. Four additional logins start together every 20 seconds. Delayed batches finish before the next batch starts. Requests use production rate limits and verified album selection. The harness issues extra unmeasured reads near the five-minute feed cache boundary and reports the initial cold read separately.

## Pass criteria

Each measured route needs at least 100 observations. The timing limit applies to the nearest-rank 95th percentile of elapsed milliseconds.

| Measured API operation                   | p95 limit |
| ---------------------------------------- | --------: |
| Discover, cached home                    |    250 ms |
| Session and account read                 |    250 ms |
| Create a request                         |    500 ms |
| Withdraw a request                       |    500 ms |
| Login with four simultaneous derivations |  2,000 ms |

Peak process RSS must stay below 800 MiB, including fixture and load generator memory. Every creation must yield one active row owned by the expected listener. Every completed pair must leave its two history entries and a withdrawn request. Unexpected HTTP results, inconsistent writes, duplicate active requests, submission jobs or unexpected fixture reads fail the run. A missing report, nonzero exit or `passed=false` also fails verification.
