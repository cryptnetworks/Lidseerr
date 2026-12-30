# Verify Lidseerr v0.2.0

The Linux arm64 and amd64 images share a single versioned tag in GitHub Container Registry. Use the digest from the [published release](https://github.com/cryptnetworks/Lidseerr/releases/tag/v0.2.0). The tag selects the native image automatically. An index digest identifies the whole release. Each platform also has its own manifest digest and Docker image ID.

## Verify before installing

Use GitHub CLI, Cosign 3, Docker, jq and sha256sum on a trusted machine. Set `expected` to the full `sha256:…` index digest in the release notes. Download into a clean directory. If any command fails, stop.

```sh
set -eu
: "${expected:?set the published OCI index digest}"
mkdir lidseerr-v0.2.0
cd lidseerr-v0.2.0
gh release download v0.2.0 --repo cryptnetworks/Lidseerr
identity='https://github.com/cryptnetworks/Lidseerr/.github/workflows/checks.yml@refs/tags/v0.2.0'
issuer='https://token.actions.githubusercontent.com'
cosign verify-blob --bundle SHA256SUMS.sigstore.json \
  --certificate-identity "$identity" --certificate-oidc-issuer "$issuer" SHA256SUMS
sha256sum -c SHA256SUMS
test "$(cat digest.txt)" = "$expected"
test "sha256:$(sha256sum index.json | cut -d' ' -f1)" = "$expected"
image="ghcr.io/cryptnetworks/lidseerr@$expected"
cosign verify --certificate-identity "$identity" --certificate-oidc-issuer "$issuer" "$image"
docker pull "$image"
export LIDSEERR_IMAGE="$image"
docker compose config --images
```

The displayed image must match the verified digest. Preserve the `LIDSEERR_IMAGE` setting in the installation directory’s private `.env` to keep using that digest. Continue with [first-run setup](installation.md#fresh-installation). [Cosign verification](https://docs.sigstore.dev/cosign/verifying/verify/) checks the specific GitHub Actions workflow and tag. A checksum by itself cannot identify who signed the release.

## Check the platform and build record

After verification, unpack `evidence.zip`. Select your platform in the following commands. Matching the release image ID confirms Docker loaded the expected configuration. The SPDX and SLSA files are in-toto statements, each bound to the platform's image manifest.

```sh
unzip -q evidence.zip
arch=arm64  # or amd64
manifest=$(cat "evidence/$arch/digest.txt")
test "$manifest" = "$(jq -er --arg a "$arch" '.manifests[] | select(.platform.os=="linux" and .platform.architecture==$a) | .digest' index.json)"
test "$(docker image inspect -f '{{.Id}}' "$image")" = "$(cat "evidence/$arch/config.txt")"
for name in sbom provenance; do
  jq -e --arg d "${manifest#sha256:}" 'any(.subject[]; .digest.sha256==$d)' "evidence/$arch/$name.json" >/dev/null
done
cat evidence/revision.txt
```

Confirm the revision against the release notes. The evidence also contains the platform-specific build signatures, Trivy reports and sanitized results for Compose, import recovery, storage recovery, browsers and load. For the build signatures, use the [beta verification procedure](beta-verification.md) with the independently confirmed release PR number.

## Offline transfer

The release includes `lidseerr-v0.2.0-linux-arm64.tar` and `lidseerr-v0.2.0-linux-amd64.tar`. Verify the full release on a connected host, then transfer the signed checksums, matching evidence and native archive over a trusted channel. Recheck the archive checksum after transfer.

```sh
arch=amd64  # or arm64
docker load -i "lidseerr-v0.2.0-linux-$arch.tar"
export LIDSEERR_IMAGE="lidseerr:v0.2.0-$arch"
test "$(docker image inspect -f '{{.Id}}' "$LIDSEERR_IMAGE")" = "$(cat "evidence/$arch/config.txt")"
```

Keep the override when running Compose. Skip the pull step when using this local image. No credentials, database or library contents are bundled.
