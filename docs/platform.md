# Choose one media server

Lidarr handles music requests and import checks. One optional media server supplies the shared library, playback links and [user directory](provisioning.md). Choose Plex, Jellyfin or Navidrome. Several music sections on one Plex or Jellyfin server can share the same connection.

## Connect or switch

1. Sign in as an administrator. Open **Settings → Media Server** or the tab named after your current server. On phones, choose the section from the dropdown. The first-run setup wizard uses the same controls.
2. Choose **Change server** if one is already selected. Pick a provider and [test its connection](media-libraries.md#connect-from-setup-or-settings). You can test a saved inactive connection without re-entering the key. A failed check leaves the current server active.
3. Choose the music to share with every signed-in listener. When replacing an existing provider, confirm the server change as well. Select **Switch to** followed by the new provider's name. Lidseerr verifies access and reads the chosen libraries before committing.
4. Use **Playback libraries** below your connection or under **Settings → Jobs & Cache** to [scan the new library](media-libraries.md#scan-playback-libraries), set a schedule and configure player links. Review **Users → Import Users** before inviting anyone.

Switching, changing a share, replacing credentials or disconnecting the active provider clears previous scans, schedules, player links and unused provider invitations. A repeat check and save with unchanged access retains the scan and invitations. Existing local accounts, ordinary invitation codes, request history and Lidarr settings survive a provider switch. Disable any local accounts that should lose access.

A switch leaves former server addresses, credentials and library choices saved but inactive. You can select an inactive server through **Change server** to review or disconnect it. Disconnecting the active server leaves playback and user imports off. Restarting Lidseerr will never promote an inactive server in its place.

## Upgrade behavior

Schema 11 records one shared provider choice for the whole installation. On first startup, a sole verified library or operator-pinned selection carries over. If several selections existed, Lidseerr pauses media access and imports until an administrator tests and confirms one. A previously saved selection still counts when its server is temporarily unavailable. Previous connection settings remain saved. After resolving a conflict, run a fresh scan and set a schedule if needed.

Lidseerr checks the selected provider at the server boundary. Discovery, scheduled scans, player links, health probes, credential rotation and user imports cannot use dormant connections. Only an administrator can test a prospective replacement in Setup. Saving requires a recent sign-in and a fresh, session-bound test. Concurrent changes invalidate the test.

## Presentation sources and tests

- [Settings.tsx](../web/Settings.tsx) and [settings.css](../web/settings.css) adapt Seerr v3.5.2's [SettingsLayout](https://github.com/seerr-team/seerr/blob/18a90b4ed962cc56abc9087e305da5c18a3c7275/src/components/Settings/SettingsLayout.tsx), [SettingsTabs](https://github.com/seerr-team/seerr/blob/18a90b4ed962cc56abc9087e305da5c18a3c7275/src/components/Common/SettingsTabs/index.tsx), [SettingsMain](https://github.com/seerr-team/seerr/blob/18a90b4ed962cc56abc9087e305da5c18a3c7275/src/components/Settings/SettingsMain/index.tsx) and its [form styles](https://github.com/seerr-team/seerr/blob/18a90b4ed962cc56abc9087e305da5c18a3c7275/src/styles/globals.css). The navigation uses local hash routes, a mobile selector and the active server's name.
- [Setup.tsx](../web/Setup.tsx) and [platform.css](../web/platform.css) adapt [Setup](https://github.com/seerr-team/seerr/blob/18a90b4ed962cc56abc9087e305da5c18a3c7275/src/components/Setup/index.tsx) and [SetupSteps](https://github.com/seerr-team/seerr/blob/18a90b4ed962cc56abc9087e305da5c18a3c7275/src/components/Setup/SetupSteps.tsx) for Lidarr profiles, provider choice and final review. The selected provider also exposes library scans as in [SettingsPlex](https://github.com/seerr-team/seerr/blob/18a90b4ed962cc56abc9087e305da5c18a3c7275/src/components/Settings/SettingsPlex.tsx).
- The ports use React, local CSS and Heroicons. See the [distributed MIT notice](../public/THIRD_PARTY_NOTICES.md). Browser checks exercise settings navigation and setup at desktop and phone widths. After building the client, run the focused server checks below.

```sh
node --test server/setup.test.mts server/connection-settings.test.mts server/health.test.mts server/library-sync.test.mts server/hostname-parity.test.mts server/provision.test.mts
```
