#!/usr/bin/env bash
# Test only an already-loaded native candidate on a disposable Docker runner.
set -euo pipefail
cd "$(dirname "$0")/../.."
if [[ $# != 1 || ! $1 =~ ^(lidseerr:smoke|ghcr\.io/cryptnetworks/lidseerr@sha256:[0-9a-f]{64})$ ]]; then
  echo 'Pass lidseerr:smoke or the pulled GHCR image pinned by digest.' >&2
  exit 2
fi
unset PUBLIC_ORIGIN LIDARR_URL LIDARR_PUBLIC_HTTPS_HOST LIDARR_SUBMISSION_URL PUBLIC_BACKDROPS DOCKER_DEFAULT_PLATFORM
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
fixture=$(cat <<'NODE'
import { createServer } from 'node:http';
import { text } from 'node:stream/consumers';

function serve(name, port, respond) {
  return new Promise((ready) => {
    createServer(async (req, res) => {
      const body = req.headers.host === name + ':' + port && await respond(req);
      if (!body) return res.writeHead(403).end();
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    }).listen(port, '0.0.0.0', ready);
  });
}
await Promise.all([
  serve('lidarr', 8686, ({ method, url, headers }) => {
    if (method === 'GET' && url === '/api/v1/system/status' && headers['x-api-key'] === 'synthetic-compose-key')
      return { fixture: 'compose-lidarr' };
  }),
  serve('plex', 32400, ({ method, url, headers }) => {
    if (method !== 'GET' || headers['x-plex-token'] !== 'synthetic-plex-key') return;
    if (url === '/identity') return { MediaContainer: { machineIdentifier: 'fixture', version: '1.42.1' } };
    if (url === '/library/sections')
      return { MediaContainer: { Directory: [{ type: 'artist', key: '7', title: 'Music' }] } };
  }),
  serve('jellyfin', 8096, ({ method, url, headers }) => {
    if (method !== 'GET' || !/^MediaBrowser .*, Token="synthetic-jellyfin-key"$/.test(headers.authorization)) return;
    if (url === '/System/Info/Public') return { ProductName: 'Jellyfin', Id: 'fixture', Version: '10.11.0' };
    if (url === '/Library/MediaFolders')
      return { Items: [{ CollectionType: 'music', Id: 'a'.repeat(32), Name: 'Music' }] };
  }),
  serve('navidrome', 4533, async (req) => {
    if (req.method !== 'POST' || req.url !== '/rest/getMusicFolders' ||
        !req.headers['content-type']?.startsWith('application/x-www-form-urlencoded')) return;
    const params = new URLSearchParams(await text(req));
    if (params.get('apiKey') !== 'synthetic-navidrome-key' || params.get('f') !== 'json') return;
    return { 'subsonic-response': {
      status: 'ok', type: 'navidrome', serverVersion: '0.58.0', musicFolders: { musicFolder: [{ id: 1 }] },
    } };
  }),
]);
console.log('ready');
NODE
)
peer=$(docker create --pull=never --network "${COMPOSE_PROJECT_NAME}_default" \
  --network-alias lidarr --network-alias plex --network-alias jellyfin --network-alias navidrome \
  --no-healthcheck --read-only --cap-drop=ALL --security-opt=no-new-privileges \
  "$LIDSEERR_IMAGE" node --input-type=module -e "$fixture")
docker start "$peer" >/dev/null
deadline=$((SECONDS + 15))
until [[ $(docker logs "$peer") == ready ]]; do
  if (( SECONDS >= deadline )) || [[ $(docker inspect -f '{{.State.Running}}' "$peer") != true ]]; then
    echo 'The synthetic music services did not start.' >&2
    exit 1
  fi
  sleep 0.1
done
"${compose[@]}" run --pull never --rm --no-deps -T lidseerr node --input-type=module - <<'NODE'
import assert from 'node:assert/strict';
import { connection } from './server/server.mts';
import { candidate } from './server/media.mts';
const read = connection('http://lidarr', 'synthetic-compose-key', true);
assert.deepEqual(await read('system/status'), { fixture: 'compose-lidarr' });
for (const [name, address, key, id] of [
  ['Plex', 'http://plex', 'synthetic-plex-key', '7'],
  ['Jellyfin', 'http://jellyfin', 'synthetic-jellyfin-key', 'a'.repeat(32)],
  ['Navidrome', 'http://navidrome', 'synthetic-navidrome-key', 'account'],
]) {
  const { libraries } = await candidate(name, address, key, '', true).inspect();
  assert.deepEqual(libraries.map((library) => library.id), [id], name);
}
NODE
docker rm --force "$peer" >/dev/null
peer=

python3 -IB tools/candidate/terminal.py
printf 'Compose lifecycle passed on %s using %s\n' "$platform" "$LIDSEERR_IMAGE"
