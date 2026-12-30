import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import { Readable } from 'node:stream';
import { test, type TestContext } from 'node:test';
import { dockerPeer, lidarrRequest } from './service-request.mts';
import { connection } from './server.mts';
import { mediaLibrary } from './media.mts';
import { submissionWriter } from './submission-worker.mts';

const key = 'synthetic-lidarr-key';
function network(t: TestContext, alias = 'lidarr') {
  const state = {
    dns: ['127.0.0.11'],
    results: ['172.21.0.7'],
    lookups: 0,
    code: 200,
    body: '{"appName":"Lidarr"}',
  };
  t.mock.method(os, 'networkInterfaces', () => ({
    eth0: [
      {
        family: 'IPv4',
        address: '172.21.0.2',
        cidr: '172.21.0.2/16',
        internal: false,
      },
    ],
  }));
  t.mock.method(dns, 'getServers', () => state.dns);
  t.mock.method(
    dns.Resolver.prototype,
    'resolve4',
    async function (this: dns.Resolver, host: string) {
      assert.equal(host, alias);
      assert.deepEqual(this.getServers(), ['127.0.0.11']);
      state.lookups++;
      return state.results;
    },
  );
  const sent: (https.RequestOptions & { body?: string })[] = [];
  for (const transport of [http, https]) {
    t.mock.method(
      transport,
      'request',
      (options: https.RequestOptions, done: (res: unknown) => void) => {
        const req = new EventEmitter();
        return Object.assign(req, {
          end(body?: string) {
            sent.push({ ...options, body });
            const stream = Readable.from([Buffer.from(state.body)]);
            done(
              Object.assign(stream, {
                statusCode: state.code,
                headers: {
                  location: 'http://example.invalid/',
                  'content-type': 'application/json',
                },
              }),
            );
          },
        });
      },
    );
  }
  t.mock.method(globalThis, 'fetch', () =>
    assert.fail('Unexpected second resolver'),
  );
  return { state, sent };
}

test('Docker lookups reject unavailable, ambiguous, self and off-network answers before sending a key', async (t) => {
  const { state, sent } = network(t);
  const read = connection('http://lidarr', key, true);
  state.dns = ['192.168.1.1'];
  await assert.rejects(read('system/status'), /Docker DNS/);
  assert.equal(state.lookups, 0);
  state.dns = ['127.0.0.11'];
  for (const answers of [
    [],
    ['::1'],
    ['localhost'],
    ['127.0.0.1'],
    ['169.254.169.254'],
    ['0.0.0.0'],
    ['8.8.8.8'],
    ['172.21.0.2'],
    ['10.1.2.3'],
    ['172.22.0.1'],
    ['172.21.0.7', '8.8.8.8'],
    ['172.21.0.7', '172.21.0.8'],
  ]) {
    state.results = answers;
    await assert.rejects(read('system/status'), /Invalid Docker peer/);
  }
  await assert.rejects(dockerPeer('Lidarr', AbortSignal.abort()), {
    name: 'AbortError',
  });
  assert.deepEqual(sent, []);
});

