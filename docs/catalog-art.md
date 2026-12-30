# Optional catalog artwork

To supply fallback covers for Discover, place JPEGs you have permission to share in the Lidseerr data directory. Use lowercase MusicBrainz IDs and the following layout.

```text
catalog-art/artist/<artist-mbid>.jpg
catalog-art/album/<release-group-mbid>.jpg
```

Use regular files owned by the service user or root. Keep files and directories readable by Lidseerr and deny group and world writes. Links are rejected. Use 8-bit JPEG files up to 2,000,000 bytes and 4096 pixels per side. Remove private metadata before sharing. The server sends the original bytes.

Refresh Discover after adding files. The provider’s cover takes priority. A matching local file can appear for signed-in members if the provider has no usable cover. The server checks current account access and library blocks on each request. Local covers never appear on the sign-in page. No third-party artwork request is made for this fallback.

With image caching enabled, up to 16 local images are retained in memory for five minutes. **Settings → Jobs & Cache → Cover images** clears this cache along with provider images. Removing a local file prevents further reads even if its image was cached. Copies already delivered to members cannot be withdrawn.
