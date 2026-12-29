# Lidarr beta verification

The [Lidarr beta workflow](../.github/workflows/beta.yml) builds two independent OCI archives from one commit. Use **linux/arm64** for 64-bit ARM and **linux/amd64** for Intel or AMD x86-64. Each architecture runs on its own native Ubuntu worker. These candidates are for isolated testing. The workflow has no registry write permission, creates no release and uses no operator credentials.

## Check the candidate

Take the full head commit, workflow run ID, workflow identity and two approved image digests from the reviewed test record. A rebuild can change digests even with the same source. Keep the matching artifacts together. GitHub retains these for 14 days. Use a trusted copy of the verification script, Python 3, GitHub CLI, Cosign 3 and an isolated Docker host. The example identity is specific to pull request 55. For another run, check the repository and triggering ref independently first.

```sh
set -eu
: "${run:?set the verified run ID}" "${revision:?set the reviewed full commit}"
: "${arch:?set amd64 or arm64}" "${digest:?set the reviewed sha256 digest for this platform}"
identity='https://github.com/cryptnetworks/Lidseerr/.github/workflows/beta.yml@refs/pull/55/merge'
out=$(mktemp -d)
gh run download "$run" --repo cryptnetworks/Lidseerr -D "$out" \
  -n "candidate-$revision-$arch" -n "signatures-$revision-$arch"
src="$out/candidate-$revision-$arch"
sig="$out/signatures-$revision-$arch"
mkdir "$out/checked"
python3 -B tools/candidate/oci.py "$src/candidate.tar" "$arch" "$revision" "$out/checked"
test "$(cat "$out/checked/digest.txt")" = "$digest"
for name in manifest index; do
  cosign verify-blob --bundle "$sig/$name.sigstore.json" \
    --certificate-identity "$identity" \
    --certificate-oidc-issuer https://token.actions.githubusercontent.com \
    "$out/checked/$name.json"
done
for file in digest.txt config.txt manifest.json index.json sbom.json provenance.json; do
  cmp "$out/checked/$file" "$src/$file"
done
docker load -i "$out/runtime.tar"
test "$(docker image inspect -f '{{.Id}}' lidseerr:smoke)" = "$(cat "$out/checked/config.txt")"
docker tag lidseerr:smoke "lidseerr:beta-$arch"
node tools/image-smoke.mts "lidseerr:beta-$arch" "linux/$arch"
```

Stop on any failure. Use a clean directory for each platform. The derived Docker archive uses the temporary tag `lidseerr:smoke`. Only load it after verifying both signatures. The manifest digest authenticates the exact image. The signed inner [OCI index](https://docs.docker.com/build/metadata/attestations/attestation-storage/) also binds the SPDX and provenance statements. The verifier checks sizes, hashes, subjects, Linux architecture, non-root user and revision. [Cosign verification](https://docs.sigstore.dev/cosign/verifying/verify/) checks the signer and issuer. Separate test logs and Trivy output belong to the workflow run and are outside those signatures.

## Review the results

- **Images and recovery** — Check `scan.json` for both Alpine and Node packages, an empty `blockers.tsv`, notices and image ID in `smoke.txt`, and both IDs in `rollback.txt`. Reproduce the [database, credential and migration drills](restore-drill.md). Containers bind only to their own loopback. The smoke test checks the server from inside the container.
- **Import Assistance** — Read `recovery.txt` from each platform. The [offline lab](beta-scenarios.md#isolated-lidarr-import) uses the application copied from the image with host Node, a real isolated Lidarr 3.1.6.5079, generated silence and a seeded submitted request. The amd64 job also checks both roles in Chromium. Require a hold at five of six tracks, a corrected preview that stays open, incomplete file evidence and then six verified files after restart.
- **Browser and security** — Use the [invitation walkthrough](beta-scenarios.md), [control map](beta-security.md) and Application checks. The simulated upstream permits failures, approval and low-risk retries without live writes. Review the actual CodeQL alerts and scanner reports as well as job outcomes. The first Debian runtime was blocked on [CVE-2026-146838](https://security-tracker.debian.org/tracker/CVE-2026-146838). The replacement uses a pinned musl runtime and the same high and critical gate.
- **Performance** — Review both `load.txt` reports. The image runs the assembled API and SQLite with synthetic upstream data, two CPUs, 1 GiB, ten users, 2,000 artists and 20,000 albums for ten minutes. Record p95 for every route, sample counts, peak RSS, cold discovery time and write reconciliation. The local command `node tools/performance.mts --quick` checks the harness only. The Chromium report includes 20 cold sign-in measurements.

## Publication hold

Record the exact evidence and decision in [#36](https://github.com/cryptnetworks/Lidseerr/issues/36). Apply the [release gates](security-verification.md#release-decision) even if CI passes. A signed test image alone conveys no release approval. Require separate evidence for real mobile browsers, Safari, zoom, keyboard and screen readers, manual accessibility findings, proxy and deployment controls, and remaining compatibility cases. Keep [publication](https://github.com/cryptnetworks/Lidseerr/issues/38) blocked while any required evidence or maintainer approval is missing.
