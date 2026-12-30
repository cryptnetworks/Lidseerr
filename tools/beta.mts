// Disposable beta walkthrough. Never load environment integrations, open the
// operator's database or expose a web endpoint that can change the simulation.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { EventEmitter, once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { mediaScanner } from '../server/catalog-scan.mts';
import { migrate } from '../server/database.mts';
import { application } from '../server/server.mts';
import { fields, rows } from '../server/media.mts';
import type { Read } from '../server/service.mts';
import type { Write } from '../server/submission.mts';
import { previewRead } from './preview-catalog.mts';

const host = '127.0.0.1',
  port = 5138;
export const origin = 'http://' + host + ':' + port;
const commands =
  'status | down | up | correct | partial | verify | fail | restart | quit';

function fixture(artwork: boolean) {
  const transitions = new EventEmitter();
  // Winter Sky by the Canadian Soft Focus, local album 10, Deluxe release 21.
  const state = {
    stage: 'missing',
    offline: false,
    fail: false,
    attempts: 0,
    monitors: 0,
    searches: 0,
  };
  const command = {
    id: 7,
    name: 'AlbumSearch',
    body: { albumIds: [10] },
    status: 'completed',
    result: 'successful',
  };
  const read: Read = async (route, params) => {
    if (state.offline) throw Error('Simulated Lidarr outage');
    // Use the local wide concert image for some covers. Exercise both
    // cropped artwork and missing-art fallbacks without any external calls.
    if (artwork) {
      if (route.startsWith('mediacover/'))
        return readFileSync(new URL('../public/concert.webp', import.meta.url));
      const images = [{ coverType: 'cover' }];
      if (route === 'artist' && !params)
        return rows(await previewRead(route)).map((artist) => {
          if (artist.id !== 6) return artist;
          return {
            ...artist,
            images: [{ coverType: 'poster' }],
            lastAlbum: { ...fields(artist.lastAlbum), images },
          };
        });
      if (route === 'album/lookup')
        return rows(await previewRead(route, params)).map((album) =>
          album.id === 10 ? { ...album, images } : album,
        );
    }
    if (route === 'rootfolder')
      return [
        { id: 1, name: 'Preview music', path: '/synthetic', accessible: true },
      ];
    if (route === 'artist' && params?.mbId)
      return rows(await previewRead(route, params)).map((artist) => ({
        ...artist,
        monitored: true,
        monitorNewItems: 'none',
        qualityProfileId: 1,
        tags: [],
        path: '/synthetic/artist',
      }));
    if (route === 'album')
      return rows(await previewRead(route, params)).map((album) => ({
        ...album,
        monitored: album.id !== 10 || state.monitors > 0,
      }));
    if (route === 'command') return state.searches ? [command] : [];
    if (route === 'command/7' && state.searches) return command;
    if (route === 'queue' && !['hold', 'correct'].includes(state.stage))
      return { totalRecords: 0, records: [] };
    if (
      route === 'manualimport' &&
      state.stage === 'correct' &&
      params?.downloadId === 'preview-winter'
    )
      return Array.from({ length: 6 }, (_, i) => ({
        downloadId: 'preview-winter',
        album: { id: 10 },
        albumReleaseId: 21,
        tracks: [{ id: i + 1 }],
        rejections: [],
      }));
    const count =
      state.stage === 'verify' ? 6 : state.stage === 'partial' ? 5 : 0;
    if (route === 'track' && params?.albumReleaseId === '21')
      return rows(await previewRead(route, params)).map((track, i) => ({
        ...track,
        albumReleaseId: 21,
        hasFile: i < count,
        trackFileId: i < count ? i + 101 : 0,
      }));
    if (route === 'trackfile' && params?.albumId === '10')
      return Array.from({ length: count }, (_, i) => ({
        id: i + 101,
        albumId: 10,
        size: 1000,
      }));
    return previewRead(route, params);
  };
  const write: Write = async (route, data) => {
    state.attempts++;
    if (
      state.offline ||
      JSON.stringify(data.albumIds) !== '[10]' ||
      Object.keys(data).length !== 2
    )
      throw Error('Unexpected synthetic write');
    if (
      route === 'album/monitor' &&
      data.monitored === true &&
      !state.monitors
    ) {
      state.monitors++;
      return null;
    }
    if (
      route === 'command' &&
      data.name === 'AlbumSearch' &&
      state.monitors &&
      !state.searches
    ) {
      state.searches++;
      if (state.fail) {
        state.stage = 'uncertain';
        throw Error('Simulated lost command response');
      }
      state.stage = 'hold';
      transitions.emit('hold');
      return command;
    }
    throw Error('Unexpected synthetic write');
  };
  return { state, read, write, transitions };
}

