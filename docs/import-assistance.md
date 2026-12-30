# Import Assistance

Sign in to [the main application](../README.md) as an administrator. Moderators can view the queue diagnostics but cannot scan, open the configured destination or recheck. Listener accounts have no access. All media changes stay in Lidarr.

## Connect an existing library

Use a dedicated, owner-only key file outside the repository. Supply the Lidarr URL and key file when starting the server. Example for an operator with a trusted private HTTPS endpoint:

```sh
LIDARR_URL=https://192.168.1.10:8686/ LIDARR_KEY_FILE="$HOME/.config/lidseerr/lidarr-key" pnpm start
```

In **Setup → Lidarr**, select **Test connection** to check the Lidarr 3.x version and list accessible root folders, quality profiles and metadata profiles. Select one of each and choose **Save Lidarr** to store defaults for future requests. Testing and saving leave Lidarr monitoring, downloads and files untouched. The key stays in the server-side file. Keep the same URL to preserve the scope of existing holds.

Replace the example with your Lidarr base URL. The server accepts a private IPv4 address, operator-only 127.0.0.1, [Docker names and DNS hostnames](installation.md#music-services-on-a-shared-docker-network). Public HTTPS requires exact domain approval. When using any hostname, open Lidarr separately using its trusted browser address. Import Assistance hides server-resolved links. An optional base path is allowed. HTTPS requires a valid certificate for the configured IP or name. Use NODE_EXTRA_CA_CERTS for a private CA. Local loopback permits HTTP. For an isolated private LAN only, ALLOW_PRIVATE_HTTP=1 opts into sending the API key without transport encryption. No redirects are followed.

## Resolve a hold

1. Choose **My Requests → Delivery → Review import** for a linked hold. Administrators can also use **Scan queue** in Import Assistance to discover new holds. It reads up to ten pages of 100 records and rejects incomplete snapshots. Linked requests refresh automatically. Standalone holds need an administrator recheck.
2. Compare **Monitored edition** with **Detected edition** and the mapped track count. Missing tracks, extra files and uncertain evidence require different checks. A count alone cannot identify a release. An unspecified label means Lidarr did not provide a recognized edition description.
3. Choose **Open Lidarr**, sign in separately and review the matching item in Activity → Queue. Verify the artist, edition, expected files and track mappings. Resolve file access or missing files before considering a manual import. Avoid forcing an ambiguous match.
4. Choose **Recheck import**. A corrected preview remains on hold even if every track maps. Complete any necessary operator-approved import in Lidarr and recheck. **Verified** requires the original album, release, full track set and positive-size file records. The link to Lidarr has no credentials.
5. If the connection fails, the previous observation stays visible with its timestamp. A changed release, ambiguous identity or missing target stays unresolved. Investigate in Lidarr. There is no dismissal or automatic release reassignment.

## Request binding and recovery

A matching hold requires a completed queue entry with a blocked or failed import. An active download or pending import alone does not trigger a hold. Lidseerr checks the release group, artist and local album identity against the approved request. It saves a fingerprint of the album and download, the connection revision, and the detected release and expected track IDs when available. It never chooses an edition by track count. Unrelated downloads and ambiguous observations cannot satisfy that hold.

A corrected preview shows **Ready for review**. If the queue entry goes away, Lidseerr still needs the monitored release and every original track ID matched to a distinct positive-size file. Missing evidence stays unresolved. A hold prevents another automatic submission. The administrator recheck only reads Lidarr and updates Lidseerr's evidence and audit history. It cannot force a match, move files, switch releases or dismiss the hold.

**On hold** and **Verified** separate open and historical entries. Scans can also surface items outside Lidseerr. Request-linked holds qualify for [notifications](notifications.md) after the configured delay. The listener sees a neutral status. Diagnostic counts, matching guidance, the private download identifier and the configured destination stay out of listener responses.

## Access and verification

Staff can read `GET /api/v1/holds`. Only administrators receive the credential-free Lidarr link. Administrator actions use `POST /api/v1/holds/scan` or `POST /api/v1/holds/{key}` with an empty JSON object, the configured origin and session CSRF token. A linked recheck follows the same verification path as the request worker. Activity shows the latest 50 events.

The [disposable delivery lab](../probes/lidarr/README.md#request-linked-import-assistance) used Lidarr 3.1.6.5079 with generated silence and fictional metadata. Six separate application processes shared a temporary database. Lidarr initially monitored the four-track standard edition. A five-track download mapped to the six-track deluxe release. The corrected preview and five imported files both stayed on hold. The final file completed the request and the verified result persisted after restart.
