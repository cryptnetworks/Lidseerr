# Development and pull request checks

## Local workflow

Use Node.js 24.12 or newer in the 24.x series and pnpm 11.25.0. Start from the repository root on a trusted machine with a local filesystem. No media services, production database or API keys are required to verify the application.

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm verify
pnpm audit --audit-level high
```

The install uses the committed lockfile without package lifecycle scripts. The workspace sets a one-day minimum dependency age. Review lockfile changes, dependency licenses and any new network access before updating. Avoid adding exceptions for new releases without review.

For interactive local development, set `LIDSEERR_DATA` to a new private directory on an isolated host, leave `PUBLIC_ORIGIN` unset, run `pnpm init-db` once and use `pnpm dev`. Open [the loopback preview](http://127.0.0.1:5056/) directly and [create the first administrator](authentication.md#first-sign-in) with a username and password. Restart `pnpm dev` to rebuild after client edits. See [configuration and backups](../README.md) for normal operation.

## Local evidence

| Command | Scope |
| --- | --- |
| `pnpm format:check` | Prettier verifies the TypeScript, component, CSS and workflow files. Run `pnpm exec prettier --write path/to/file` on the files you edited. |
| `pnpm lint` | ESLint rejects lint errors and warnings. Reusable controls in `web/components/` may import React and the approved Heroicons entry points. Supply data and callbacks from the application. Dynamic imports, browser storage and direct network access are restricted. |
| `pnpm build` | Strict TypeScript checks followed by the Vite client build. Bundling application server modules or test probes into the browser fails the build. |
| `pnpm check:licenses` | After building, review runtime license types, check [port provenance](frontend-reuse.md) against the pinned upstream commit and verify that the copy of the notices in `dist/` matches the reviewed source. |
| `pnpm test` | Node unit and integration tests, including isolated SQLite, Fastify, the Lidarr diagnostic fixtures and negative tests for the UI import boundary. |
| `pnpm smoke` | After building, initialize a disposable data directory, start the actual server on a free loopback port with no integration credentials, check health, worker readiness, assets, session state and anonymous access denial, then stop the child and remove only its temporary directory. |

`pnpm verify` runs the six commands above in order. The isolated Lidarr compatibility proof has separate [lab instructions](../probes/lidarr/README.md). Passing the local checks does not establish compatibility with a particular self-hosted service.

## Required repository checks

For pull requests, pushes to `main` and tags matching `v*`, [Application checks](../.github/workflows/checks.yml) runs these jobs.

- **app** runs the frozen install, verification suite and dependency audit. A high or critical advisory fails the audit.
- **secrets** checks the SHA-256 digest of the pinned Gitleaks release and scans Git history with findings redacted. Verify both reviewed release version and platform digest when updating the tool.
- **codeql** runs GitHub CodeQL for JavaScript, TypeScript and Python. Only this job can write security events. Review the generated code scanning alerts as well as the workflow result. Successful analysis alone is not a clean security assessment.

The workflow uses immutable action revisions, checks out without persisted credentials and has no production secrets. [Dependabot](../.github/dependabot.yml) checks pnpm packages and GitHub Actions weekly after its configuration reaches the default branch.

At the M2 review the public repository had secret scanning, push protection and Dependabot security updates enabled. The default branch had no protection or required checks. Once these jobs have run, a maintainer should require **app**, **secrets** and **codeql** on `main`, require review and configure code scanning merge protection for unresolved high or critical alerts where supported. Confirm the actual status names on a pull request. The workflow does not itself change repository settings or block an authorized direct push. Do not publish a release until the tag checks pass. See [beta verification](beta-verification.md) for native arm64 and amd64 candidates, image scanning, signatures, SBOMs and provenance. Public distribution requires separate approval.
