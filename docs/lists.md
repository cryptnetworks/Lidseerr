# Watchlist, issues and music restrictions

Open a Lidarr album or artist from **Discover**. A MusicBrainz album must first match one Lidarr release group and artist. A title or an edition name alone cannot identify an item.

## Watchlist

Choose **Save to watchlist** to keep a private bookmark. The Discover shelf shows your most recent saves. **Lists & Issues → Watchlist** lets you find, filter and remove up to 500 saved artists or albums. Removing a bookmark never changes an existing request, spends quota or changes what Lidarr monitors. Choose **Find** to search again and verify availability before requesting an album.

When a Lidarr feed contains a dated album or EP from a saved artist, Lidseerr records a notice for releases after you followed the artist. A future release appears on its release date in UTC. A year alone, an unverified result or another artist with the same name cannot trigger a notice. Discovery refreshes supply this evidence, so a release absent from those feeds can be missed. Dismissing a notice prevents repeats. Removing the artist removes its notices.

No connected music adapter currently supplies an authenticated, account-specific watchlist with reliable release-group and artist identifiers. The shared library credential cannot establish a member's ownership. Provider sync and automatic requests remain deferred. Any future integration needs account verification, separate consent, an item preview, revocation and ordinary request checks for every selection.

## Issues

Choose **Report issue** on a Lidarr album for a wrong edition, missing tracks, incorrect tags, audio quality or playback problem. Leave out file paths, URLs and credentials. Use **Lists & Issues → Issues** to search by album, artist or issue number and filter by type and status. Members see their own reports and can edit open reports, reply and edit their own comments.

Staff with **Manage member issues** may reply, leave a private note, link matching import evidence, resolve or reopen an issue. The hold must belong to the current Lidarr destination and match the release group or linked request. Notes and hold links do not appear in the reporter's thread or change its displayed activity. Staff and reporters are identified by role in conversations. A linked hold is a reference for investigation. Resolving an issue does not repair files or trigger a download.

## Blocklist

With **Manage blocked music**, use **Block** on a current result to restrict an artist, a release group including all its editions, or an observed tag. **Lists & Issues → Blocklist** can also block a tag in advance. Tags match normalized catalog genres and secondary release types. A remembered tag continues to apply if a later feed omits its metadata. Providers without verified IDs or tag metadata cannot reliably hide all matching copies.

Give a staff-only reason and choose a duration. Search active or expired entries by label or reason. **Undo block** removes a restriction immediately. Existing saved items remain removable without exposing their blocked titles. The server rechecks current restrictions on catalog selections and before request actions. A restriction cannot reverse a write already sent to Lidarr.

## Operator notes

Schema 10 creates the list, tag, release notice, restriction, report and comment tables. Protect the data directory and backups. Issue text and bookmarks are personal data and persist in SQLite. Lists use the signed-in session and the lists, issues, manageIssues and blocklist grants. Writes require CSRF protection. Public replies and private notes have separate revision handling. Audit events exclude message text and block reasons.
