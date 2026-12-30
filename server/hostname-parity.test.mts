import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import type { Music, Shelf } from '../shared/contracts.mts';
import { runtimeIntegrations } from './credentials.mts';
import { digest, migrate } from './database.mts';
import { application, connection } from './server.mts';

const origin = 'http://127.0.0.1:5056';
const key = 'synthetic-opaque-library-credential';
const art = Buffer.from([255, 216, 255, 0, 255, 217]);
const version = '3.1.6.5079';
const section = {
  Lidarr: '',
  Plex: '7',
  Jellyfin: 'a'.repeat(32),
  Navidrome: 'account',
};
const reads = {
  Lidarr: ['api/v1/artist', 'api/v1/mediacover/artist/8/fanart.jpg'],
  Plex: ['library/sections/7/all', 'library/metadata/8/thumb'],
  Jellyfin: ['Items', 'Items/8/Images/Primary'],
  Navidrome: ['rest/getAlbumList2', 'rest/getCoverArt'],
};
const replies: Record<string, unknown> = {
  'api/v1/system/status': { appName: 'Lidarr', version },
  'api/v1/rootfolder': [{ id: 1, name: 'Music', accessible: true }],
  'api/v1/qualityprofile': [{ id: 2, name: 'Lossless' }],
  'api/v1/metadataprofile': [{ id: 3, name: 'Default' }],
  'api/v1/artist': [
    { id: 8, artistName: 'Fixture', images: [{ coverType: 'fanart' }] },
  ],
  'api/v1/command': { id: 42 },
  identity: { MediaContainer: { machineIdentifier: 'server', version } },
  'library/sections': {
    MediaContainer: {
      Directory: [{ type: 'artist', key: section.Plex, title: 'Music' }],
    },
  },
  'library/sections/7/all': {
    MediaContainer: {
      Metadata: [
        { type: 'album', ratingKey: '8', title: 'Fixture', thumb: 'art' },
      ],
    },
  },
  'System/Info/Public': {
    Id: 'server',
    ProductName: 'Jellyfin',
    Version: version,
  },
  'Library/MediaFolders': {
    Items: [{ Id: section.Jellyfin, Name: 'Music', CollectionType: 'music' }],
  },
  Items: { Items: [{ Id: '8', Name: 'Fixture' }] },
  'rest/getMusicFolders': {
    'subsonic-response': {
      status: 'ok',
      type: 'navidrome',
      serverVersion: version,
      musicFolders: { musicFolder: [{ id: 1 }] },
    },
  },
  'rest/getAlbumList2': {
    'subsonic-response': {
      status: 'ok',
      albumList2: { album: [{ id: '8', name: 'Fixture', coverArt: '8' }] },
    },
  },
};

