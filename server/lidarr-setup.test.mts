import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { ApiError } from './auth.mts';
import { inspectLidarr } from './lidarr-setup.mts';
import { connection } from './server.mts';

const version = '3.1.6.5079';
const marker = 'private-fixture-value';
const fixture: Record<string, unknown> = {
  'system/status': { appName: 'Lidarr', version, appData: marker },
  rootfolder: [
    { id: 1, name: ' Music ', accessible: true, path: marker },
    { id: 2, name: 'Unavailable', accessible: false, path: marker },
  ],
  qualityprofile: [{ id: 1, name: 'MP3-320', items: [marker] }],
  metadataprofile: [{ id: 3, name: 'Studio + EP', token: marker }],
};
const failure = (code: number, message: RegExp) => (error: unknown) => {
  assert.ok(error instanceof ApiError);
  assert.equal(error.statusCode, code);
  assert.match(error.message, message);
  assert.ok(!error.message.includes(marker));
  assert.equal(error.cause, undefined);
  return true;
};

test('Lidarr setup returns only option labels, string IDs and version', async () => {
  const routes: string[] = [];
  const result = await inspectLidarr(async (route) => {
    routes.push(route);
    return fixture[route];
  });
  assert.deepEqual(routes, Object.keys(fixture));
  assert.deepEqual(result, {
    version,
    folders: [{ id: '1', name: 'Music' }],
    quality: [{ id: '1', name: 'MP3-320' }],
    metadata: [{ id: '3', name: 'Studio + EP' }],
  });
});

test('wrong application or incompatible version stops before reading settings', async () => {
  for (const status of [
    null,
    { version },
    { appName: 'Sonarr', version },
    { appName: 'Lidarr', version: '4.0.0.1' },
    { appName: 'Lidarr', version: version + marker },
  ]) {
    const calls: string[] = [];
    await assert.rejects(
      inspectLidarr(async (route) => {
        calls.push(route);
        return status;
      }),
      failure(409, /Lidarr 3\.x/),
    );
    assert.deepEqual(calls, ['system/status']);
  }
});

for (const status of [401, 302]) {
  test(
    status === 401
      ? 'bad Lidarr API key fails without leaking the response'
      : 'Lidarr setup refuses redirects without forwarding credentials',
    async (t) => {
      const paths: string[] = [];
      const upstream = createServer((req, res) => {
        paths.push(req.url!);
        res.writeHead(status, { Location: '/redirected' }).end(marker);
      });
      t.after(() => upstream.close());
      upstream.listen(0, '127.0.0.1');
      await once(upstream, 'listening');
      const bound = upstream.address();
      assert.ok(bound && typeof bound === 'object');
      const read = connection('http://127.0.0.1:' + bound.port + '/', marker);
      await assert.rejects(inspectLidarr(read), failure(502, /API key/));
      assert.deepEqual(paths, ['/api/v1/system/status']);
    },
  );
}

test('timeout is distinct from a malformed or unavailable settings response', async () => {
  for (const name of ['TimeoutError', 'AbortError']) {
    await assert.rejects(
      inspectLidarr(async (route) => {
        if (route === 'rootfolder') throw new DOMException(marker, name);
        return fixture[route];
      }),
      failure(504, /timed out/),
    );
  }
});

test('partial failures and malformed settings never expose upstream payloads', async () => {
  await assert.rejects(
    inspectLidarr(async (route) => {
      if (route === 'qualityprofile') throw new Error(marker);
      return fixture[route];
    }),
    failure(502, /connection/),
  );
  for (const rows of [
    null,
    {},
    [null],
    [{ id: 0, name: 'Any' }],
    [{ id: 1.5, name: 'Any' }],
    [{ id: '1', name: 'Any' }],
    [
      { id: 1, name: 'Any' },
      { id: 1, name: 'Another' },
    ],
    ...[
      ' ',
      '/' + marker,
      'C:\\' + marker,
      marker + '\nMusic',
      marker + '\u202e',
      'a'.repeat(129),
      'token=' + marker,
      'a'.repeat(32),
    ].map((name) => [{ id: 1, name }]),
  ]) {
    await assert.rejects(
      inspectLidarr(async (route) =>
        route === 'metadataprofile' ? rows : fixture[route],
      ),
      failure(502, /metadata profile/),
    );
  }
});

test('missing or inaccessible destinations and empty profile lists block setup', async () => {
  for (const key of ['qualityprofile', 'metadataprofile', 'rootfolder']) {
    await assert.rejects(
      inspectLidarr(async (route) => (route === key ? [] : fixture[route])),
      failure(409, /profile|folder/),
    );
  }
  for (const accessible of [false, undefined, 'true']) {
    await assert.rejects(
      inspectLidarr(async (route) =>
        route === 'rootfolder'
          ? [{ id: 1, name: 'Root', accessible }]
          : fixture[route],
      ),
      failure(409, /accessible/),
    );
  }
});
