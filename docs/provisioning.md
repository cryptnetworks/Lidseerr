# Import users from the active media server

Use **Users → Import Users** as a recently signed-in administrator. The active Plex, Jellyfin or Navidrome connection supplies the directory. A new member receives a local listener account when they redeem their invitation. Their media password and upstream role stay with the media server.

## Invite listeners

1. Select one media server and verify its shared music libraries in Settings. Resolve any legacy multi-server selection before import. Every listener can see the shared music catalog, even if their personal library differs. Check the default listener permissions first.
2. Open **Users → Import Users**. Choose **Load users** for the named server, or choose a Navidrome user export. The administrator must have signed in within five minutes.
3. Filter and select up to 20 users. A name collision requires a different local username. Lidseerr never merges existing accounts automatically. Check each assignment and review the final list.
4. Confirm access and choose **Create invitations**. Share each username and code privately with its intended recipient after verifying their identity. Each code appears once and expires in 24 hours. Anyone with the username and code can claim the account. Codes cannot be recovered from the database.
5. The recipient selects **Use an invitation** on the sign-in screen, enters the assigned username exactly and chooses their own Lidseerr password. Only this step activates the listener. The account then appears under Users.
6. Revoke an unused code under **Pending invitations**. For a lost code, revoke it and import the account again. To remove access after activation, disable the local user in Users. Removing someone upstream does not revoke existing local sign-ins.

## Directory coverage

- **Plex** uses the configured server's [local accounts endpoint](https://www.plexopedia.com/plex-media-server/api/server/accounts/). Only accounts the server returns can be selected. Local records can outlive a share. Confirm access before inviting anyone. Lidseerr never sends the server token to a cloud directory.
- **Jellyfin** queries [Users](https://github.com/jellyfin/jellyfin/blob/master/Jellyfin.Api/Controllers/UserController.cs) and checks [library permissions](https://jellyfin.org/docs/general/server/users/adding-managing-users/). The connected credential must permit user listing. Disabled users, users without playback and users without access to all selected folders are excluded.
- **Navidrome** documents that the [Subsonic getUsers endpoint](https://www.navidrome.org/docs/developers/subsonic-api/) requires an administrator and may show only the connected account. For a complete directory on versions with the [Navidrome user CLI](https://navidrome.org/docs/usage/admin/cli/user/), run the command below on the Navidrome host with its normal configuration. Use a private location and a fresh filename.

```sh
umask 077
navidrome user list --format json > navidrome-users.json
```

Choose this JSON file in **Import from Navidrome**. The file can contain email addresses, library paths and listening account activity. Keep it private. The browser sends only the exported IDs and usernames to Lidseerr. The export limit is 4 MB and 2,000 users. An export is a manual snapshot. Confirm that it belongs to the selected server and verify the recipients against current permissions. An older server without directory export can still use ordinary local invitations.

## Operational boundaries

- The server rejects ambiguous or inactive media configurations. It requires a fresh administrator session, exact request origin and CSRF token for preview and issue. The short-lived preview is session-bound. Loading another preview invalidates the previous one. The whole batch rolls back on a duplicate, stale selection or username conflict.
- Live directory imports re-read the directory before issuing codes and again on redemption. Renamed or missing identities require a fresh review. A provider outage can delay redemption. Export-based Navidrome imports depend on the administrator's verification. Changing the selected platform invalidates pending provider invitations. Ordinary invitations and already activated local accounts remain independent.
- Schema 11 stores pending local usernames, connection bindings and provider-specific identity digests. Activated links prevent repeat imports, including for disabled accounts. Shared passwords, remote tokens, activity and directory email fields are excluded from these records. There is no background directory synchronization or provider sign-in.
- The administrator routes are GET `/api/v1/provision/status`, POST `/api/v1/provision/preview` and POST `/api/v1/provision/import`. Revocation and redemption use the existing invitation endpoints. Run `node --test server/provision.test.mts` for simulated provider, authorization, collision, revocation and stale-directory checks.

## Frontend sources

The selection and review interface in [ImportUsers.tsx](../web/ImportUsers.tsx) and [import-users.css](../web/import-users.css) adapts Seerr v3.5.2's [Plex import modal](https://github.com/seerr-team/seerr/blob/18a90b4ed962cc56abc9087e305da5c18a3c7275/src/components/UserList/PlexImportModal.tsx) and [Jellyfin import modal](https://github.com/seerr-team/seerr/blob/18a90b4ed962cc56abc9087e305da5c18a3c7275/src/components/UserList/JellyfinImportModal.tsx). It uses native controls, local CSS, React and Heroicons. It replaces upstream account linking with explicit local listener invitations and adds Navidrome export selection. See the [distributed MIT notice](../public/THIRD_PARTY_NOTICES.md).
