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
cleanup() {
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

python3 -IB tools/candidate/terminal.py
printf 'Compose lifecycle passed on %s using %s\n' "$platform" "$LIDSEERR_IMAGE"
