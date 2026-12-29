#!/usr/bin/env bash
# Run the shipped server with a disposable native Lidarr and generated silence.
set -euo pipefail
case "$ARCH" in
  amd64) platform=x64; digest=fed16c58f5de797be955e830a3a93994f020c1d8d60f5a6cb061d7647d45b8bc ;;
  arm64) platform=arm64; digest=52cbf5468cc3ee11149891e5a43333ebfd62591989a3226795067736bf93fb97 ;;
  *) exit 1 ;;
esac
lab=$(mktemp -d "$RUNNER_TEMP/lab.XXXXXX")
curl --proto '=https' -fsSL --retry 3 "https://github.com/Lidarr/Lidarr/releases/download/v3.1.6.5079/Lidarr.master.3.1.6.5079.linux-core-$platform.tar.gz" -o "$lab/lidarr.tgz"
echo "$digest  $lab/lidarr.tgz" | sha256sum -c -
tar -xzf "$lab/lidarr.tgz" -C "$lab"
id=$(docker create --network none lidseerr:smoke)
trap 'docker rm "$id" >/dev/null' EXIT
docker cp "$id:/app" "$lab/app"
cp probes/lidarr/{lab.py,editions.py,delivery.mts,probe.mts} "$lab/app/probes/lidarr/"
dashboard=0
if [[ "$ARCH" = amd64 ]]; then
  cp probes/lidarr/dashboard.mts "$lab/app/probes/lidarr/"
  mkdir "$lab/node_modules"
  ln -s "$PWD/node_modules/playwright" "$lab/node_modules/playwright"
  dashboard=1
fi
cd "$lab/app"
# Enable only loopback inside a new network namespace. Drop privileges before running any fixture.
sudo unshare --net -- /bin/sh -ec '
  ip link set lo up
  exec setpriv --reuid="$1" --regid="$2" --clear-groups --no-new-privs \
    env -i PATH="$3" HOME="$4" PLAYWRIGHT_BROWSERS_PATH="$5" LIDSEERR_BETA_BROWSER="$6" python3 probes/lidarr/editions.py --delivery "$4/Lidarr/Lidarr"
' sh "$(id -u)" "$(id -g)" "$PATH" "$lab" "$RUNNER_TEMP/browsers" "$dashboard" | tee "$RUNNER_TEMP/candidate/recovery.txt"
