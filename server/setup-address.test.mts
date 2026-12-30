import assert from 'node:assert/strict';
import test from 'node:test';
import type { Source } from '../shared/contracts.mts';
import {
  address,
  defaults,
  hostFields,
  splitAddress,
  sslFields,
} from '../web/setup-address.mts';

const services = [
  ['Lidarr', 'lidarr', '8686', '8686'],
  ['Plex', 'plex', '32400', '32400'],
  ['Jellyfin', 'jellyfin', '8096', '8920'],
  ['Navidrome', 'navidrome', '4533', '4533'],
] as const;

function formatted(name: Source, value: string, current = defaults(name)) {
  const parsed = splitAddress(name, value, current);
  return parsed && address(name, parsed);
}

test('each Docker name selects the service port for the pasted scheme or SSL toggle', () => {
  for (const [name, host, http, https] of services) {
    const initial = defaults(name);
    assert.deepEqual(splitAddress(name, host), {
      host,
      ssl: true,
      port: https,
      base: '',
    });
    const plain = splitAddress(name, 'http://' + host)!;
    assert.deepEqual(plain, { host, ssl: false, port: http, base: '' });
    assert.equal(address(name, plain), 'http://' + host + ':' + http);
    assert.equal(
      formatted(name, 'https://' + host + '/music/', plain),
      'https://' + host + ':' + https + '/music',
    );
    assert.deepEqual(sslFields(name, false, initial), {
      ssl: false,
      port: http,
    });
    assert.deepEqual(sslFields(name, true, plain), { ssl: true, port: https });
    const previous = splitAddress(name, 'http://192.168.1.1/')!;
    assert.equal(hostFields(name, host, previous).port, http);
    assert.equal(
      formatted(name, 'http://' + host, previous),
      'http://' + host + ':' + http,
    );
    assert.equal(
      formatted(name, 'https://' + host, previous),
      'https://' + host + ':' + https,
    );
  }
});

test('custom ports persist on paste and SSL changes unless the URL specifies a port', () => {
  for (const [name, host] of services) {
    const custom = { ...defaults(name), port: '8787', ssl: false };
    assert.equal(formatted(name, host, custom), 'http://' + host + ':8787');
    assert.equal(
      formatted(name, 'https://' + host + '/base', custom),
      'https://' + host + ':8787/base',
    );
    assert.deepEqual(sslFields(name, true, custom), {
      ssl: true,
      port: '8787',
    });
    for (const url of [
      'http://' + host + ':80',
      'https://' + host + ':443/prefix/Base-1',
      'http://' + host + ':8686',
      'https://' + host + ':65535/test',
    ]) {
      const value = formatted(name, url + '/', custom);
      assert.equal(value, url);
      assert.equal(formatted(name, value), url);
    }
  }
});

test('a service rejects other Docker names, case changes and alternate spellings', () => {
  for (const [name, own] of services) {
    const others = services
      .map(([, host]) => host)
      .filter((host) => host !== own);
    for (const host of [
      ...others,
      name,
      own.toUpperCase(),
      own + '.',
      own + '.local',
      own + '-1',
    ]) {
      assert.equal(splitAddress(name, 'http://' + host + ':8686/'), undefined);
      assert.equal(address(name, { ...defaults(name), host }), undefined);
    }
  }
});

test('standard IPv4 ports remain implicit', () => {
  for (const [name] of services) {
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

test('reject ambiguous hosts, unsafe URL components and invalid ports', () => {
  for (const [name, host] of services) {
    for (const input of [
      'localhost',
      '127.0.0.1',
      '172.32.0.1',
      '10.01.0.1',
      '10.0.0.256',
      '169.254.169.254',
      'http://user:pass@' + host,
      'http://' + host + '@192.168.1.1',
      'http://' + host + ':0',
      host + ':080',
      host + ':65536',
      'https://' + host + '/path?q=1',
      host + '/path#frag',
      host + '/../path',
      host + '/%2e%2e',
      host + '//other',
    ])
      assert.equal(formatted(name, input), undefined, input);
  }
});
