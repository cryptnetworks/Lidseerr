import assert from 'node:assert/strict';
import test from 'node:test';
import type { Source } from '../shared/contracts.mts';
import {
  publicServiceHost,
  serviceHostname,
} from '../shared/service-address.mts';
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

test('custom names use application ports and full domain URLs select web ports', () => {
  for (const [name, own, http, https] of services) {
    const previous = splitAddress(name, 'https://proxy.home.arpa/')!;
    assert.equal(formatted(name, name), 'https://' + own + ':' + https);
    assert.equal(
      formatted(name, 'HTTP://Music-1', previous),
      'http://music-1:' + http,
    );
    assert.equal(formatted(name, 'Music-1'), 'https://music-1:' + https);
    assert.equal(
      formatted(name, 'https://Music-1:443/'),
      'https://music-1:443',
    );
    const fqdn = own + '.home.arpa';
    const custom = { ...defaults(name), port: '9876' };
    assert.equal(formatted(name, fqdn, custom), 'https://' + fqdn + ':9876');
    assert.equal(formatted(name, 'Music-1', custom), 'https://music-1:9876');
    assert.equal(formatted(name, 'https://' + fqdn, custom), 'https://' + fqdn);
    assert.equal(
      formatted(name, 'http://' + fqdn + '/music'),
      'http://' + fqdn + '/music',
    );
    const url = 'https://' + fqdn + ':8443/Music-1';
    assert.equal(
      formatted(name, 'https://' + fqdn.toUpperCase() + ':8443/Music-1/'),
      url,
    );
    assert.equal(formatted(name, url), url);
    assert.equal(
      address(name, { ...custom, host: fqdn.toUpperCase() }),
      'https://' + fqdn + ':9876',
    );
  }
});

test('a service rejects other providers’ reserved Docker names, even in mixed case', () => {
  for (const [name, own] of services) {
    const others = services
      .map(([, host]) => host)
      .filter((host) => host !== own);
    for (const host of [
      ...others,
      ...others.map((value) => value.toUpperCase()),
    ]) {
      assert.equal(splitAddress(name, 'http://' + host + ':8686/'), undefined);
      assert.equal(address(name, { ...defaults(name), host }), undefined);
    }
  }
});

test('only canonical DNS labels can be used as names, with no alternate IP literals', () => {
  const label = 'm'.repeat(63);
  const longest = [label, label, label, label.slice(2)].join('.');
  assert.equal(serviceHostname('Plex', longest), longest);
  assert.equal(serviceHostname('Plex', '10.0.0.1'), undefined);
  for (const raw of [
    '',
    'naïve',
    'K',
    'media_local',
    'server.',
    '.server',
    'server..lan',
    'my.localhost',
    'LOCALHOST',
    '-a.local',
    'a-.local',
    'a.-local',
    'a.local-',
    label + 's.home',
    longest + 's',
    'xn--a',
    'music\n',
    'name\rhost',
    'na\tme',
    '2130706433',
    '0x7f000001',
    '127.0x1',
    '127.1',
    '1.2.3',
    '10.0.010',
    'test.0001',
    'server.0X',
    '[::1]',
    'music%2Elocal',
    'media@host',
    'server\\host',
    'host?secret',
    'host#path',
  ]) {
    assert.equal(serviceHostname('Plex', raw), undefined, raw);
    assert.equal(splitAddress('Plex', 'https://' + raw), undefined, raw);
    assert.equal(
      address('Plex', { ...defaults('Plex'), host: raw }),
      undefined,
      raw,
    );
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

test('public approval applies only to a valid full domain name', () => {
  for (const [name, own] of services) {
    assert.equal(
      publicServiceHost(name, own + '.Music-1.Example.COM'),
      own + '.music-1.example.com',
    );
    for (const host of [
      own,
      'media-box',
      '10.1.2.3',
      '8.8.8.8',
      '127.1',
      'localHost',
      'media.localhost',
      'media.internal',
      'media.Local',
      'media.lan',
      'media.home',
      'media.home.arpa',
      'media.onion',
      'media.invalid',
      '*.example.com',
      'example.com:443',
      'http://example.com',
      'example.com.',
    ])
      assert.equal(publicServiceHost(name, host), undefined, host);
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
