# Album matching probe

Development only. This checks whether Lidseerr can explain a matching hold without moving files or triggering searches. The TypeScript classifier works offline. The optional Python lab launches a fresh Lidarr process and uses only HTTP GET requests. Neither accepts a production server URL or API key.

## Reproduce

Use Node 24. No npm dependencies are needed for the probe.

```sh
node --test probes/lidarr/match.test.mts
node probes/lidarr/probe.mts < probes/lidarr/example.json
```

The example is synthetic. Supply a single JSON object on stdin (maximum 2 MB) containing a trusted request's local albumId and downloadId, a complete queue response including totalRecords and records, and optionally manual import rows from the same download. Assemble all pages before evaluation. Never send this staff CLI output to a listener. Only the listener field belongs in the listener response. Keep real observations out of Git and logs.

For the optional isolated lab use Python 3.11+ and a trusted unpacked [Lidarr 3.1.6.5079 release](https://github.com/Lidarr/Lidarr/releases/tag/v3.1.6.5079). Verify the archive digest against the release before use. Run from a scratch environment with no production mounts or credentials. The harness binds loopback and does not configure external services. It does not enforce OS-level egress isolation.

```sh
python3 probes/lidarr/lab.py /path/to/dotnet /path/to/Lidarr/Lidarr.dll
```

The harness can also take a single working native Lidarr executable. It creates private temporary storage, checks the version and data path, seeds a fictional four-track catalog in the stopped lab database, and generates silent WAVs with ID3 tags. This database fixture is version-specific. Never apply it to a real database. Fingerprinting is turned off in the fixture because silence has no useful recording identity. The lab checks the empty queue, unknown download, nonexistent directory and five folder previews. It stops the child and discards the directory on exit.

## Observed results

Verified on macOS ARM64 using the release DLL, Microsoft .NET host 8.0.34, Python 3.14 and Node 24.22.3. The standalone native launcher did not start. One early experimental run disconnected during identification. Repeated runs of the final fixture passed. The cause of the early disconnect is unknown.

| Generated input | Files | Distinct tracks mapped | Unmapped files | Real Lidarr preview |
| --- | ---: | ---: | ---: | --- |
| Matching tags | 4 | 4 | 0 | No rejection |
| Two extra titles | 6 | 4 | 2 | Has unmatched tracks |
| Last title absent | 3 | 3 | 0 | Has missing tracks |
| Same tracks numbered across two discs | 4 | 4 | 0 | No rejection |
| One untagged file | 1 | 0 | 1 | No similar album found |

Extra files warrant an edition check. The data does not establish which edition the user intended. A missing folder and an unknown download both returned empty arrays. Neither identifies a permissions problem. The [queue mapper](https://github.com/Lidarr/Lidarr/blob/v3.1.6.5079/src/Lidarr.Api.V1/Queue/QueueResource.cs) derives trackFileCount from release tracks. Never treat it as the number of downloaded files.

## Evidence boundaries

- Live evidence covers [manual import previews](https://github.com/Lidarr/Lidarr/blob/v3.1.6.5079/src/Lidarr.Api.V1/ManualImport/ManualImportController.cs) by lab folder only. No file was imported. A clean preview does not prove completion.
- Unit tests use constructed queue records for download correlation, path warnings, stale states, redaction, ambiguous releases and conflicting evidence. Unknown text stays private. Messages depend on the pinned version and language.
- Next verify a populated download queue and matching manual import rows by downloadId, a genuine access error, a catalog with two competing editions and post-import track-file coverage. Keep [#9](https://github.com/cryptnetworks/Lidseerr/issues/9) open. No automated rematching, retries or write operations are authorized by this result.
