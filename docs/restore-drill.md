# Backup and rollback rehearsal

Use synthetic data and isolated containers. Keep production volumes, credentials, outbound network access and published ports out of the drill. For a real installation, follow [backup and restore](storage.md#backup-and-restore) and [offline administrator recovery](authentication.md#recover-an-existing-administrator).

## Local check

From the checkout with Node 24.12 or later in the Node 24 line and dependencies installed, run the following commands.

```sh
node tools/restore-drill.mts
node --test tools/restore-drill.test.mts
```

The first command takes no arguments. It ignores the configured application directory, creates a private temporary directory and removes its fixtures on exit. Use local storage with SQLite WAL and file locking. Expect one `restore_drill_passed` JSON record with the platform, architecture, schema 10 and zero submissions. A failure exits nonzero and reports the stage without credentials or paths.

The check runs a clean restore in another directory and a simulated schema 7 migration conflict. The tests also reject mismatched backup generations and verify that the command cannot target a supplied database.

## Two-image rehearsal

Use a disposable Docker runner with Buildx and the repository history available. Build for the runner’s platform and repeat on the other target, `linux/amd64` or `linux/arm64`. The earlier [schema 7 source](https://github.com/cryptnetworks/Lidseerr/commit/528d3ad895993cc92f13b408a86bab9a4c4edd47) predates the Dockerfile. Build a temporary baseline with the current packaging recipe. Record that distinction when reporting results.

```sh
platform=linux/amd64
prior=$(mktemp -d)
git archive 528d3ad895993cc92f13b408a86bab9a4c4edd47 | tar -x -C "$prior"
docker buildx build --platform "$platform" --load --tag lidseerr:prior -f "$PWD/Dockerfile" "$prior"
docker buildx build --platform "$platform" --load --tag lidseerr:smoke .
node tools/rollback-drill.mts lidseerr:prior lidseerr:smoke "$platform"
```

The runner uses local image IDs and six fresh, network-isolated containers with read-only roots, UID 65532 and private temporary storage. It mounts the drill scripts read-only. Docker allocates two disposable volumes for SQLite and private files. The runner removes them on ordinary exit. After an interrupted run, inspect volumes labeled `lidseerr.disposable=rollback` on that runner before removing abandoned test data.

| Stage | Check |
| --- | --- |
| Seed | Schema 7 creates two accounts, settings, requests, a hold, history, inbox records, alert state and three submission jobs. Quiesce writers and back up committed WAL data with SQLite’s backup API. |
| Fail | Inject a conflicting table into an isolated copy. Verify the candidate migration fails and rolls back the new tables, version and data. |
| Rollback | Restore the unchanged snapshot into an empty directory under the previous image. Verify the old schema, run its recovery procedure, sign in and check health and readiness through the application. |
| Upgrade | Restore another clean copy under the candidate, migrate to schema 10 and repeat the recovery, sign-in and readiness checks. |
| Backup | Create a fresh schema 10 database with managed credentials and external alerts configured. Take a consistent SQLite snapshot and copy `managed-credentials/` to separate private storage while writers are stopped. Keep test-only fingerprints there to verify the pair. |
| Restore | In a clean container with both backup volumes read-only, verify the pair and restore SQLite first. Confirm the missing Lidarr key blocks loading. Restore the matching private files, run offline recovery, verify credentials and reconcile jobs. |

## Evidence and release decision

Require SQLite integrity and foreign-key checks, preserved roles, settings, request decisions, hold, inbox and command receipt. Recovery must revoke sessions and invitations, disable both notification queues and browser subscriptions, cancel queued sends and quarantine uncertain ones. Queued and leased submissions move to review. Completed work remains complete. Duplicate enqueue attempts must fail and two worker polls must make zero upstream calls.

Record the commit, runner and platform, both image IDs, test result and sanitized `rollback_drill_passed` output. Keep databases, private files, request bodies and tokens out of CI artifacts. A local pass alone cannot establish either Linux image result. A clean container exercises application restoration and excludes host disaster recovery, external provider availability and recovery from a lost credential archive.

After an actual rollback, retain the failed copy separately. Restore only the matching pre-upgrade database and key set under the previous build. Reconcile any upstream activity since that snapshot before enabling writes or alerts. Never point the previous version at a migrated volume.
