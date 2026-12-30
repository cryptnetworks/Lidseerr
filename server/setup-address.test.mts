import assert from 'node:assert/strict';
import test from 'node:test';
import type { Source } from '../shared/contracts.mts';
import {
  address,
  defaults,
  hostFields,
  splitAddress,
} from '../web/setup-address.mts';

function formatted(name: Source, value: string, current = defaults(name)) {
  const parsed = splitAddress(name, value, current);
  return parsed && address(name, parsed);
}

test('Lidarr accepts the exact Docker name and retains the selected application port', () => {
  const initial = defaults('Lidarr');
  assert.deepEqual(splitAddress('Lidarr', 'lidarr'), {
    ...initial,
    host: 'lidarr',
  });
  assert.equal(formatted('Lidarr', 'http://lidarr'), 'http://lidarr:8686');
  assert.equal(
    formatted('Lidarr', 'https://lidarr/music/'),
    'https://lidarr:8686/music',
  );
  const custom = { ...initial, port: '8787', ssl: false };
  assert.equal(formatted('Lidarr', 'lidarr', custom), 'http://lidarr:8787');
  assert.equal(
    formatted('Lidarr', 'http://lidarr/base', custom),
    'http://lidarr:8787/base',
  );
  const previous = splitAddress('Lidarr', 'http://192.168.1.1/')!;
  assert.equal(hostFields('Lidarr', 'lidarr', previous).port, '8686');
  assert.equal(
    formatted('Lidarr', 'http://lidarr', previous),
    'http://lidarr:8686',
  );
});

test('saved Docker URLs round-trip explicit ports, TLS and base paths', () => {
  for (const url of [
    'http://lidarr:80',
    'https://lidarr:443/prefix/Base-1',
    'http://lidarr:8686',
    'https://lidarr:65535/test',
  ]) {
    const value = formatted('Lidarr', url + '/');
    assert.equal(value, url);
    assert.equal(formatted('Lidarr', value), url);
  }
});

test('other providers stay IPv4-only and standard IPv4 ports remain implicit', () => {
  for (const name of ['Plex', 'Jellyfin', 'Navidrome'] as const) {
    assert.equal(splitAddress(name, 'http://lidarr:8686/'), undefined);
    assert.equal(
      address(name, { ...defaults(name), host: 'lidarr' }),
      undefined,
    );
  }
  for (const name of ['Lidarr', 'Plex', 'Jellyfin', 'Navidrome'] as const) {
    assert.equal(formatted(name, 'http://10.0.0.8:80/'), 'http://10.0.0.8');
    assert.equal(
      formatted(name, 'https://172.16.0.5/base/'),
      'https://172.16.0.5/base',
    );
    assert.equal(formatted(name, '192.168.1.5:443'), 'https://192.168.1.5');
    assert.equal(
      formatted(name, '192.168.1.5'),
      'https://192.168.1.5:' + defaults(name).port,
    );
  }
});

test('disallow aliases, ambiguous hosts, unsafe URL components and invalid ports', () => {
  for (const input of [
    'Lidarr',
    'localhost',
    'lidarr.local',
    'lidarr.',
    'lidarr-1',
    'lidarr.example.com',
    '127.0.0.1',
    '172.32.0.1',
    '10.01.0.1',
    '10.0.0.256',
    '169.254.169.254',
    'http://LIDARR',
    'http://user:pass@lidarr',
    'http://lidarr@192.168.1.1',
    'http://lidarr:0',
    'lidarr:080',
    'lidarr:65536',
    'https://lidarr/path?q=1',
    'lidarr/path#frag',
    'lidarr/../path',
    'lidarr/%2e%2e',
    'lidarr//other',
  ])
    assert.equal(formatted('Lidarr', input), undefined, input);
});
