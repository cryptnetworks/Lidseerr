# Music request workflow

This supplements [Album requests and delivery](requests.md) for schema 10. **Lidarr writes remain off by default.** Approving a request records the decision and queues a job. A separate operator setting controls delivery.

## Requesting music

Discover shows up to five of your own and followed requests. Reviewers get a pending count. Members with history access get a link to active deliveries. Open a request number to link to its current view. The server checks access again for each view and each action.

Choose **Select albums to request** on a supported artist or collection. Review up to ten release groups. The preview checks the artist and release group in Lidarr, identifies existing requests and exclusions, and shows which choices fit both allowances. Each save checks again. After a partial failure, **Edit selection** keeps unsaved entries for a fresh review. Following an existing request is free. Watching an artist for release notices is separate from requesting an album. Neither action enables automatic monitoring of future releases.

## Policy and review

- **Request policy** adds rolling Album and EP limits of 0–1000 over 1–365 days alongside the existing seven-day member allowance. A blank type limit removes that additional cap. Declines and withdrawals count until their windows expire. The next slot reflects any mid-window reduction.
- Choose automatic approval for albums, EPs, both or neither for up to 20 members. Changing a grant signs out affected members. Narrowing an existing grant pauses outstanding approvals outside the remaining grant.
- Transferring pending work from a disabled account keeps the original charge until expiry and charges the recipient at transfer time. If a request returns to an earlier owner, it renews that one charge. **All history** shows the sequence of owners and administrators. Personal history omits their identities.
- **Request for a member** requires an administrator signed in within five minutes. It charges the beneficiary once and always goes to review. Staff can see who entered it. Personal history omits other account identities.
- **Review queue** supports up to 20 decisions together. A stale item cancels the entire batch. Declines require a public reason. **All history** includes completed, withdrawn and declined work, exact requester filters and 20 results per page.
- **Delivery presets** let a recently signed-in administrator approve a root folder, quality profile, metadata profile and optional tag for a new artist. The server checks the selected IDs and stores a fingerprint of the settings. Path and tag text stay private. The first matching rule suggests a preset. Advanced reviewers explicitly choose it or keep the defaults. Automatic and batch approvals use defaults. Existing artist settings cannot be overridden.
- Advanced reviewers can delay delivery by 1, 24 or 72 hours and require the original monitored release ID and track count. This guard stops a different edition from satisfying the request. It cannot switch the monitored release in Lidarr.
- A recently signed-in administrator can edit delivery options on an untouched queued job. Saving rechecks quota, policy, identity, profile and the job version, records a fresh approval and restarts the timer. Requester and release group remain fixed. A lease, prior attempt, download or hold prevents editing.

## Delivery and recovery

The download percent and estimated completion time appear only when Lidarr supplies usable values for a uniquely correlated download. Conflicting or stale evidence hides the estimate. Download completion still requires independent verification of imported files. Staff can open [Import Assistance](import-assistance.md) from a matching hold.

**Retry preflight once** requires recent administrator authentication, enabled delivery and a recorded failure before any write intent. A lost response, interrupted lease, previous download or recorded write blocks this retry. **Recheck progress** reads status without starting a new search. Check the queue, history and monitoring in Lidarr when the outcome remains uncertain.

The new routes are under `/api/v1/requests`. Personal and staff views use `shelf`, `history` and `query`. Selection and review use `preview`, `for`, `batch`, `decide`, `options` and `retry`. Administration uses `windows`, `bulk-auto` and `presets` with `choices`, `rules` and `retire`. Only the administrator preset editor accepts profile IDs. No request accepts a server address, filesystem path or arbitrary Lidarr command.

## Scope and verification

The destination is one Lidarr instance. There is no service sort, routing between instances, duplicate quality copy, library deletion or destructive queue control. These remain separate [M12.8 decisions](seerr-parity.md#m12--p1--requests-and-permissions). Existing requests retain their original settings. Requests predating edition evidence cannot acquire a strict edition guard retroactively.

Run `node --test server/request-parity.test.mts` for the new API, quota, selection, privacy and worker regressions. The fixtures use in-memory SQLite and simulated provider responses. They do not establish compatibility with a live Lidarr installation.
