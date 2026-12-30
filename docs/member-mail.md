# Account email and personal alerts

Account email and personal alerts start off. Local passwords, invitations by code and the in-app inbox continue to work without email. Administrators use [offline recovery](authentication.md#recover-an-existing-administrator).

## Configure account email

1. Serve Lidseerr over HTTPS with a protected data directory. Set the correct public origin before sending account messages.
2. Configure and enable **Settings → Notifications → Email** using the [staff channel instructions](notifications.md#external-channels). Review the required staff event selection and destination before enabling that channel. Only the SMTP configuration and sender are reused for account mail. Each account message goes to one address. Staff receive no copy.
3. After a recent administrator sign-in, open **Notifications → Alert settings → Account email**. Enable **Allow account email**. An optional public HTTPS help page can appear in the password reset dialog. Enter the full URL without credentials, query parameters or a fragment. The link displays the destination hostname. Lidseerr does not fetch the page.
4. Saving account email invalidates pending verification codes and recovery links and cancels queued email alerts. Saving the Email channel also switches account email off. Recheck the configuration before enabling it again. A message already in transit may arrive.

The SMTP service sees email addresses and message text, including one-time codes and reset links. Use a provider and sender account you trust. Personal alerts and account recovery require separate consent.

## Invitations and recovery

- In **People**, choose **Invite by email** after signing in within the last five minutes. The recipient chooses **Use an invitation** on the login screen and enters the emailed code. The invitation admits one new listener and expires after 24 hours. Anyone with the code can redeem it. Revoke unused invitations from People. Sending an invitation does not verify the recipient's email for recovery.
- In **My account → Email & recovery**, enter one address and choose **Send verification code**. Complete verification with the same address and code within 15 minutes. Sign in again if the five-minute authorization window closes. Changing an address disables recovery and email alerts until you choose them again.
- For a listener or moderator, turn on **Allow password resets by email**. The **Forgot password?** dialog gives the same response for unrecognized, ineligible and eligible addresses. It sends a link only to an eligible account's saved, verified address. Enter the local part with the same capitalization you verified. Check spam filtering before requesting another link.
- Open the link in a signed-out browser within 15 minutes. The reset form removes the secret fragment from browser history and submits it with the new password. A successful reset consumes the link, revokes existing sessions and unredeemed invitations issued by that member, and pauses personal push devices. Sign in again. Changing the password, role or account activation invalidates pending challenges. A role change or deactivation also switches off recovery.
- **Remove email** forgets the verified mailbox and disables its email delivery and recovery. The in-app inbox remains available. Offline administrator recovery disables account mail and personal subscriptions.

## Personal alerts

Open **Notifications → Personal alerts**. Choose request decisions, import events, staff replies and status changes on your reports or releases by artists on your [watchlist](lists.md). Enable your verified address, subscribe a private browser, or use both. Save your event choices. Each subscription receives the same selected events. Personal settings are separate from staff channel subscriptions.

Up to five browsers can subscribe per account under HTTPS. Supported destinations are restricted to the known browser push services. A notification may appear after sign-out or on a locked screen. **Unsubscribe** removes the selected personal subscription in Lidseerr. It leaves other subscriptions, including a separate staff subscription in the same browser, intact. An expired push endpoint needs a new subscription.

Messages are generic by default. **Include event type in alerts** adds the kind of update. Personal messages use the member's English, Spanish or Arabic profile preference. They omit titles, names, links, notes, identifiers and paths. Opening a push notification goes to the local inbox. Watchlist and issue details remain under **Lists & Issues**. Invitations and recovery messages are in English.

**Test email** or **Test** beside a browser queues a real message to that one destination. Refresh **Delivery history** to see the last 50 attempts for your account. A sent state indicates acceptance by the transport. Check the recipient before repeating a test. A refusal with status 429 can retry up to twice, with backoff and a maximum provider delay of one day. Interruptions and ambiguous sends are marked uncertain and never replayed automatically. Saving preferences cancels undelivered work, including scheduled release alerts, so review future releases on your watchlist. Disabling an account stops delivery and deactivates its subscriptions.

## Data handling and checks

Schema 10 stores mailbox addresses and push credentials in owner-only files inside `managed-credentials`. SQLite stores opaque handles, address and endpoint fingerprints, challenge digests, event preferences, device names and delivery states. Protect both the database and private files in [backups](storage.md#backup-and-restore). Terminal delivery records are cleaned up after 30 days by the active worker. No credentials or recipient addresses are returned by the profile API.

Run `node --test server/member-mail.test.mts server/lists.test.mts server/notifications.test.mts server/push.test.mts server/channels.test.mts server/channel-adapters.test.mts` for synthetic delivery, authorization and revocation checks. These use simulated mail and push transports. Verify actual delivery only with consenting test recipients. Custom personal webhooks, PGP, arbitrary templates and media-rich messages are outside this implementation.
