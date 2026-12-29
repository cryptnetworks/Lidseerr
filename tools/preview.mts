// Disposable desktop and phone preview. No existing database or integration config.
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate, token } from '../server/database.mts';
import { application } from '../server/server.mts';
import type { Library } from '../server/media.mts';
import type { Music } from '../shared/contracts.mts';

const db = new DatabaseSync(':memory:');
const code = token();
migrate(db, code);
const artists: Music[] = [
  'Soft Focus',
  'The Shoreline',
  'Still Air',
  'Ash & Elm',
  'The Garden',
  'Blue Glass',
  'Corner House',
  'Violet Hour',
].map((title, i) => ({
  id: String(i + 1),
  kind: 'artist',
  title,
  detail: 'Preview artist',
}));
const albums: Music[] = [
  'Winter Sky',
  'The Long Way Home',
  'Ocean Drive',
  'Mirror Lake',
  'After Hours',
  'Morning Light',
  'Echoes',
  'Passing Time',
].map((title, i) => ({
  id: String(i + 10),
  kind: 'album',
  title,
  year: 2020 + (i % 6),
  type: 'Album',
  artist: artists[i].title,
  artistId: artists[i].id,
}));
const library: Library = {
  name: 'Lidarr',
  async browse(query, artist) {
    if (query === 'outage') throw Error('Simulated outage');
    const match = (m: Music) =>
      [m.title, m.artist].join(' ').toLowerCase().includes(query.toLowerCase());
    return [
      {
        title: 'Preview Albums',
        items: albums.filter((m) =>
          artist ? m.artistId === artist : match(m),
        ),
      },
      { title: 'Preview Artists', items: artist ? [] : artists.filter(match) },
    ];
  },
  async image() {
    throw Error('Preview uses placeholders');
  },
};
const origin = 'http://127.0.0.1:5137';
const app = await application(db, origin, undefined, '', [library]);
const dir = mkdtempSync(join(tmpdir(), 'lidseerr-ui-'));
const file = join(dir, 'setup-code');
process.once('exit', () => rmSync(dir, { recursive: true, force: true }));
writeFileSync(file, code, { mode: 0o600, flag: 'wx' });
await app.listen({ host: '127.0.0.1', port: 5137 });
console.log(
  'Synthetic UI preview',
  origin,
  '• disposable setup code file',
  file,
);
async function stop() {
  await app.close();
  db.close();
}
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
