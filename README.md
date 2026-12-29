# Lidseerr

A self-hosted music request app for Lidarr, inspired by [Seerr](https://docs.seerr.dev/).

**Design stage.** The first release aims to let listeners find an album, request it, and follow its progress through import. Administrators control approvals and Lidarr settings.

See the [product and architecture](docs/design.md) for scope, stack, and acceptance tests. There is no runnable release yet.

## Design and delivery

- [Selective Seerr frontend reuse](docs/frontend-reuse.md)
- [Security architecture](docs/security-architecture.md)
- [Threat model and verification plan](docs/security-verification.md)
- [GitHub milestones](https://github.com/cryptnetworks/Lidseerr/milestones)

[MIT license](LICENSE)

## Development probes

[Album matching lab and results](probes/lidarr/README.md) covers edition matching, live queue correlation and verified import recovery in a disposable Lidarr instance.
