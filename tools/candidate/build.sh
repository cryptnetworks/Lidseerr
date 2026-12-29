#!/usr/bin/env bash
# Run only on a disposable native Linux CI worker. No registry login or push.
set -euo pipefail
case "$ARCH/$(uname -m)" in
  amd64/x86_64) buildx=903090816da68f8bc1a2ff5346dd163a5adacfce4548d003c75df42cd47a9bf4 ;;
  arm64/aarch64) buildx=05c88e0f9152825e609a1cdb391faf14d5f94d23d071eaecb87bae69d98da8b8 ;;
  *) exit 1 ;;
esac
test "$(git rev-parse HEAD)" = "$REVISION"
mkdir -p "$HOME/.docker/cli-plugins" "$RUNNER_TEMP/candidate"
plugin="$HOME/.docker/cli-plugins/docker-buildx"
curl --proto '=https' -fsSL --retry 3 "https://github.com/docker/buildx/releases/download/v0.39.1/buildx-v0.39.1.linux-$ARCH" -o "$plugin"
echo "$buildx  $plugin" | sha256sum -c -
chmod 755 "$plugin"
docker buildx create --use --driver docker-container --driver-opt image=moby/buildkit@sha256:806a47f64ca083ba5729962932a9a5221cce2caf09948e20e671161835091f0c
export BUILDX_GIT_INFO=true
out="$RUNNER_TEMP/candidate"
docker buildx build --platform "linux/$ARCH" --tag lidseerr:smoke \
  --label "org.opencontainers.image.revision=$REVISION" \
  --label "org.opencontainers.image.version=$(node -p 'require("./package.json").version')" \
  --attest type=provenance,mode=max \
  --attest type=sbom,generator=docker/buildkit-syft-scanner@sha256:a190379321cf51fba8c284a1834555b55e7bf58d577d574db23370461defc430 \
  --output "type=oci,dest=$out/candidate.tar,compression=gzip" .
python3 tools/candidate/oci.py "$out/candidate.tar" "$ARCH" "$REVISION" "$out"
docker load -i "$RUNNER_TEMP/runtime.tar"
test "$(docker image inspect --format '{{.Id}}' lidseerr:smoke)" = "$(cat "$out/config.txt")"
echo "### linux/$ARCH — $REVISION" >> "$GITHUB_STEP_SUMMARY"
cat "$out/digest.txt" >> "$GITHUB_STEP_SUMMARY"
