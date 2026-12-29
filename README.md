# Lidseerr

A self-hosted music request app for Lidarr, inspired by [Seerr](https://docs.seerr.dev/).

**In development.** The first release aims to let listeners find an album, request it, and follow its progress through import. Administrators control approvals and Lidarr settings.

See the [product and architecture](docs/design.md) for scope, stack, and acceptance tests. There is no runnable release yet.

## Import Assistance

[Run the local administrator preview](tools/import-assistance/README.md) to review stalled imports, compare editions and verify recovery after correcting a match in Lidarr. This is a core v0.1 workflow. The preview runs separately from the planned multi-user app.

## Design and delivery

- [Selective Seerr frontend reuse](docs/frontend-reuse.md)
- [Security architecture](docs/security-architecture.md)
- [Threat model and verification plan](docs/security-verification.md)
- [GitHub milestones](https://github.com/cryptnetworks/Lidseerr/milestones)

[MIT license](LICENSE)

## Development probes

[Album matching lab and results](probes/lidarr/README.md) covers edition matching, live queue correlation and verified import recovery in a disposable Lidarr instance.