test('each operation pins its own address and preserves Host, TLS identity, path and write approval', async (t) => {
  const { state, sent } = network(t);
  const read = connection('http://lidarr', key, true);
  assert.deepEqual(await read('system/status'), { appName: 'Lidarr' });
  state.results = ['172.21.1.8'];
  await read('album', { artistId: '1' });
  await connection('https://lidarr:443/music/', key)('rootfolder');
  assert.throws(() =>
    submissionWriter('http://lidarr:80/', key, true, 'http://lidarr'),
  );
  assert.throws(() =>
    submissionWriter('http://lidarr:8686/', key, true, 'http://lidarr/other'),
  );
  const write = submissionWriter(
    'http://lidarr:8686/',
    key,
    true,
    'http://lidarr',
  );
  await write('command', { name: 'AlbumSearch', albumIds: [3] });
  assert.equal(state.lookups, 4);
  assert.deepEqual(
    sent.map((r) => [
      r.hostname,
      Number(r.port),
      r.method,
      r.path,
      (r.headers as http.OutgoingHttpHeaders).Host,
    ]),
    [
      ['172.21.0.7', 8686, 'GET', '/api/v1/system/status', 'lidarr:8686'],
      ['172.21.1.8', 8686, 'GET', '/api/v1/album?artistId=1', 'lidarr:8686'],
      ['172.21.1.8', 443, 'GET', '/music/api/v1/rootfolder', 'lidarr'],
      ['172.21.1.8', 8686, 'POST', '/api/v1/command', 'lidarr:8686'],
    ],
  );
  assert.equal(sent[2].servername, 'lidarr');
  assert.notEqual(sent[2].rejectUnauthorized, false);
  for (const request of sent) {
    assert.equal(request.agent, false);
    assert.equal(
      (request.headers as http.OutgoingHttpHeaders)['X-Api-Key'],
      key,
    );
    assert.ok(!request.path?.includes(key));
  }
  assert.deepEqual(JSON.parse(sent[3].body!), {
    name: 'AlbumSearch',
    albumIds: [3],
  });
});

test('Docker requests fail closed on redirects, non-success statuses and overlong bodies', async (t) => {
  const { state, sent } = network(t);
  const url = new URL('http://lidarr:8686/api/v1/system/status');
  for (const code of [302, 401, 500]) {
    state.code = code;
    await assert.rejects(
      lidarrRequest(url, key, 1000, 200),
      /Upstream unavailable/,
    );
  }
  state.code = 200;
  await assert.rejects(lidarrRequest(url, key, 1000, 2), /size limit/);
  assert.equal(sent.length, 4);
});

for (const [name, alias, section, port, path] of [
  ['Plex', 'plex', '3', 32400, 'library/metadata/7/thumb'],
  [
    'Jellyfin',
    'jellyfin',
    'a'.repeat(32),
    8920,
    'Items/7/Images/Primary?maxWidth=400',
  ],
  ['Navidrome', 'navidrome', 'account', 4533, 'rest/getCoverArt'],
] as const) {
  test(
    name +
      ' artwork uses the approved Docker peer and TLS name for each request',
    async (t) => {
      const { state, sent } = network(t, alias);
      const token = 'synthetic-' + alias + '-key';
      const library = mediaLibrary(
        name,
        'https://' + alias + '/music',
        token,
        section,
      );
      state.results = ['192.168.99.8'];
      await assert.rejects(library.image('7'), /Invalid Docker peer/);
      assert.equal(sent.length, 0);
      state.results = ['172.21.0.8'];
      state.body = 'art';
      assert.equal((await library.image('7')).toString(), state.body);
      state.results = ['172.21.0.9'];
      state.code = 302;
      await assert.rejects(library.image('7'), /Upstream unavailable/);
      assert.deepEqual(
        sent.map((r) => r.hostname),
        ['172.21.0.8', '172.21.0.9'],
      );
      for (const req of sent) {
        const headers = req.headers as http.OutgoingHttpHeaders;
        assert.equal(headers.Host, alias + ':' + port);
        assert.equal(req.path, '/music/' + path);
        assert.equal(req.servername, alias);
        assert.notEqual(req.rejectUnauthorized, false);
        assert.equal(req.agent, false);
        if (name === 'Plex') assert.equal(headers['X-Plex-Token'], token);
        if (name === 'Jellyfin')
          assert.ok(
            headers.Authorization?.toString().includes('Token="' + token + '"'),
          );
        if (name === 'Navidrome') {
          assert.equal(req.method, 'POST');
          assert.equal(new URLSearchParams(req.body).get('apiKey'), token);
          assert.ok(!JSON.stringify(headers).includes(token));
        }
      }
    },
  );
}
