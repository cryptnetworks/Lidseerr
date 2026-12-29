# Threat model and verification plan

**v0.1 verification requirements.** These are planned checks, not passing results. Apply them to the [security architecture](security-architecture.md) and [UI reuse policy](frontend-reuse.md). Owners below are responsibilities, not assigned individuals.

| Risk and boundary | Expected control and verification | Owner and GitHub issue |
| --- | --- | --- |
| An unauthenticated caller takes setup or reuses an invitation | Race two redemptions in an isolated database. Only one succeeds. Restart and confirm setup stays locked. | Identity #14, #17 |
| A proxy header or cross-origin form bypasses session policy | Test trusted and untrusted proxy paths, origin and CSRF rejection, cookie flags, expiry and revocation. | Identity #15 |
| A listener reads another person's activity or gains staff actions | Call the API directly as each role against owned and unrelated objects. Check denied writes leave no job or state change. | API #15, #24, #29 |
| A shared browser retains staff data | Switch to a listener after staff logout and inspect history, query cache and network responses for diagnostics. | Client #23, #27, #33 |
| Ported UI introduces a server dependency or renders hostile metadata | Check imports, production bundles, CSP and plain-text rendering with synthetic titles and errors. Review keyboard focus and announcements. | Client #39, #35 |
| Upstream configuration leaks a key or reaches another service | Use isolated test endpoints for allowed LAN, rejected address changes, redirects, timeout, excessive body and credential rotation. Check destination-specific headers. | Integrations #16, #28 |
| Two approvals or a restart cause duplicate searches | Race decisions, stop the worker after upstream acceptance and verify reconciliation before any new dispatch. Check unrelated artist state. | Worker #8, #24, #25 |
| A mismatched edition triggers an incorrect import | Compare known-good, deluxe, multi-disc, incomplete tags and inaccessible path fixtures. Verify hold reason, no file actions, one alert after grace and completion only after verified files. | Lidarr #9, #26, #27, #28 |
| A restored database replays work or exposes credentials | Restore a snapshot with and without the key. Verify jobs stay paused, sessions and invites expire, logs are redacted and recovery is documented. | Operations #31, #34 |
| A compromised dependency or missing notice reaches distribution | Verify locked builds, dependency and secret checks, provenance, signatures, SBOM and notices against both platform digests. | Release #13, #32, #38 |

## Evidence and release decisions

For each check retain the revision, platform, tool or Lidarr version, sanitized inputs, expected and actual result, and link to evidence. Separate fixture tests from live isolated imports. Never use a production library for destructive scenarios. Include a real authorized media import before claiming compatibility.

Review failed checks in #33 and #36. Block release for unauthorized access, credential disclosure, unexpected library changes, unverified restore or missing required evidence. Document any unresolved high or critical risk for explicit maintainer disposition. Record retests after fixes. This security plan is one part of #5. Performance budgets and the full product acceptance matrix remain open.
