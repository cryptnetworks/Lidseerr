import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import { Readable } from 'node:stream';
import { test, type TestContext } from 'node:test';
import {
  dockerPeer,
  lidarrRequest,
  ServiceDnsError,
} from './service-request.mts';
import { connection } from './server.mts';
import { mediaLibrary } from './media.mts';
import { submissionWriter } from './submission-worker.mts';

const key = 'synthetic-lidarr-key';
function network(t: TestContext, alias = 'lidarr', servers = ['127.0.0.11']) {
  const state = {
    dns: servers,
    results: ['172.21.0.7'],
    failure: false,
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
      { family: 'IPv4', address: '9.9.9.9', internal: false },
    ],
  }));
  t.mock.method(dns, 'getServers', () => state.dns);
  t.mock.method(
    dns.Resolver.prototype,
    'resolve4',
    async function (this: dns.Resolver, host: string) {
      assert.equal(host, alias);
      assert.deepEqual(this.getServers(), servers);
      state.lookups++;
      if (state.failure) throw Error('raw DNS error for ' + host);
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
  state.dns = ['127.0.0.11', '192.168.1.1'];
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

test('a custom host can reach a routed LAN and fails closed on changed answers or unavailable DNS', async (t) => {
  const host = 'music-box';
  const { state, sent } = network(t, host, ['192.168.1.53']);
  const read = connection('http://' + host, key, true);
  state.results = ['10.1.2.3'];
  await read('system/status');
  assert.equal(sent[0].hostname, '10.1.2.3');
  assert.equal(sent[0].port, '8686');
  assert.equal(
    (sent[0].headers as http.OutgoingHttpHeaders).Host,
    host + ':8686',
  );
  for (const answers of [
    [],
    ['127.0.0.1'],
    ['169.254.169.254'],
    ['8.8.8.8'],
    ['::1'],
    ['172.21.0.2'],
    ['172.21.0.8', '192.168.0.9'],
    ['10.1.2.3', '8.8.8.8'],
  ]) {
    state.results = answers;
    await assert.rejects(read('system/status'), /Invalid private peer/);
  }
  state.failure = true;
  await assert.rejects(read('system/status'), (error) => {
    assert.ok(error instanceof ServiceDnsError);
    assert.match(error.hint('Lidarr'), /private IPv4.*HTTPS.*approve/);
    assert.ok(!error.message.includes(host));
    return true;
  });
  state.dns = [];
  await assert.rejects(read('system/status'), /DNS unavailable/);
  assert.equal(sent.length, 1);
});

test('aborting a pending service lookup cancels the resolver before sending credentials', async (t) => {
  const { sent } = network(t, 'home-server');
  const controller = new AbortController();
  t.mock.method(AbortSignal, 'timeout', () => controller.signal);
  let fail!: (error: Error) => void;
  t.mock.method(
    dns.Resolver.prototype,
    'resolve4',
    () =>
      new Promise<string[]>((_, reject) => {
        fail = reject;
      }),
  );
  const cancel = t.mock.method(dns.Resolver.prototype, 'cancel', () =>
    fail(Error('cancelled')),
  );
  const result = lidarrRequest(new URL('https://home-server/'), key, 5000, 100);
  controller.abort(new DOMException('timed out', 'TimeoutError'));
  await assert.rejects(result, { name: 'TimeoutError' });
  assert.equal(cancel.mock.callCount(), 1);
  assert.equal(sent.length, 0);
});

test('public approvals require the exact HTTPS domain before any DNS query or request', async (t) => {
  const host = 'media.example.org';
  const { state, sent } = network(t, host);
  for (const [url, approval] of [
    ['http://' + host, host],
    ['https://other.' + host, host],
    ['https://' + host, 'example.org'],
    ['https://' + host, '*.example.org'],
    ['https://lidarr', 'lidarr'],
    ['https://lidarr.local', 'lidarr.local'],
    ['https://192.168.1.10', '192.168.1.10'],
    ['https://8.8.8.8', '8.8.8.8'],
  ]) {
    await assert.rejects(
      lidarrRequest(new URL(url), key, 1000, 100, undefined, approval),
      /Invalid public service destination/,
    );
  }
  assert.equal(state.lookups, 0);
  assert.equal(sent.length, 0);
});

test('public HTTPS pins a validated address on each read and authorized write, rejecting rebinding, private, reserved, mixed or self answers', async (t) => {
  const host = 'music.example.org';
  const { state, sent } = network(t, host, ['10.0.0.53']);
  const base = 'https://' + host + ':8443/music/';
  const read = connection(base, key, false, undefined, host);
  const write = submissionWriter(base, key, false, base, host);
  assert.throws(() =>
    submissionWriter(base, key, false, base.replace(':8443', ''), host),
  );
  const submit = () => write('command', { name: 'AlbumSearch', albumIds: [7] });
  state.results = ['8.8.8.8', '1.1.1.1'];
  await assert.rejects(
    connection(base, key)('system/status'),
    /Invalid private peer/,
  );
  await read('system/status');
  state.results.reverse();
  await submit();
  assert.equal(state.lookups, 3);
  assert.deepEqual(
    sent.map((request) => [request.hostname, request.method, request.path]),
    [
      ['8.8.8.8', 'GET', '/music/api/v1/system/status'],
      ['1.1.1.1', 'POST', '/music/api/v1/command'],
    ],
  );
  for (const request of sent) {
    const headers = request.headers as http.OutgoingHttpHeaders;
    assert.equal(headers.Host, host + ':8443');
    assert.equal(headers['X-Api-Key'], key);
    assert.equal(request.servername, host);
    assert.equal(request.rejectUnauthorized, true);
    assert.equal(request.agent, false);
  }
  for (const answers of [
    [],
    ['::1'],
    ['10.0.1.2'],
    ['127.0.0.1'],
    ['100.64.0.1'],
    ['224.1.2.3'],
    ['8.8.8.8', '168.63.129.16'],
    ['8.8.8.8', '169.254.169.254'],
    ['192.168.0.1', '1.1.1.1'],
    ['1.1.1.1', '9.9.9.9'],
  ]) {
    state.results = answers;
    await assert.rejects(submit(), (error) => {
      assert.ok(error instanceof ServiceDnsError);
      assert.match(error.hint('Lidarr'), /approved.*HTTPS.*public IPv4/);
      return true;
    });
  }
  assert.equal(sent.length, 2);
  state.results = ['8.8.4.4'];
  state.code = 307;
  await assert.rejects(submit(), /Upstream unavailable/);
  assert.equal(sent.length, 3);
});

for (const [name, section] of [
  ['Plex', '3'],
  ['Jellyfin', 'a'.repeat(32)],
  ['Navidrome', 'account'],
] as const) {
  test(
    name +
      ' keeps private and approved public HTTPS domains separate on each artwork request',
    async (t) => {
      const host = name.toLowerCase() + '-music.example.org';
      const { state, sent } = network(t, host, ['10.1.0.53']);
      const base = 'https://' + host + '/music/';
      const local = mediaLibrary(name, base, key, section);
      const external = mediaLibrary(
        name,
        base,
        key,
        section,
        false,
        undefined,
        host,
      );
      state.body = 'art';
      state.results = ['192.168.1.11'];
      await local.image('3');
      await assert.rejects(external.image('3'), /Invalid public peer/);
      state.results = ['8.8.4.4'];
      await assert.rejects(local.image('3'), /Invalid private peer/);
      await external.image('3');
      assert.equal(state.lookups, 4);
      assert.deepEqual(
        sent.map((request) => request.hostname),
        ['192.168.1.11', '8.8.4.4'],
      );
      for (const request of sent) {
        assert.equal(Number(request.port), 443);
        assert.equal((request.headers as http.OutgoingHttpHeaders).Host, host);
        assert.equal(request.servername, host);
        assert.equal(request.rejectUnauthorized, true);
        assert.equal(request.agent, false);
      }
    },
  );
}
