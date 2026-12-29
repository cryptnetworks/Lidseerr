#!/usr/bin/env bash
# This is invoked only after checks succeed on an explicit version tag.
set -euo pipefail
: "${GITHUB_REF_NAME:?}" "${REGISTRY_TOKEN:?}" "${GITHUB_ACTOR:?}"
image=ghcr.io/cryptnetworks/lidseerr
version="v$(node -p 'require("./package.json").version')"
test "$GITHUB_REF_NAME" = "$version"
test "$GITHUB_REPOSITORY" = cryptnetworks/Lidseerr
cd "$RUNNER_TEMP/release"
digest=$(cat assets/digest.txt)
[[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]]
identity="https://github.com/cryptnetworks/Lidseerr/.github/workflows/checks.yml@refs/tags/$version"
issuer=https://token.actions.githubusercontent.com
for arch in amd64 arm64; do
  load="../input/load-$REVISION-$arch/load.txt"
  jq -e '.passed and (.quick|not) and .elapsedMs>=600000 and .errors==0 and .lostWrites==0 and .duplicateActive==0' "$load" >/dev/null
  cp "$load" "evidence/$arch/"
done
for engine in chromium firefox webkit; do
  cp "../input/browser-$REVISION-$engine/browser.txt" "evidence/$engine.txt"
done
zip -q -r assets/evidence.zip evidence
(
  cd assets
  sha256sum ./* > ../SHA256SUMS
  mv ../SHA256SUMS .
  ../../cosign sign-blob --yes --bundle SHA256SUMS.sigstore.json SHA256SUMS
  ../../cosign verify-blob --bundle SHA256SUMS.sigstore.json --certificate-identity "$identity" --certificate-oidc-issuer "$issuer" SHA256SUMS
)
export DOCKER_CONFIG="$RUNNER_TEMP/registry"
mkdir -m 700 "$DOCKER_CONFIG"
trap 'docker logout ghcr.io >/dev/null 2>&1 || true' EXIT
printf '%s' "$REGISTRY_TOKEN" | docker login ghcr.io --username "$GITHUB_ACTOR" --password-stdin
unset REGISTRY_TOKEN
# A retry may reuse identical content. Never replace a conflicting version.
if existing=$(../regctl image digest "$image:$version" 2>registry-check.log); then
  test "$existing" = "$digest"
else
  grep -Eiq 'not found|manifest unknown|name unknown|404' registry-check.log || { cat registry-check.log; exit 1; }
  ../regctl image copy "ocidir://$PWD/layout:$version" "$image:$version"
fi
test "$(../regctl image digest "$image:$version")" = "$digest"
../cosign sign --yes "$image@$digest"
../cosign verify --certificate-identity "$identity" --certificate-oidc-issuer "$issuer" "$image@$digest" >/dev/null
for arch in amd64 arm64; do
  expected=$(cat "evidence/$arch/digest.txt")
  test "$(../regctl image digest --platform "linux/$arch" "$image:$version")" = "$expected"
  echo "$arch=$(cat "evidence/$arch/config.txt")" >> "$GITHUB_OUTPUT"
done
echo "digest=$digest" >> "$GITHUB_OUTPUT"
echo "Published $image@$digest" >> "$GITHUB_STEP_SUMMARY"