export async function beta(listen = false, playback = false) {
  const directory = mkdtempSync(join(tmpdir(), 'lidseerr-beta-'));
  const { state, read, write, transitions } = fixture(playback);
  let db: DatabaseSync;
  let app: Awaited<ReturnType<typeof application>>;
  async function start() {
    db = new DatabaseSync(join(directory, 'beta.sqlite'));
    migrate(db, true);
    app = await application(
      db,
      origin,
      {
        base: origin + '/fixture/',
        read,
        write,
      },
      '',
      [],
      playback
        ? [
            {
              name: 'Plex',
              defaultId: '1',
              scope: 'fixture',
              inspect: async () => ({
                version: '1.0.0',
                libraries: [{ id: '1', name: 'Music' }],
              }),
              scanner: mediaScanner(
                'Plex',
                async () => {
                  throw Error('No scans in preview');
                },
                async () => ({
                  server: 'fixture',
                  libraries: [{ id: '1', name: 'Music' }],
                }),
                'fixture',
              ),
              directory: async () =>
                ['Alice', 'Joseph', 'Sam', 'Taylor'].map((name, i) => ({
                  id: String(i + 1),
                  name,
                })),
              connect: () => ({
                name: 'Plex',
                browse: async (query: string) =>
                  query
                    ? []
                    : [
                        {
                          title: 'Recently Added',
                          items: [
                            {
                              kind: 'album' as const,
                              id: 'sample',
                              title: 'Library Session',
                              artist: 'Soft Focus',
                              year: 2018,
                            },
                            ...[15, 13].map((n) => ({
                              kind: 'album' as const,
                              id: String(n),
                              title: n === 15 ? 'Morning Light' : 'Mirror Lake',
                              artist: n === 15 ? 'Blue Glass' : 'Ash & Elm',
                              mbid:
                                n.toString(16).padStart(8, '0') +
                                '-a58e-42a7-b26e-148c2152e372',
                              artistMbid:
                                (n - 9).toString(16).padStart(8, '0') +
                                '-a58e-42a7-b26e-148c2152e372',
                            })),
                          ],
                        },
                      ],
                image: async () => {
                  throw Error('No artwork for this fixture.');
                },
              }),
            },
          ]
        : [],
    );
    app.get(
      '/fixture/',
      async () =>
        'Synthetic Lidarr. Change the fixture in the beta terminal, then recheck in Lidseerr.',
    );
    app.addHook('onRequest', async (req, reply) => {
      if (
        req.method === 'POST' &&
        /^\/api\/v1\/(metadata\/(save|test)|channels|push|member-mail|setup\/connection|operations\/update)/.test(
          req.routeOptions.url ?? '',
        )
      )
        return reply
          .code(403)
          .send({ error: 'External services are disabled for this fixture.' });
    });
    if (listen) await app.listen({ host, port });
    else await app.ready();
  }
  async function close() {
    try {
      await app?.close();
    } finally {
      if (db?.isOpen) db.close();
    }
  }
  async function stop() {
    try {
      await close();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
  try {
    await start();
  } catch (error) {
    await stop();
    throw error;
  }
  return {
    get app() {
      return app;
    },
    stop,
    async waitForHold() {
      if (state.stage !== 'hold')
        await once(transitions, 'hold', { signal: AbortSignal.timeout(12000) });
    },
    async control(input: string) {
      if (input === 'restart') {
        await close();
        await start();
      } else if (input === 'down' || input === 'up')
        state.offline = input === 'down';
      else if (input === 'fail' && !state.searches) state.fail = true;
      else if (
        ['correct', 'partial', 'verify'].includes(input) &&
        state.stage !== 'missing' &&
        state.stage !== 'uncertain'
      )
        state.stage = input;
      else if (input !== 'status') return { commands, ...state };
      return { ...state };
    },
  };
}

if (import.meta.main) {
  process.umask(0o077);
  const server = await beta(true);
  const terminal = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  process.once('SIGTERM', () => terminal.close());
  process.once('SIGINT', () => terminal.close());
  console.log('Synthetic Lidarr beta', origin, '\n' + commands);
  try {
    for await (const line of terminal) {
      const input = line.trim();
      if (input === 'quit') break;
      console.log(await server.control(input));
    }
  } finally {
    await server.stop();
  }
}
