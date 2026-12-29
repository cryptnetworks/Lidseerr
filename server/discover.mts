import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Music, Shelf } from '../shared/contracts.mts';
import type { Read } from './service.mts';
import { ApiError, body } from './auth.mts';
import {
  fields,
  rows,
  shelf,
  text,
  year,
  safeId,
  type Library,
} from './media.mts';

const localId = (id: unknown) =>
  Number.isInteger(id) && Number(id) > 0 && Number(id) < 1e9 ? String(id) : '';
const mbid = (id: unknown) =>
  typeof id === 'string' &&
  /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)
    ? id.toLowerCase()
    : undefined;
function genres(data: unknown) {
  return Array.isArray(data) ? data.map(text).filter(Boolean).slice(0, 4) : [];
}
function cover(r: Record<string, unknown>, kind: string) {
  return Array.isArray(r.images) && r.images.some((i) => i?.coverType === kind);
}
function release(value: unknown, artist: Music) {
  if (!value) return;
  const r = fields(value),
    id = localId(r.id);
  if (!id || !text(r.title) || localId(r.artistId) !== artist.id) return;
  const date = text(r.releaseDate);
  const music: Music = {
    kind: 'album',
    title: text(r.title),
    id,
    artistId: artist.id,
    artist: artist.title,
    year: year(Number(date.slice(0, 4))),
    detail: text(r.disambiguation),
    type: text(r.albumType),
    genres: genres(r.genres),
    mbid: mbid(r.foreignAlbumId),
    art: cover(r, 'cover') ? 'album-' + id : undefined,
  };
  return { music, date };
}
function artistRow(r: Record<string, unknown>) {
  const id = localId(r.id);
  const music: Music = {
    kind: 'artist',
    id,
    title: text(r.artistName),
    type: text(r.artistType),
    detail: text(r.disambiguation),
    genres: genres(r.genres),
    mbid: mbid(r.foreignArtistId),
    art: cover(r, 'poster')
      ? 'poster-' + id
      : cover(r, 'fanart')
        ? 'fanart-' + id
        : undefined,
  };
  return {
    music,
    added: text(r.added),
    fanart: cover(r, 'fanart'),
    last: release(r.lastAlbum, music),
    next: release(r.nextAlbum, music),
  };
}

// Retain only presentation fields. Share a single catalog fetch with the login shuffle.
export function lidarrCatalog(read: Read) {
  let until = 0,
    pending: Promise<ReturnType<typeof artistRow>[]> | undefined;
  function catalog() {
    if (!pending || Date.now() >= until) {
      until = Infinity;
      pending = read('artist')
        .then((data) => {
          const artists = rows(data)
            .map(artistRow)
            .filter((r) => r.music.id);
          until = Date.now() + 3600000;
          return artists;
        })
        .catch(() => {
          pending = undefined;
          throw Error('Catalog unavailable');
        });
    }
    return pending;
  }
  const artworkRead: Read = async (path, params) =>
    path === 'artist'
      ? (await catalog())
          .filter((r) => r.fanart)
          .map((r) => ({
            id: Number(r.music.id),
            images: [{ coverType: 'fanart' }],
          }))
      : read(path, params);
  const library: Library = {
    name: 'Lidarr',
    async browse(query, artist) {
      const list = (await catalog()).filter((r) => r.music.title);
      if (artist) {
        const found = list.find((r) => r.music.id === artist);
        if (!found) throw new ApiError(404, 'Artist no longer in the library.');
        const records = rows(await read('album', { artistId: artist }));
        const albums = records
          .map((r) => release(r, found.music))
          .filter((a) => !!a)
          .sort((a, b) => b.date.localeCompare(a.date))
          .map((r) => r.music);
        return [shelf('Discography', albums.slice(0, 500))];
      }
      const albums = list.flatMap((a) => [a.last, a.next]).filter((r) => !!r);
      const today = new Date().toISOString().slice(0, 10);
      if (query) {
        const matches = (v: string) =>
          v.toLowerCase().includes(query.toLowerCase());
        return [
          shelf(
            'Artists',
            list
              .filter((r) => matches(r.music.title))
              .slice(0, 60)
              .map((r) => r.music),
          ),
          shelf(
            'Latest and Upcoming Albums',
            albums
              .filter(
                (a) => matches(a.music.title) || matches(a.music.artist ?? ''),
              )
              .slice(0, 60)
              .map((r) => r.music),
          ),
        ];
      }
      const dated = albums
        .filter((a) => /^\d{4}-\d{2}-\d{2}/.test(a.date) && a.music.year)
        .sort((a, b) => a.date.localeCompare(b.date));
      const recent = list
        .slice()
        .sort((a, b) => b.added.localeCompare(a.added));
      const featured = recent.filter((r) => r.music.art);
      return [
        shelf(
          'New Releases',
          dated
            .filter((a) => a.date.slice(0, 10) <= today)
            .reverse()
            .slice(0, 30)
            .map((a) => a.music),
        ),
        shelf(
          'Recently Added Artists',
          recent.slice(0, 30).map((a) => a.music),
        ),
        shelf(
          'Coming Soon',
          dated
            .filter((a) => a.date.slice(0, 10) > today)
            .slice(0, 30)
            .map((a) => a.music),
        ),
        shelf(
          'More Artists',
          featured
            .filter((r) => !recent.slice(0, 30).includes(r))
            .slice(0, 30)
            .map((a) => a.music),
        ),
      ];
    },
    async image(id) {
      const m = /^(album|fanart|poster)-([1-9]\d{0,8})$/.exec(id);
      if (!m) throw Error();
      const data = await read(
        'mediacover/' +
          (m[1] === 'album'
            ? 'album/' + m[2] + '/cover'
            : 'artist/' + m[2] + '/' + m[1]) +
          '.jpg',
      );
      if (!Buffer.isBuffer(data)) throw Error();
      return data;
    },
  };
  return { library, artworkRead };
}

