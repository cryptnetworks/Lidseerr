# Import Assistance

Sign in to [the main application](../README.md) as an administrator. Moderators can view the queue diagnostics but cannot scan, open the configured destination or recheck. Listener accounts have no access. All media changes stay in Lidarr.

## Connect an existing library

Use a dedicated, owner-only key file outside the repository. Supply the Lidarr URL and key file when starting the server. Example for an operator with a trusted private HTTPS endpoint:

```sh
LIDARR_URL=https://192.168.1.10:8686/ LIDARR_KEY_FILE="$HOME/.config/lidseerr/lidarr-key" pnpm start
```

In **Setup → Lidarr**, select **Test connection** to check the Lidarr 3.x version and list accessible root folders, quality profiles and metadata profiles. Select one of each and choose **Save Lidarr** to store defaults for future requests. Testing and saving leave Lidarr monitoring, downloads and files untouched. The key stays in the server-side file. Keep the same URL to preserve the scope of existing holds.

Replace the example with your Lidarr base URL. Only literal private IPv4 addresses and 127.0.0.1 are supported. An optional base path is allowed. HTTPS requires a valid certificate for the IP. Use NODE_EXTRA_CA_CERTS for a private CA. Local loopback permits HTTP. For an isolated private LAN only, ALLOW_PRIVATE_HTTP=1 opts into sending the API key without transport encryption. No redirects are followed.

## Resolve a hold

1. Choose **Scan queue** to discover new holds. It reads up to ten pages of 100 records and rejects incomplete snapshots. Existing holds keep their last observation until you recheck them.
2. Compare **Monitored** with **Detected** and the mapped track count. Missing tracks, extra files and uncertain evidence require different checks. A count alone cannot identify a release. An unspecified label means Lidarr did not provide a recognized edition description.
3. Choose **Open Lidarr**, sign in separately and review the matching item in Activity → Queue. Verify the artist, edition, expected files and track mappings. Resolve file access or missing files before considering a manual import. Avoid forcing an ambiguous match.
4. Choose **Recheck import**. A corrected preview remains on hold even if every track maps. Complete any necessary operator-approved import in Lidarr and recheck. **Verified** requires the original album, release, full track set and positive-size file records. The link to Lidarr has no credentials.
5. If the connection fails, the previous observation stays visible with its timestamp. A changed release, ambiguous identity or missing target stays unresolved. Investigate in Lidarr. There is no dismissal or automatic release reassignment.

## Scope and evidence

The current application scans eligible completed downloads with a known album and download ID, including items outside Lidseerr. Identical album and download IDs share an entry. No automatic retry, dismissal, file operation or monitoring change is available. Verified entries are historical. The administrator Activity view displays the 50 most recent events. Automatic retention cleanup and links to future request records remain open.

Browser testing used a private [Lidarr 3.1.6.5079 lab](../probes/lidarr/README.md), a fictional album and generated silence. A five-track deluxe hold progressed to a six-track corrected preview. Only after the simulated operator import did all six tracks have file records. The dashboard retained the target through three launches.
