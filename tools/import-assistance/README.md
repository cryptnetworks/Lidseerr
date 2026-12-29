# Import Assistance administrator preview

A local, single-operator dashboard for an existing Lidarr instance. It scans the configured queue for completed downloads with importFailed or importBlocked status and an album and download ID. The dashboard issues only GET requests. It never submits searches, changes monitoring, sends manual import commands or accesses media files.

## Start on a trusted workstation

Use Node 24.12+ and pnpm 11.25. Store the Lidarr API key alone in an owner-only file outside Git. Keep the console on loopback. Do not expose it through a proxy or share the operator account.

```sh
cd tools/import-assistance
pnpm install --frozen-lockfile --ignore-scripts
pnpm build
pnpm test
LIDARR_URL=https://192.168.1.10:8686/ LIDARR_KEY_FILE="$HOME/.config/lidseerr/lidarr-key" pnpm start
```

Replace the example with your Lidarr base URL. Only literal private IPv4 addresses and 127.0.0.1 are supported. An optional base path is allowed. HTTPS requires a valid certificate for the IP. Use NODE_EXTRA_CA_CERTS for a private CA. Local loopback permits HTTP. For an isolated private LAN only, ALLOW_PRIVATE_HTTP=1 opts into sending the API key without transport encryption. No redirects are followed.

Open http://127.0.0.1:5056 and enter the code from the owner-only file printed at startup (default ~/.lidseerr-assistance/access-5056). ASSIST_PORT changes the port. The code rotates on restart and expires after 30 minutes of inactivity or seven days total. Restart the server for a fresh code. **Lock** clears the current page's in-memory credential. Stop the process to revoke the code for all tabs. The server never sends the upstream key to the browser.

## Resolve a hold

1. Choose **Scan queue** to discover new holds. It reads up to ten pages of 100 records and rejects incomplete snapshots. Existing holds keep their last observation until you recheck them.
2. Compare **Monitored** with **Detected** and the mapped track count. Missing tracks, extra files and uncertain evidence require different checks. A count alone cannot identify a release. An unspecified label means Lidarr did not provide a recognized edition description.
3. Choose **Open Lidarr**, sign in separately and review the matching item in Activity → Queue. Verify the artist, edition, expected files and track mappings. Resolve file access or missing files before considering a manual import. Avoid forcing an ambiguous match.
4. Choose **Recheck import**. A corrected preview remains on hold even if every track maps. Complete any necessary operator-approved import in Lidarr and recheck. **Verified** requires the original album, release, full track set and positive-size file records. The link to Lidarr has no credentials.
5. If the connection fails, the previous observation stays visible with its timestamp. A changed release, ambiguous identity or missing target stays unresolved. Investigate in Lidarr. There is no dismissal or automatic release reassignment.

## Scope and evidence

The console stores local album metadata, a hashed download reference, release and track identifiers, check times and sanitized local-admin events in ~/.lidseerr-assistance/holds.sqlite. Restrict access to the workstation and backups. Treat the configured URL as a single instance. Use a separate home directory if replacing that instance. The preview has no automatic pruning. Verified entries are historical observations, not continuous monitoring.

This developer tool uses Node SQLite, a per-process operator code and local CSS. The full application will use the shared database, session and role model, request binding and notification workflow described in [the design](../../docs/design.md). The preview can show any eligible queue entry, including items outside Lidseerr. Repeated downloads with an identical album and download ID share one entry. Holds without a correlated release cannot be verified automatically after the download disappears.

Build before invoking the tests. For the underlying integration scenarios see the [disposable lab](../../probes/lidarr/README.md). The console was checked in Chromium at 390 × 844 against a fresh Lidarr 3.1.6.5079 watched folder using generated silence. The first launch showed five mapped deluxe tracks out of six. After the missing file arrived the second launch retained the hold and showed ready for review. After the lab simulated a manual copy in Lidarr, a third launch verified six track-file links. No production services were contacted.