for (const source of ['Lidarr', 'Plex', 'Jellyfin', 'Navidrome'] as const)
  for (const external of [false, true])
    test(
      source +
        ' preserves ' +
        (external ? 'approved HTTPS' : 'private custom hostname') +
        ' on setup, restart, Discover and art',
      async (t) => {
        const host =
          source.toLowerCase() + '-catalog' + (external ? '.example.org' : '');
        const publicHost = external ? host : '';
        const url = 'https://' + host + ':8443/music/';
        const path = join(os.tmpdir(), 'lidseerr-dns-');
        const dir = mkdtempSync(path);
        const file = join(dir, 'database.sqlite');
        let db = new DatabaseSync(file);
        migrate(db, true);
        db.exec("INSERT INTO users VALUES(1,'manager','hash','admin',1)");
        db.prepare('INSERT INTO sessions VALUES(?,1,?,?)').run(
          digest('session'),
          Date.now(),
          Date.now(),
        );
        const paths: string[] = [];
        let peer = external ? '1.1.1.1' : '10.10.10.11';
        t.mock.method(globalThis, 'fetch', () =>
          assert.fail('Unexpected fetch'),
        );
        t.mock.method(http, 'request', () =>
          assert.fail('Unexpected HTTP connection'),
        );
        t.mock.method(os, 'networkInterfaces', () => ({}));
        t.mock.method(dns, 'getServers', () => ['10.10.10.53']);
        const dnsQueries = t.mock.method(
          dns.Resolver.prototype,
          'resolve4',
          async (name: string) => {
            assert.equal(name, host);
            return [peer];
          },
        );
        t.mock.method(
          https,
          'request',
          (options: https.RequestOptions, done: (stream: unknown) => void) => {
            const headers = new Headers(
              options.headers as Record<string, string>,
            );
            assert.equal(options.hostname, peer);
            assert.equal(options.servername, host);
            assert.equal(options.agent, false);
            assert.equal(options.rejectUnauthorized, true);
            assert.equal(headers.get('host'), host + ':8443');
            assert.equal(Number(options.port), 8443);
            assert.ok(options.path!.startsWith('/music/'));
            assert.ok(!options.path!.includes(key));
            const endpoint = options
              .path!.split('?')[0]
              .slice('/music/'.length);
            const image = endpoint === reads[source][1];
            const stream = Object.assign(
              Readable.from([
                image ? art : Buffer.from(JSON.stringify(replies[endpoint])),
              ]),
              {
                statusCode: 200,
                headers: {
                  'content-type': image ? 'image/jpeg' : 'application/json',
                },
              },
            );
            return Object.assign(new EventEmitter(), {
              end(body?: string) {
                if (source === 'Lidarr')
                  assert.equal(headers.get('x-api-key'), key);
                if (source === 'Plex')
                  assert.equal(headers.get('x-plex-token'), key);
                if (source === 'Jellyfin')
                  assert.ok(headers.get('authorization')?.includes(key));
                if (source === 'Navidrome')
                  assert.equal(new URLSearchParams(body).get('apiKey'), key);
                const write = endpoint === 'api/v1/command';
                assert.equal(
                  options.method,
                  write || source === 'Navidrome' ? 'POST' : 'GET',
                );
                if (write)
                  assert.deepEqual(JSON.parse(body!), {
                    name: 'AlbumSearch',
                    albumIds: [8],
                  });
                paths.push(endpoint);
                done(stream);
              },
            });
          },
        );

        const runtime = (env: NodeJS.ProcessEnv = {}) =>
          runtimeIntegrations(db, env, connection, dir);
        async function start() {
          const services = runtime();
          assert.equal(services.integration?.write, undefined);
          return application(
            db,
            origin,
            services.integration,
            '',
            [],
            services.candidates,
            undefined,
            services.rotations,
            services.settings,
          );
        }
        let app = await start();
        t.after(async () => {
          await app.close();
          db.close();
          rmSync(dir, { recursive: true, force: true });
        });
        async function call(
          endpoint: string,
          payload?: Record<string, string>,
        ) {
          const result = await app.inject({
            url: '/api/v1/' + endpoint,
            method: payload ? 'POST' : 'GET',
            payload,
            headers: {
              origin,
              host: new URL(origin).host,
              cookie: 'lidseerr-dev=session',
              'x-csrf-token': digest('csrf:session'),
            },
          });
          assert.equal(result.statusCode, 200, result.body);
          assert.ok(!result.body.includes(key));
          return result;
        }
        const { check, revision } = (
          await call('setup/connection', {
            source,
            url,
            key,
            allowHttp: '0',
            publicHost,
            revision: '1',
          })
        ).json();
        const lidarr = source === 'Lidarr';
        await call('setup/save', {
          source,
          check,
          revision: String(revision),
          library: section[source],
          root: lidarr ? '1' : '',
          quality: lidarr ? '2' : '',
          metadata: lidarr ? '3' : '',
        });
        assert.ok(paths.length > 1);
        await app.close();
        db.close();
        db = new DatabaseSync(file);
        migrate(db);
        // The new server address is allowed only within the saved DNS scope.
        peer = external ? '8.8.4.4' : '10.10.10.12';
        app = await start();
        const before = paths.length;
        const result = await call('discover', {
          source,
          query: '',
          artist: '',
        });
        const shelves = result.json<{ shelves: Shelf[] }>().shelves;
        const row: Music | undefined = shelves
          .flatMap((s) => s.items)
          .find((i) => i.title === 'Fixture');
        assert.ok(row?.art);
        assert.ok(row.art.startsWith('/api/v1/art/'));
        assert.deepEqual(
          (await call(row.art.slice('/api/v1/'.length))).rawPayload,
          art,
        );
        assert.deepEqual(paths.slice(before), reads[source]);
        assert.equal(paths.length, dnsQueries.mock.callCount());
        if (!lidarr) return;
        assert.throws(() =>
          runtime({
            LIDARR_SUBMISSION_URL: url,
            LIDARR_PUBLIC_HTTPS_HOST: external ? '' : 'other.example.org',
          }),
        );
        assert.throws(() =>
          runtime({
            LIDARR_SUBMISSION_URL: url + 'wrong/',
            LIDARR_PUBLIC_HTTPS_HOST: publicHost,
          }),
        );
        const approved = runtime({
          LIDARR_SUBMISSION_URL: url,
          LIDARR_PUBLIC_HTTPS_HOST: publicHost,
        });
        assert.ok(approved.integration?.write);
        const write = approved.integration.write;
        const command = () =>
          write('command', { name: 'AlbumSearch', albumIds: [8] });
        assert.deepEqual(await command(), { id: 42 });
        peer = external ? '10.10.10.12' : '1.1.1.1';
        await assert.rejects(command(), /Invalid (private|public) peer/);
        assert.equal(paths.filter((p) => p === 'api/v1/command').length, 1);
      },
    );