function mime(b: Buffer) {
  if (b.subarray(0, 3).equals(Buffer.from([255, 216, 255])))
    return 'image/jpeg';
  if (b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')))
    return 'image/png';
  if (
    b.toString('ascii', 0, 4) === 'RIFF' &&
    b.toString('ascii', 8, 12) === 'WEBP'
  )
    return 'image/webp';
}
export function registerDiscover(
  app: FastifyInstance,
  authorize: (req: FastifyRequest, level?: 'admin') => unknown,
  libraries: Library[],
) {
  let sources = libraries.map((l) => l.name);
  const artists = new Set<string>();
  const covers = new Map<string, { source: Library; id: string }>();
  const cache = new Map<string, { until: number; result: Promise<Shelf[]> }>();
  let active = 0;
  async function browse(source: Library, q: string, artist: string) {
    const key = JSON.stringify([source.name, q, artist]);
    const prior = cache.get(key);
    if (prior && prior.until > Date.now()) return prior.result;
    if (active >= 4)
      throw new ApiError(429, 'Library busy. Try again shortly.');
    active++;
    const result = source.browse(q, artist).finally(() => {
      active--;
    });
    cache.set(key, { until: Date.now() + 300000, result });
    if (cache.size > 64) cache.delete(cache.keys().next().value!);
    try {
      return await result;
    } catch (err) {
      cache.delete(key);
      throw err;
    }
  }
  app.post(
    '/api/v1/discover',
    { config: { rateLimit: { max: 90, timeWindow: 60000 } } },
    async (req) => {
      authorize(req);
      const { source, query, artist } = body(req, 'source', 'query', 'artist');
      if (
        query.length > 100 ||
        /\p{Cc}/u.test(query) ||
        (artist && (!safeId(artist) || query))
      )
        throw new ApiError(400, 'Invalid library search.');
      if (!libraries.length) return { sources, shelves: [] };
      const library = source
        ? libraries.find((l) => l.name === source)
        : libraries[0];
      if (!library) throw new ApiError(400, 'Unknown library.');
      if (artist && !artists.has(library.name + '-' + artist))
        throw new ApiError(
          404,
          'Select the artist from a current library result.',
        );
      const data = await browse(library, query.trim(), artist);
      authorize(req);
      if (!libraries.includes(library))
        throw new ApiError(409, 'Library changed. Refresh Discover.');
      const shelves = data
        .filter((s) => s.items.length)
        .map((s) =>
          shelf(
            s.title,
            s.items.map((item) => {
              const artistId = item.kind === 'artist' ? item.id : item.artistId;
              if (artistId) {
                const key = library.name + '-' + artistId;
                artists.delete(key);
                artists.add(key);
                if (artists.size > 4096)
                  artists.delete(artists.values().next().value!);
              }
              if (!item.art) return item;
              const key = library.name + '-' + item.art;
              covers.delete(key);
              covers.set(key, { source: library, id: item.art });
              if (covers.size > 4096)
                covers.delete(covers.keys().next().value!);
              return { ...item, art: '/api/v1/art/' + key };
            }),
          ),
        );
      return {
        sources,
        source: library.name,
        shelves,
        limited: library.name === 'Lidarr' && !!query,
      };
    },
  );
  app.get('/api/v1/libraries', async (req) => {
    authorize(req);
    return sources;
  });
  app.post(
    '/api/v1/libraries/test',
    { config: { rateLimit: { max: 10, timeWindow: 60000 } } },
    async (req) => {
      authorize(req, 'admin');
      const { source } = body(req, 'source');
      const library = libraries.find((l) => l.name === source);
      if (!library) throw new ApiError(400, 'Unknown library.');
      const shelves = await library.browse('', '');
      authorize(req, 'admin');
      return { hasMusic: shelves.some((s) => s.items.length > 0) };
    },
  );
  const images = new Map<string, Promise<Buffer>>();
  const queue: Array<() => void> = [];
  let running = 0;
  async function load(source: Library, id: string) {
    if (running >= 6) await new Promise<void>((resolve) => queue.push(resolve));
    else running++;
    try {
      return await source.image(id);
    } finally {
      const next = queue.shift();
      if (next) next();
      else running--;
    }
  }
  app.get<{ Params: { key: string } }>(
    '/api/v1/art/:key',
    { config: { rateLimit: { max: 400, timeWindow: 60000 } } },
    async (req, reply) => {
      authorize(req);
      const key = req.params.key,
        entry = covers.get(key);
      if (!entry) return reply.code(404).send();
      if (queue.length >= 48) return reply.code(429).send();
      let image = images.get(key);
      if (!image) {
        image = load(entry.source, entry.id).finally(() => images.delete(key));
        images.set(key, image);
      }
      const value = await image.catch(() => null);
      authorize(req);
      if (!libraries.includes(entry.source)) return reply.code(404).send();
      const type = value && mime(value);
      if (!type || !value || value.length > 2000000)
        return reply.code(404).send();
      return reply.type(type).send(value);
    },
  );

  return function replaceLibrary(library: Library) {
    const order = ['Plex', 'Jellyfin', 'Navidrome', 'Lidarr'];
    libraries = [
      ...libraries.filter((l) => l.name !== library.name),
      library,
    ].sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
    sources = libraries.map((l) => l.name);
    cache.clear();
    covers.clear();
    artists.clear();
    images.clear();
  };
}
