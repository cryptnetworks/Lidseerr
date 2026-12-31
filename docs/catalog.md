# Discover and request signals

Use one search for music you can request from Lidarr and music already listed by the shared Plex, Jellyfin or Navidrome library. Open the album to check the edition, see a current request or [request it](requests.md). Browsing alone never submits a request or changes Lidarr monitoring.

## Reading the cards

Hover over a status icon or read its accessible label to see what it means. Open the album for a fresh check.

| Signal                         | What it tells you                                                                                                                                     |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| In Plex, Jellyfin or Navidrome | The shared library lists this artist or album. Open the album to check whether the selected edition is playable.                                      |
| Verified import                | A recent Lidarr check confirmed the album's files.                                                                                                    |
| Pending review or Approved     | A request for this artist and release group is active on the current Lidarr connection. Approval alone gives no information about downloads or files. |
| Partial import                 | Lidarr reports fewer files than expected or a recent check found incomplete tracks.                                                                   |
| Files reported by Lidarr       | Lidarr reports some track files. Their edition and completeness still need checking.                                                                  |
| Missing from Lidarr            | A recent check found no matching import in Lidarr.                                                                                                    |

A card without a signal has insufficient evidence. A listing can coexist with a request or a partial import. For example, a library might contain the standard edition while bonus tracks from the deluxe edition are missing. The album details show separate [playback checks](media-libraries.md) for the selected edition. Personal access still depends on the player's permissions.

## How matches work

- Artists match by MusicBrainz artist ID. Albums match by artist ID **and** release-group ID. Album names, artist names and provider-specific IDs cannot establish a match.
- When a player omits the release group, a matching artist ID and exact release ID can identify the single monitored Lidarr edition. Conflicting group IDs prevent this fallback. A release ID is never used as a release-group ID.
- A merged card keeps Lidarr's request identity and can use the library's cover. If a library item appears by itself, Lidseerr needs an exact Lidarr match before offering a request. Items with ambiguous tags can appear separately. Correct the MusicBrainz tags and refresh the library if this happens.
- The shared library can supply a listing directly in search results or on Discover. A [current library scan](media-libraries.md) can add listing signals to other Lidarr cards, including an artist's discography. Expired or failed scans supply no new signals.

## Search and privacy

Search terms go to the configured Lidarr server and the one active playback platform. All signed-in members share the selected music collection. Choose library sections and service accounts accordingly. If one service fails, results from the other can still appear. Retry before concluding that an album is missing.

Search results can be cached for one minute and browsing results for five minutes. Lidseerr applies blocks, request state and member permissions when serving each page. Recent album checks can update cards for five minutes. Request progress older than two configured library check intervals cannot establish an import. The optional Hide Requested and Hide Available filters apply to home recommendations, leaving explicit searches intact.
