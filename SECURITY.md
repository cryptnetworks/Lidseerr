# Security policy

## Report a vulnerability privately

Use [GitHub private vulnerability reporting](https://github.com/cryptnetworks/Lidseerr/security/advisories/new). Include the affected version or image digest, platform, relevant configuration with secrets removed, expected and observed behavior, impact and reproduction steps using synthetic data. Mention any mitigation you have already tested.

Keep reports out of public issues, discussions and pull requests. If the private form is unavailable, ask a maintainer for a private contact without describing the vulnerability publicly. Never include passwords, invitation codes, cookies, API keys, webhook URLs, raw logs, real media paths, databases or backup archives.

## Deployment and containment

Use a [verified release](docs/release-verification.md) on a trusted host. Follow the [installation guide](docs/installation.md) for private networking, TLS and protected backups. Report the exact version you tested, including older builds if relevant.

If you suspect compromise, isolate the host and stop Lidseerr. Preserve a restricted copy of the evidence. Rotate potentially exposed credentials at each provider and review Lidarr for activity already submitted. Keep outbound submissions and alerts disabled. From a trusted host, use a known-good build and [restore or recover the administrator](docs/installation.md#administrator-recovery) before restoring access. Recovery cannot revoke provider credentials or cancel commands that have already reached another service.
