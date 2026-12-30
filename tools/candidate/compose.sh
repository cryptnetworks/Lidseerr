#!/usr/bin/env bash
# Test only an already-loaded native candidate on a disposable Docker runner.
set -euo pipefail
cd "$(dirname "$0")/../.."
if [[ $# != 1 || ! $1 =~ ^(lidseerr:smoke|ghcr\.io/cryptnetworks/lidseerr@sha256:[0-9a-f]{64})$ ]]; then
  echo 'Pass lidseerr:smoke or the pulled GHCR image pinned by digest.' >&2
  exit 2
fi
unset PUBLIC_ORIGIN LIDARR_URL LIDARR_SUBMISSION_URL PUBLIC_BACKDROPS DOCKER_DEFAULT_PLATFORM
unset COMPOSE_PROFILES COMPOSE_ENV_FILES
export COMPOSE_DISABLE_ENV_FILE=1 COMPOSE_FILE="$PWD/compose.yaml"
LIDSEERR_IMAGE=$(docker image inspect --format '{{.Id}}' "$1")
[[ $LIDSEERR_IMAGE =~ ^sha256:[0-9a-f]{64}$ ]]
platform=$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$LIDSEERR_IMAGE")
[[ $platform =~ ^linux/(amd64|arm64)$ && $platform == "$(docker version --format '{{.Server.Os}}/{{.Server.Arch}}')" ]]
COMPOSE_PROJECT_NAME="lidseerr-ci-$(python3 -I -c 'import secrets; print(secrets.token_hex(16))')"
export LIDSEERR_IMAGE COMPOSE_PROJECT_NAME
compose=(docker compose --env-file /dev/null --ansi never --progress quiet)
"${compose[@]}" config --quiet
peer=
cleanup() {
  if [[ -n $peer ]]; then
    docker rm --force "$peer" >/dev/null || echo 'Could not remove the test peer.' >&2
  fi
  "${compose[@]}" down --volumes --timeout 20
}
trap cleanup EXIT

# Exercise the unclaimed database guard on temporary storage. Leave the
# named volume empty for the real first-administrator command below.
"${compose[@]}" run --pull never --rm --no-deps -T -e LIDSEERR_DATA=/tmp/unclaimed lidseerr node --input-type=module - <<'NODE'
import { spawnSync } from 'node:child_process';
const run = (script) => spawnSync(process.execPath, [script], {encoding: 'utf8', timeout: 15000});
if (run('server/database.mts').status !== 0) throw Error('Fixture database initialization failed.');
const pending = run('server/server.mts');
if (pending.status !== 1 || !pending.stderr.includes('Create the first administrator locally before enabling container access.'))
  throw Error('Container did not refuse the pending database.');
NODE

# The first one-off run created this disposable project's private bridge.
# No host port, data volume, integration credentials or external image.
peer=$(docker create --pull=never --network "${COMPOSE_PROJECT_NAME}_default" \
  --network-alias lidarr --no-healthcheck --read-only --cap-drop=ALL \
  --security-opt=no-new-privileges "$LIDSEERR_IMAGE" node -e '
    require("node:http").createServer((req, res) => {
      if (req.method !== "GET" || req.url !== "/api/v1/system/status" ||
          req.headers.host !== "lidarr:8686" || req.headers["x-api-key"] !== "synthetic-compose-key")
        return res.writeHead(403).end();
      res.end(JSON.stringify({ fixture: "compose-lidarr" }));
    }).listen(8686, "0.0.0.0", () => console.log("ready"));
  ')
docker start "$peer" >/dev/null
deadline=$((SECONDS + 15))
until [[ $(docker logs "$peer") == ready ]]; do
  if (( SECONDS >= deadline )) || [[ $(docker inspect -f '{{.State.Running}}' "$peer") != true ]]; then
    echo 'The synthetic Lidarr peer did not start.' >&2
    exit 1
  fi
  sleep 0.1
done
"${compose[@]}" run --pull never --rm --no-deps -T lidseerr node --input-type=module - <<'NODE'
import assert from 'node:assert/strict';
import { connection } from './server/server.mts';
const read = connection('http://lidarr', 'synthetic-compose-key', true);
assert.deepEqual(await read('system/status'), { fixture: 'compose-lidarr' });
NODE
docker rm --force "$peer" >/dev/null
peer=

python3 -IB tools/candidate/terminal.py
printf 'Compose lifecycle passed on %s using %s\n' "$platform" "$LIDSEERR_IMAGE"
