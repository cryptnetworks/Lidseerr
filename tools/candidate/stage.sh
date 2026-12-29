#!/usr/bin/env bash
# Stage only authenticated, byte-identical Linux candidates. No registry access.
set -euo pipefail
: "${REVISION:?}" "${PR_NUMBER:?}" "${RUNNER_TEMP:?}"
[[ $REVISION =~ ^[0-9a-f]{40}$ && $PR_NUMBER =~ ^[0-9]+$ ]]
test "$(git rev-parse HEAD)" = "$REVISION"
work="$RUNNER_TEMP/release"
src="$RUNNER_TEMP/input"
version="v$(node -p 'require("./package.json").version')"
[[ "$version" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]
cd "$RUNNER_TEMP"
curl --proto '=https' -fsSL --retry 3 https://github.com/regclient/regclient/releases/download/v0.12.1/regctl-linux-amd64 -o regctl
echo '8dce4cda2c628b0eda89665f7dbaf7fbbeeef0a9cd4b248a31d310ecad447fe6  regctl' | sha256sum -c -
curl --proto '=https' -fsSL --retry 3 https://github.com/sigstore/cosign/releases/download/v3.1.7/cosign-linux-amd64 -o cosign
echo '51c91de4d1a42872db0067b48518175e8cb08f6c1d53c21bdc8cb1c552f53afe  cosign' | sha256sum -c -
chmod 700 cosign regctl
cd "$GITHUB_WORKSPACE"
python3 -B -m tools.candidate.release "$src" "$REVISION" "$work"
cd "$work"
identity="https://github.com/cryptnetworks/Lidseerr/.github/workflows/beta.yml@refs/pull/$PR_NUMBER/merge"
for arch in amd64 arm64; do
  cand="$src/candidate-$REVISION-$arch"
  sig="$src/signatures-$REVISION-$arch"
  out="evidence/$arch"
  for name in manifest index; do
    ../cosign verify-blob --bundle "$sig/$name.sigstore.json" --certificate-identity "$identity" \
      --certificate-oidc-issuer https://token.actions.githubusercontent.com "$out/$name.json"
    cp "$sig/$name.sigstore.json" "$out/"
  done
  test "$(cat "$out/digest.txt")" = "$(../regctl image digest --platform "linux/$arch" "ocidir://$work/layout:$version")"
  jq -e '.Metadata.OS.Family=="alpine" and any(.Results[];.Type=="node-pkg") and
    all(.Results[].Vulnerabilities[]?;.Severity!="HIGH" and .Severity!="CRITICAL")' "$cand/scan.json" >/dev/null
  jq -e --arg id "$(cat "$out/config.txt")" '.imageId==$id and .event=="image_smoke_passed"' "$cand/smoke.txt" >/dev/null
  jq -e --arg id "$(cat "$out/config.txt")" '.candidate==$id and .submissions==0' "$cand/rollback.txt" >/dev/null
  grep -Fq "Compose lifecycle passed on linux/$arch" "$cand/compose.txt"
  grep -Fq "Lidseerr verified restart" "$cand/recovery.txt"
  cp "$cand"/{smoke,compose,rollback,recovery}.txt "$cand/scan.json" "$out/"
done
printf '%s\n' "$identity" > evidence/candidate-identity.txt
printf '%s\n' "$REVISION" > evidence/revision.txt
cp "$GITHUB_WORKSPACE"/{compose.yaml,LICENSE,public/THIRD_PARTY_NOTICES.md} assets/
# Exercise a complete platform-preserving registry copy locally before any push.
../regctl image copy "ocidir://$work/layout:$version" "ocidir://$work/check:$version"
test "$(../regctl image digest "ocidir://$work/check:$version")" = "$(cat assets/digest.txt)"
cat assets/digest.txt
