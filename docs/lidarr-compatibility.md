# Lidarr compatibility decision

**M5 update for Lidarr 3.1.6.5079.** The [opt-in request worker](requests.md) now implements the two M1 paths with persistent approval, step intent and read-only recovery. Submission is disabled by default. The isolated application lab exercised a listener request, refused a listener decision, accepted one staff approval, refused the repeated approval and confirmed one successful single-album search per target. The existing artist and unrelated album retained their settings. No indexers or download clients were configured. Other versions and uncertain results require review.

**M1 decision for Lidarr 3.1.6.5079.** Proceed with read-only matching diagnostics and the two narrow album-targeting paths below for further development. Production submission remains disabled. Require durable request identity, recorded search intent, reconciliation on uncertain outcomes and approval checks before enabling any writes. Other Lidarr versions, changed profiles, missing identities and ambiguous matches require review.

## Reproduction and isolation

The [probe guide](../probes/lidarr/README.md) gives commands for all four disposable labs. Tested on macOS ARM64 with the official [Lidarr osx-core-arm64 archive](https://github.com/Lidarr/Lidarr/releases/tag/v3.1.6.5079), SHA-256 `50a866bea62e97a78666b94f53c5b115e508faa415329e7e1e974e9be2ba320f`, Microsoft .NET host 8.0.34, Python 3.14.10 and Node 24. The launch wrapper in the guide restricted Lidarr's outbound network access to loopback. Each process used temporary storage, a generated key, a new port and synthetic media or metadata. No production instance, account, indexer or downloader was used.

The targeting lab asserts zero artists, albums, indexers, clients and queue entries before initialization. A local metadata server supplies deterministic synthetic UUIDs in the MusicBrainz fields. Only sanitized outcomes are printed. The private temporary directory contains the actual database, raw app logs and generated WAVs and is discarded when the test exits. The committed example is fictional. The classifier tests check that diagnostic paths, names and raw rejections stay out of output.

## Identity and monitoring (#6–8)

All routes are relative to `/api/v1`. Identifiers below are names for the values obtained from that same disposable instance.

| Experiment | Observed result |
| --- | --- |
| `GET artist/lookup?term=Silent%20Ensemble` | Silent Ensemble and Silent Ensembles had distinct `foreignArtistId` values. |
| `GET album/lookup?term=Echo` | Two identically titled Echo albums, Echoes and Echo EP appeared. The absent control query returned an empty array. |
| `GET metadataprofile/1` and local albums | The Standard profile allowed primary type Album. Echo EP was searchable but absent from the artist's imported metadata. Reject the request if the configured profile excludes its type. |
| `GET album?foreignAlbumId=…` | The selected artist ID, release-group ID and both editions' `foreignReleaseId`, disambiguation and track counts survived insertion. Resolve by exact artist and group IDs. Reject absent IDs, multiple matches and artist mismatches. |
| Existing artist | Echoes was already monitored and Echo was off. Only Echo flipped on. Artist ID, path, quality and metadata profiles, tag, monitored flag, future-item setting and sibling release selection stayed unchanged. |
| New artist | From no matching artist to one monitored artist with the specified root, profiles, tag and future monitoring off. Echo was monitored and Other stayed off. The existing artist and albums did not change. |
| Search | Neither operation started an automatic search. Each explicit command completed with exactly its single local album ID and an empty queue. No indexer was installed, so no usable download or last-search timestamp is implied. The lab suppressed the duplicate submission before any second write. |

### Pinned write contract for the disposable lab only

1. Validate the profile, root and identity tuple. Snapshot every existing artist and album. For a **new** artist only, `POST artist` with `foreignArtistId`, `artistName`, `rootFolderPath`, `qualityProfileId`, `metadataProfileId`, `tags`, `monitored: true`, `monitorNewItems: "none"`, and `addOptions: {albumsToMonitor: [foreignAlbumId], searchForMissingAlbums: false}`. Never reapply artist-wide choices to an existing artist.
2. For an **existing** artist with exactly one matching unmonitored album, `PUT album/monitor` with `{albumIds: [localAlbumId], monitored: true}`. An absent group on an existing artist is outside this proven flow. A separate exploratory direct `POST album` with a minimal payload returned HTTP 409. Its cause is unconfirmed. Do not fall back to a broader operation.
3. Wait for refresh commands, re-read the artist and release-group mapping, and verify that only the target was newly monitored. If any outcome is uncertain, stop and require reconciliation. Never blindly repeat a write or unmonitor other albums to compensate.
4. Check for prior search activity before `POST command` with `{name: "AlbumSearch", albumIds: [localAlbumId]}`. Validate command identity, body and completion. The proof uses an in-memory ledger scoped to one process. This does not establish idempotency across crashes or concurrent users.

## Import matrix (#9)

| Evidence | Observation and decision |
| --- | --- |
| Standard control and two-disc numbering | 4 of 4 distinct track IDs mapped in each preview. |
| Extra titles, missing title and untagged input | 4 of 6 mapped, 3 of 4 mapped and 0 of 1 mapped respectively. Compare editions and tags before making a diagnosis. |
| Denied directory, nonexistent folder and unknown download | All three read-only previews returned an empty array. Leave the cause unknown absent independent path evidence. |
| Same release group, competing editions | Standard 4/4 and deluxe 6/6 mapped to distinct releases. The monitored release at that point was standard. |
| Local blackhole queue and manual preview | The captured download ID and album ID correlated a completed import failure with five deluxe mappings and one missing track. |
| Corrected preview | All six tracks mapped while the warning persisted and there were zero library files. Keep the hold. |
| Staff manual copies with replacement off | The first five files gave incomplete coverage, 5/6. The sixth yielded imported, 6/6, with deluxe monitored. Each file's size matched its database record under the disposable music root. |

Read `GET queue` completely and `GET manualimport?downloadId=…&replaceExistingFiles=false` for the same download. Retain the album, release and expected track IDs. Recheck `GET album/{id}`, `GET track?albumReleaseId=…` and `GET trackfile?albumId=…` before claiming coverage. A changed release, conflicting mappings or a stale queue message cannot prove import. These checks establish Lidarr file coverage only. Playback, external metadata availability, real client variation and live indexer behavior remain outside this proof.
