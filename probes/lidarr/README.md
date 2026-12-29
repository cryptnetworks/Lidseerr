# Album matching probe

Development only. This checks whether Lidseerr can explain a matching hold without moving files or triggering searches. The TypeScript classifier works offline. The original Python preview lab uses only GET requests. The separate edition lab exercises real imports of generated silence in a disposable Lidarr process. A third lab exercises album-only operations against fictional metadata on loopback. None of the labs accepts an existing server URL, data directory or API key.

## Reproduce

Use Node 24. No npm dependencies are needed for the probe.

```sh
node --test probes/lidarr/*.test.mts
node probes/lidarr/probe.mts < probes/lidarr/example.json
```

The example is synthetic. Supply a single JSON object on stdin (maximum 2 MB) containing a trusted request's local albumId and downloadId, a complete queue response including totalRecords and records, and optionally manual import rows from the same download. Assemble all pages before evaluation. Never send this staff CLI output to a listener. Only the listener field belongs in the listener response. Keep real observations out of Git and logs.

For the optional isolated lab use Python 3.11+ and a trusted unpacked [Lidarr 3.1.6.5079 release](https://github.com/Lidarr/Lidarr/releases/tag/v3.1.6.5079). Verify the archive digest against the release before use. Run from a scratch environment with no production mounts or credentials. The harness binds loopback and does not configure external services. It does not enforce OS-level egress isolation.

```sh
python3 probes/lidarr/lab.py /path/to/dotnet /path/to/Lidarr/Lidarr.dll
```

The harness can also take a single working native Lidarr executable. It creates private temporary storage, checks the version and data path, seeds a fictional four-track catalog in the stopped lab database, and generates silent WAVs with ID3 tags. This database fixture is version-specific. Never apply it to a real database. Fingerprinting is turned off in the fixture because silence has no useful recording identity. Run as an unprivileged user. The lab checks the empty queue, unknown download, nonexistent directory, permission-denied control and five folder previews. It stops the child and discards the directory on exit.

## Observed results

Verified on macOS ARM64 using the release DLL, Microsoft .NET host 8.0.34, Python 3.14 and Node 24.22.3. The standalone native launcher did not start. One early experimental run disconnected during identification. Repeated runs of the final fixture passed. The cause of the early disconnect is unknown.

| Generated input | Files | Distinct tracks mapped | Unmapped files | Real Lidarr preview |
| --- | ---: | ---: | ---: | --- |
| Matching tags | 4 | 4 | 0 | No rejection |
| Two extra titles | 6 | 4 | 2 | Has unmatched tracks |
| Last title absent | 3 | 3 | 0 | Has missing tracks |
| Same tracks numbered across two discs | 4 | 4 | 0 | No rejection |
| One untagged file | 1 | 0 | 1 | No similar album found |

Extra files warrant an edition check. The data does not establish which edition the user intended. A missing folder, an unreadable folder and an unknown download all returned empty arrays. An empty preview alone cannot identify a permissions problem. The [queue mapper](https://github.com/Lidarr/Lidarr/blob/v3.1.6.5079/src/Lidarr.Api.V1/Queue/QueueResource.cs) derives trackFileCount from release tracks. Never treat it as the number of downloaded files.

## Standard versus deluxe, queue correlation and recovery

Run the second lab with the same prerequisites. Allow for the built-in 30-second watch folder grace period.

```sh
python3 -B probes/lidarr/editions.py /path/to/dotnet /path/to/Lidarr/Lidarr.dll
```

The harness seeds two releases of the same fictional album. It configures Lidarr’s built-in Usenet Blackhole client with private local directories. No indexer or external downloader is used. Only the test harness posts commands to this fresh loopback instance. It refreshes watched downloads and emulates an administrator choosing copy-only manual import with replacement disabled after verifying the six generated paths and track mappings. The TypeScript probe has no network access or write actions.

| Observation | Evidence and interpretation |
| --- | --- |
| Four original tracks | Lidarr returned the monitored standard release and mapped 4/4. |
| Same four plus Bonus and Outro | The preview selected deluxe and mapped 6/6 even though standard was monitored. |
| Same four plus Bonus in the watch folder | A real queue entry transitioned from downloading to completed with importFailed. Its download ID resolved five deluxe mappings and one missing track. |
| Sixth file added | The corrected preview mapped all six. In a separate refresh-only trial the queue remained failed and the library contained zero files. Keep the request on hold for staff review. |
| Administrator recovery | Lidarr copied five files and then the sixth, switching monitoring to deluxe. The intermediate state was incomplete at 5/6. The probe verified all six original expected track IDs against current file records. The lab independently checked the six files and sizes under the disposable music root. |

### Adapter contract

- Capture the request's album ID and trusted download ID before processing the failure. The isolated lab knows its sole queued album and records the download ID during the initial refresh. Production request creation and download-ID acquisition across multiple clients are still outside this probe.
- Use the complete queue and manual import responses for that download. Fetch the album's releases and the tracks for the single preview release via `GET /api/v1/track?albumReleaseId=...`. Attach that query ID as trackReleaseId because the track response omits it. The default CLI adds a staff edition assessment when these fields are supplied. The standalone `--edition` mode previews a catalog match only.
- Match by release ID and track membership. Use the release disambiguation field for the standard or deluxe label. Other labels stay unspecified. Never choose by title or count alone. Mixed mappings, conflicting album IDs and duplicate tracks fail closed.
- For `--recovery`, retain albumId, releaseId and expectedIds from the hold. Supply fresh releases, tracks, trackReleaseId and files from the same Lidarr instance. Require a single monitored target release and positive-size file records for every track. A changed target requires a fresh review. This proves Lidarr library coverage, not playback or provenance of each file.

The experiments cover one pinned Lidarr version, synthetic media and a local queue. Additional download clients and real-world metadata variation remain untested. No production automation is enabled.

### Request-linked Import Assistance

With application dependencies installed, run the edition lab with the Fastify and SQLite checks enabled. Use a launcher restricted to loopback as described below.

```sh
pnpm build
python3 -B probes/lidarr/editions.py --delivery /path/to/isolated-launcher
```

The application runs without a Lidarr writer. The Python lab controls the disposable watch folder and the two copy-only imports. It passes the lab API key and generated account passwords to each application process over stdin. The processes share one SQLite database under the private temporary directory. No existing Lidseerr database, account or saved connection is needed.

The first process creates an administrator, listener and moderator through the application, saves the checked Lidarr settings and seeds an approved, submitted request numbered 42. The fixture reads the actual synthetic artist and release-group MBIDs from Lidarr for artist 1 and album 1. The saved connection scope and verification timestamp bind the request to this lab. Request approval and search are exercised separately by the request workflow below.

The application must find the download through the queue. The harness checks its fingerprint, the selected deluxe release MBID and all six track IDs. Standard release 1 is initially monitored. A missing sixth track on deluxe release 2 must create a linked hold. A corrected preview and the first five copied files must each leave the request on hold. Only verified 6/6 coverage with deluxe monitored may finish it. Each stage starts a fresh application process, including a final restart to verify persisted completion. The harness checks listener and moderator access, then checks that private queue and staff details stay out of listener responses.

## Artist and album targeting

See the [M1 compatibility matrix](../../docs/lidarr-compatibility.md) for the before/after snapshots, write payloads, limitations and integration decision.

```sh
python3 -B probes/lidarr/targeting.py /path/to/dotnet /path/to/Lidarr/Lidarr.dll
```

The harness starts a temporary metadata provider bound to loopback and configures only the freshly initialized, stopped lab database to use it. The test then issues real artist creation, album monitoring and single-album search commands against that private service. It checks name collisions, identity round-trips, profile exclusions, unrelated settings and repeat submission. Generated IDs represent the identity fields without using live MusicBrainz data.

For the macOS M1 run, a private executable launcher supplied the following additional process restriction. Substitute the two verified absolute paths, save the script in a private scratch directory with mode 700 and pass its absolute path as the only argument to each Python lab. On other systems use a disposable environment with loopback only.

```sh
#!/bin/sh
exec /usr/bin/sandbox-exec -p '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))' /path/to/dotnet /path/to/Lidarr/Lidarr.dll "$@"
```

All four scripts terminate the Lidarr process and clean their temporary directory on ordinary exit, including assertion failures. Review scratch storage manually after a forced interruption. Do not publish raw database, API or log captures.

## Request workflow

Build the application with `pnpm build` after installing dependencies. Use the same isolated executable or wrapper as the targeting lab. Keep outbound connections restricted to loopback.

```sh
python3 -B probes/lidarr/requests.py /path/to/isolated-launcher
```

This exercises the Fastify application and SQLite worker against a fresh Lidarr 3.1.6.5079 with fictional metadata, no indexers and no download clients. The short-lived key passes over stdin. The harness verifies authorization, repeated approval rejection, quota use and exactly one successful album-only search for each of two requests. It compares existing artist settings and unrelated monitoring, then checks for an empty queue. It does not test actual acquisition or playback.
