# Lidarr beta scenarios

Use an isolated test host with Node 24, the repository's pinned pnpm and disposable accounts. Keep production credentials and media out of these checks.

## Repeatable fixture

```sh
pnpm install --frozen-lockfile
pnpm build
node --test tools/beta.test.mts
node tools/beta.mts
```

The automated tests use the actual routes, account hashing, SQLite database and submission worker. Two invited listeners race for the same release group. Expect one owner, one follower, one album monitor update and one scoped search. A moderator can inspect the hold. Only an administrator can recheck it. A second run loses the search response and keeps the submission in staff review across restart.

The last command starts an interactive fixture at [127.0.0.1 on port 5138](http://127.0.0.1:5138/). Keep that terminal open. Use separate, clean browser profiles for the administrator and listener. Cookies on the same loopback host can span ports. The application uses a private temporary database and simulated Lidarr reads and writes. It loads no operator credentials. **Open Lidarr** points to the local fixture.

1. Create an administrator. Choose **Test connection**, then **Save Lidarr** with Preview music, Any and Standard. Choose **Review** and **Finish and open People**.
2. Choose **Create invitation**. To see immediate hold updates, set the hold delay to zero under **Notifications → Alert settings**. Leave external delivery off.
3. In the listener profile choose **Use an invitation** and create an account. Search for **Winter Sky** and choose the 2020 Soft Focus album. The 2022 result is a different release group. The 2020 Deluxe edition starts with six missing tracks. Choose **Request album**.
4. As administrator, open **My Requests → Review queue → Approve → Confirm approval**. Enter `status` in the terminal. Once the stage is `hold`, choose **Import Assistance → Scan queue**. Expect five of six tracks mapped and a linked request. Refresh the listener's **My Requests** to see **Import under review** without staff diagnostics.

Enter each command in the terminal, then choose **Recheck import** in the administrator profile.

| Command   | Expected result                                                                                                                  |
| --------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `restart` | The application closes and reopens the same SQLite file. Reload the page and reopen Import Assistance. The linked hold persists. |
| `down`    | The check fails. Previous evidence remains visible.                                                                              |
| `up`      | Choose **Refresh** on the error, then recheck. The hold remains.                                                                 |
| `correct` | Six mapped tracks make the preview ready for review. The request stays on hold.                                                  |
| `partial` | The queue entry disappears. Five imported files keep the hold open.                                                              |
| `verify`  | All six tracks have matching file records. Expect **Verified import** and **Finished** in the refreshed listener view.           |

Enter `status` to check two attempted writes, one monitor update and one search. Enter `quit` to remove the temporary database. For the lost-response case, launch a fresh fixture and enter `fail` before approval. Check **My Requests → Delivery** for staff review and an unchanged search count after restarting.

## Browser checks

Stop the interactive server first. Each browser command owns the same loopback port and starts a fresh fixture. Run one at a time or in separate CI jobs.

```sh
pnpm exec playwright install --with-deps chromium firefox webkit
node tools/beta-browser.mts chromium
node tools/beta-browser.mts firefox
node tools/beta-browser.mts webkit
```

The walkthrough covers registration, an invitation, an unavailable connection, empty search, shelf keyboard navigation, album dialog focus and Escape, approval, recovery and notifications. It checks page width and runs axe-core with reduced motion at 320, 390, 768 and 1280 CSS pixels. The report lists rule IDs that need manual review. Confirm real device behavior, keyboard-only operation, zoom and screen readers separately using the [verification plan](security-verification.md).

Chromium also measures 20 fresh browser contexts at 10 Mbps and 50 ms latency with the artwork endpoint unavailable. The test measures from navigation until the username field and enabled sign-in button appear. The p95 target is three seconds. This measures page startup in a running browser. It excludes browser process launch.

## Isolated Lidarr import

The [delivery lab](../probes/lidarr/README.md#request-linked-import-assistance) runs the pinned Lidarr version against a temporary watch folder and generated silence. To add Chromium checks on an isolated runner, install the browser before network isolation and pass `LIDSEERR_BETA_BROWSER=1` and the absolute `PLAYWRIGHT_BROWSERS_PATH` used at installation into the `editions.py --delivery` environment. The application must be able to resolve the Playwright package. The lab sets its own temporary home directory.

The lab starts with an approved, submitted request. Python performs the disposable imports. Lidseerr reads the real local queue and verifies the edition and track files. The optional dashboard checks use separate administrator and listener sign-ins at 1280 and 390 pixels. They cover the standard-versus-deluxe mismatch, corrected preview, five imported tracks, verified six-track import and final restart. Listener access to the hold endpoint must return HTTP 403. Preserve only sanitized summaries with the tested revision and platform.
