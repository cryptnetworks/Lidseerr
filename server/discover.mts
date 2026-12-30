import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  lookup,
  lookupArtist,
  refreshSelection,
  matchReleaseGroup,
  validSearch,
} from './lookup.mts';
import { albumStatus } from './album-status.mts';
import type { DatabaseSync } from 'node:sqlite';
import type {
  Music,
  Shelf,
  Source,
  Preferences,
} from '../shared/contracts.mts';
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

import { catalogInfo, annotate, albumRef } from './catalog-info.mts';
import { allowed } from './access.mts';
import type { User } from '../shared/contracts.mts';
import { assertAllowed, filterShelves, isBlocked } from './lists.mts';
import { indexedListings, playbackFor } from './library-sync.mts';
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
    ...catalogInfo(r),
    title: text(r.title),
    id,
    artistId: artist.id,
    artistMbid: artist.mbid,
    localId: id,
    secondaryTypes: Array.isArray(r.secondaryTypes)
      ? r.secondaryTypes.map(text).filter(Boolean)
      : undefined,
    artist: artist.title,
    releaseDate: /^\d{4}-\d{2}-\d{2}(?:T|$)/.test(date)
      ? date.slice(0, 10)
      : undefined,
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
    ...catalogInfo(r),
    title: text(r.artistName),
    localId: id,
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
    profile:
      typeof r.metadataProfileId === 'number' ? r.metadataProfileId : undefined,
    fanart: cover(r, 'fanart'),
    last: release(r.lastAlbum, music),
    next: release(r.nextAlbum, music),
  };
}

// Retain only presentation fields. Share a single catalog fetch with the login shuffle.
export function lidarrCatalog(read: Read, onRefresh?: () => void) {
  let byIdentity = new Map<string, ReturnType<typeof artistRow>>();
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
          byIdentity = new Map();
          const duplicates = new Set<string>();
          for (const artist of artists) {
            const id = artist.music.mbid;
            if (!id) continue;
            if (byIdentity.has(id)) duplicates.add(id);
            byIdentity.set(id, artist);
          }
          for (const id of duplicates) byIdentity.delete(id);
          until = Date.now() + 3600000;
          onRefresh?.();
          return artists;
        })
        .catch(() => {
          pending = undefined;
          byIdentity.clear();
          until = 0;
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
              .filter(
                (r) => matches(r.music.title) || r.music.aliases?.some(matches),
              )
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
  // Do not expose the provider profile or other raw artist fields to the client.
  const known = (id?: string) =>
    id && Date.now() < until ? byIdentity.get(id) : undefined;
  async function discography(artist: Music) {
    const local = known(artist.mbid);
    if (local) return library.browse('', local.music.id);
    return lookupArtist(read, artist);
  }
  async function check(item: Music, profile?: number) {
    const selected = known(item.artistMbid)?.profile ?? profile;
    if (!item.localId && item.artistMbid && item.mbid) {
      try {
        const { fresh, release } = await refreshSelection(read, item);
        return albumStatus(read, fresh, selected, release);
      } catch {
        // Browsing remains possible if no single remote edition was selected.
        // Submission still revalidates the entire selection independently.
      }
    }
    return albumStatus(read, item, selected);
  }
  return {
    library,
    artworkRead,
    search: (q: string) => lookup(read, q),
    match: (group: string, artist: string) =>
      matchReleaseGroup(read, group, artist),
    discography,
    related(artist: Music, rows: Shelf[]) {
      if (Date.now() >= until || !artist.mbid) return [];
      const tags = new Set(
        [
          ...(known(artist.mbid)?.music.genres ?? artist.genres ?? []),
          ...rows.flatMap((s) => s.items.flatMap((i) => i.genres ?? [])),
        ].map((t) => t.toLowerCase()),
      );
      if (!tags.size) return [];
      const scores = [...byIdentity.values()]
        .filter((r) => r.music.mbid !== artist.mbid)
        .map((r) => ({
          r,
          score:
            r.music.genres?.filter((g) => tags.has(g.toLowerCase())).length ??
            0,
        }))
        .filter((r) => r.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 16);
      return [
        shelf(
          'Related artists',
          scores.map((s) => s.r.music),
        ),
        shelf(
          'Similar albums',
          scores.flatMap((s) => (s.r.last ? [s.r.last.music] : [])),
        ),
      ].filter((s) => s.items.length);
    },
    async artistById(id: string) {
      const entries = rows(await read('artist/lookup', { term: 'mbid:' + id }));
      if (entries.length !== 1) throw new ApiError(404, 'Artist unavailable.');
      const artist = artistRow(entries[0]).music;
      if (!artist.title || artist.mbid !== id)
        throw new ApiError(404, 'Artist unavailable.');
      return { ...artist, id, art: undefined };
    },
    check,
  };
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
// Preserve the Lidarr item and its request identity when both catalogs
// return a match. Never infer the same album from a name or a provider ID.
function mergeCards(catalog: Shelf[], playback: Shelf[], search: boolean) {
  const reference = (i: Music) => (i.kind === 'artist' ? i.mbid : albumRef(i));
  const edition = (i: Music) =>
    i.artistMbid && i.releaseMbid
      ? i.artistMbid + ':' + i.releaseMbid
      : undefined;
  const byRef = new Map<string, Music>();
  const byEdition = new Map<string, Music | null>();
  const combined: Shelf[] = [];
  for (const row of catalog) {
    const items = row.items.filter((i) => {
      const key = reference(i);
      if (!key) return true;
      if (byRef.has(key)) return false;
      byRef.set(key, i);
      const release = edition(i);
      if (release) byEdition.set(release, byEdition.has(release) ? null : i);
      return true;
    });
    if (items.length) combined.push(shelf(row.title, items));
  }
  for (const row of playback) {
    const items = row.items.filter((i) => {
      const key = reference(i);
      const release = edition(i);
      const match = key
        ? byRef.get(key)
        : release
          ? byEdition.get(release)
          : undefined;
      if (match) {
        match.library = i.library;
        match.art ??= i.art;
        return false;
      }
      if (key) byRef.set(key, i);
      return true;
    });
    if (items.length) combined.push(shelf(row.title, items));
  }
  if (!search) return combined;
  const results = combined.flatMap((s) => s.items);
  return [
    shelf(
      'Artists',
      results.filter((i) => i.kind === 'artist'),
    ),
    shelf(
      'Albums',
      results.filter((i) => i.kind === 'album'),
    ),
  ].filter((s) => s.items.length);
}

export function registerDiscover(
  app: FastifyInstance,
  authorize: (req: FastifyRequest, level?: 'admin') => { id: number },
  libraries: Library[],
  lidarr?: ReturnType<typeof lidarrCatalog>,
  configuredProfile?: () => number | undefined,
  controls?: {
    catalogArt?: ReturnType<
      typeof import('./catalog-art.mts').registerCatalogArt
    >;
    db: DatabaseSync;
    options: () => Preferences;
    scope: () => string | undefined;
  },
) {
  let sources = libraries.map((l) => l.name);
  function ordered() {
    const first = controls?.options().defaultSource;
    return first && sources.includes(first)
      ? [first, ...sources.filter((s) => s !== first)]
      : sources;
  }
  // Scope checked file evidence to both the artist and release group.
  const evidence = new Map<
    string,
    { state: Music['availability']; until: number }
  >();
  const artists = new Map<string, Music>();
  const albums = new Map<string, Music>();
  const albumKey = (id: string, group: string, artist: string) =>
    JSON.stringify([id, group, artist]);
  function remember(store: Map<string, Music>, key: string, item: Music) {
    store.delete(key);
    store.set(key, item);
    if (store.size > 4096) store.delete(store.keys().next().value!);
  }
  const limit = app.createRateLimit({
    max: 30,
    timeWindow: 60000,
    keyGenerator: (req) => 'discover-' + authorize(req).id,
  });
  async function throttle(req: FastifyRequest) {
    const rate = await limit(req);
    if (!rate.isAllowed && rate.isExceeded)
      throw new ApiError(429, 'Too many music lookups. Try again in a minute.');
  }
  const covers = new Map<
    string,
    { source: Library; id: string; item: Music }
  >();
  type Feed = {
    shelves: Shelf[];
    limited?: boolean;
    lookupUnavailable?: boolean;
  };
  const cache = new Map<string, { until: number; result: Promise<Feed> }>();
  let active = 0;
  async function bounded<T>(work: () => Promise<T>) {
    if (active >= 4)
      throw new ApiError(429, 'Library busy. Try again shortly.');
    active++;
    try {
      return await work();
    } finally {
      active--;
    }
  }
  async function loadFeed(
    source: Library,
    q: string,
    artist?: Music,
  ): Promise<Feed> {
    if (lidarr && source === lidarr.library) {
      if (q) {
        try {
          return { shelves: await lidarr.search(q) };
        } catch (err) {
          if (err instanceof ApiError && err.statusCode === 400) throw err;
          // Preserve useful local results during a metadata outage. An unavailable
          // lookup with no local hits must never turn into a negative search.
          const local = await source.browse(q, '');
          if (!local.some((s) => s.items.length))
            throw new ApiError(
              502,
              'Lidarr search unavailable. Try again later.',
            );
          return { shelves: local, limited: true, lookupUnavailable: true };
        }
      }
      if (artist) {
        const current = lidarr;
        const shelves = mbid(artist.id)
          ? await current.discography(artist)
          : await source.browse('', artist.id);
        return {
          shelves: [...shelves, ...current.related(artist, shelves)],
          limited: !shelves.some((s) => s.title === 'Discography'),
        };
      }
    }
    return { shelves: await source.browse(q, artist?.id ?? '') };
  }
  const lastRead = new Map<Source, number>();
  async function browse(source: Library, q: string, artist?: Music) {
    const key = JSON.stringify([source.name, q, artist?.id]);
    const prior = cache.get(key);
    if (prior && prior.until > Date.now()) return prior.result;
    const result = bounded(() => loadFeed(source, q, artist));
    const entry = { until: Infinity, result };
    cache.set(key, entry);
    if (cache.size > 64) cache.delete(cache.keys().next().value!);
    try {
      const feed = await result;
      if (!q && !artist && libraries.includes(source))
        lastRead.set(source.name, Date.now());
      entry.until = Date.now() + (q ? 60000 : 300000);
      if (feed.lookupUnavailable && cache.get(key) === entry) cache.delete(key);
      return feed;
    } catch (err) {
      if (cache.get(key) === entry) cache.delete(key);
      throw err;
    }
  }
  function present(library: Library, data: Shelf[]) {
    const visible = controls
      ? filterShelves(controls.db, data, library.name === 'Lidarr')
      : data;
    return visible
      .filter((s) => s.items.length)
      .map((s) =>
        shelf(
          s.title,
          s.items.map((item) => {
            const artistId = item.kind === 'artist' ? item.id : item.artistId;
            if (artistId) {
              const key = library.name + '-' + artistId;
              if (item.kind === 'artist' || !artists.has(key))
                remember(
                  artists,
                  key,
                  item.kind === 'artist'
                    ? item
                    : {
                        kind: 'artist',
                        id: artistId,
                        title: item.artist ?? '',
                        mbid: item.artistMbid,
                      },
                );
            }
            if (library.name === 'Lidarr' && item.kind === 'album') {
              remember(
                albums,
                albumKey(item.id, item.mbid ?? '', item.artistMbid ?? ''),
                item,
              );
            }
            const fallbackArt = controls?.catalogArt?.fallback(item);
            // Return new objects per member. Never attach badges, scoped URLs
            // or viewer-specific state to an entry in the shared feed cache.
            const card: Music = { ...item, source: library.name, fallbackArt };
            if (library.name !== 'Lidarr') card.library = library.name;
            if (!item.art) return card;
            const key = library.name + '-' + item.art;
            covers.delete(key);
            covers.set(key, { source: library, id: item.art, item });
            if (covers.size > 4096) covers.delete(covers.keys().next().value!);
            return { ...card, art: '/api/v1/art/' + key };
          }),
        ),
      );
  }

  app.post(
    '/api/v1/discover',
    { config: { rateLimit: { max: 90, timeWindow: 60000 } } },
    async (req) => {
      const viewer = authorize(req);
      const { source, query, artist } = body(req, 'source', 'query', 'artist');
      const unified = source === 'All';
      if (
        query.length > 100 ||
        /\p{Cc}/u.test(query) ||
        (artist && (unified || !safeId(artist) || query))
      )
        throw new ApiError(400, 'Invalid library search.');
      if (!libraries.length) return { sources, shelves: [] };
      const orderedSources = ordered();
      const player = orderedSources.find((s) => s !== 'Lidarr');
      const catalog = libraries.find((l) => l.name === 'Lidarr');
      const playback = libraries.find((l) => l.name === player);
      const library = unified
        ? (catalog ?? playback)
        : libraries.find((l) => l.name === (source || orderedSources[0]));
      if (!library) throw new ApiError(400, 'Unknown library.');
      const selected = artist
        ? artists.get(library.name + '-' + artist)
        : undefined;
      if (artist && !selected)
        throw new ApiError(
          404,
          'Select the artist from a current library result.',
        );
      if (controls && selected) assertAllowed(controls.db, selected);
      if (query && library.name === 'Lidarr' && !validSearch(query))
        throw new ApiError(400, 'Use an artist or album name.');
      const revision = libraries;
      if (query || artist) await throttle(req);
      if (libraries !== revision)
        throw new ApiError(409, 'Library changed. Refresh Discover.');
      const targets =
        unified && catalog && playback ? [catalog, playback] : [library];
      const results = await Promise.allSettled(
        targets.map((l) => browse(l, query.trim(), selected)),
      );
      const who = authorize(req) as User;
      if (
        viewer.id !== who.id ||
        libraries !== revision ||
        !libraries.includes(library)
      )
        throw new ApiError(409, 'Library changed. Refresh Discover.');
      if (controls && selected) assertAllowed(controls.db, selected);
      const unavailable: Source[] = [];
      const feeds = results.map((r, i) => {
        if (r.status === 'fulfilled') return r.value;
        unavailable.push(targets[i].name);
        return undefined;
      });
      if (
        results[0].status === 'rejected' &&
        unavailable.length === targets.length
      )
        throw results[0].reason;
      const primary = feeds[0];
      let shelves = present(library, primary?.shelves ?? []);
      if (
        player &&
        controls &&
        library.name === 'Lidarr' &&
        !unavailable.includes(player)
      ) {
        const items = shelves.flatMap((s) => s.items);
        const hits = indexedListings(controls.db, player, items);
        for (const card of items)
          if (hits.has(albumRef(card))) card.library = player;
      }
      if (feeds[1])
        shelves = mergeCards(
          shelves,
          present(targets[1], feeds[1].shelves),
          !!query,
        );
      const scope = controls?.scope();
      if (controls && scope && library.name === 'Lidarr') {
        shelves = annotate(
          controls.db,
          scope,
          shelves,
          evidence,
          who.id,
          !artist && !query,
          allowed(controls.db, who, 'recent'),
          allowed(controls.db, who, 'lists'),
          controls.options(),
        );
      }
      return {
        sources: ordered(),
        source: library.name,
        shelves,
        limited: primary?.limited,
        lookupUnavailable: primary?.lookupUnavailable,
        ...(unavailable.length ? { unavailable } : {}),
      };
    },
  );
  async function match(group: string, artist: string, valid: () => boolean) {
    const source = lidarr;
    if (!source) throw new ApiError(409, 'Connect Lidarr to request music.');
    const item = await bounded(() => source.match(group, artist));
    if (!valid() || source !== lidarr)
      throw new ApiError(409, 'Library changed. Refresh Discover.');
    // Do not forward upstream art identifiers as image URLs.
    if (controls) assertAllowed(controls.db, item);
    const result = { ...item, art: undefined };
    remember(albums, albumKey(item.id, group, artist), result);
    return result;
  }
  app.post('/api/v1/discover/open', async (req) => {
    const user = authorize(req);
    const { artist, group } = body(req, 'artist', 'group');
    if (
      !artist ||
      mbid(artist) !== artist ||
      (group && mbid(group) !== group) ||
      !lidarr
    )
      throw new ApiError(404, 'Music unavailable.');
    await throttle(req);
    const client = lidarr;
    const valid = () => authorize(req).id === user.id && client === lidarr;
    if (group) return match(group, artist, valid);
    const result = await bounded(() => client.artistById(artist));
    if (!valid()) throw new ApiError(409, 'Catalog changed.');
    if (controls) assertAllowed(controls.db, result);
    remember(artists, 'Lidarr-' + artist, result);
    return result;
  });
  function resolveAlbum({ source, id, group, artist }: Record<string, string>) {
    if (source !== 'Lidarr' || !safeId(id))
      throw new ApiError(400, 'Invalid album selection.');
    const selected = albums.get(albumKey(id, group, artist));
    if (!selected)
      throw new ApiError(
        404,
        'Select the album from a current search or library result.',
      );
    if (controls) assertAllowed(controls.db, selected);
    return selected;
  }
  function resolveArtist({
    source,
    id,
    artist,
    group,
  }: Record<string, string>) {
    const selected = artists.get('Lidarr-' + id);
    if (
      source !== 'Lidarr' ||
      group ||
      !safeId(id) ||
      !selected ||
      !mbid(artist) ||
      selected.mbid !== artist
    )
      throw new ApiError(404, 'Select a current artist from Lidarr.');
    if (controls) assertAllowed(controls.db, selected);
    return selected;
  }
  app.post(
    '/api/v1/album',
    { config: { rateLimit: { max: 60, timeWindow: 60000 } } },
    async (req) => {
      authorize(req);
      const selected = resolveAlbum(
        body(req, 'source', 'id', 'group', 'artist'),
      );
      const source = lidarr;
      if (!source)
        return {
          state: 'unknown',
          profile: 'unknown',
          tracks: [],
          reason: 'unconfigured',
        };
      await throttle(req);
      const profile = configuredProfile?.();
      const status = await bounded(async () => {
        const evidence = await source.check(selected, profile);
        authorize(req);
        if (!controls || source !== lidarr || profile !== configuredProfile?.())
          return evidence;
        assertAllowed(controls.db, selected);
        const playback = await playbackFor(
          controls.db,
          selected,
          evidence,
          authorize(req).id,
        );
        assertAllowed(controls.db, selected);
        return playback ? { ...evidence, playback } : evidence;
      });
      authorize(req);
      if (source !== lidarr || profile !== configuredProfile?.())
        throw new ApiError(409, 'Configuration changed. Check again.');
      const key = albumRef(selected);
      if (key) {
        evidence.delete(key);
        if (status.state !== 'unknown')
          evidence.set(key, {
            state:
              status.state === 'imported'
                ? 'Imported'
                : status.state === 'partial'
                  ? 'Partial'
                  : 'Missing',
            until: Date.now() + 300000,
          });
        if (evidence.size > 4096)
          evidence.delete(evidence.keys().next().value!);
      }
      return status;
    },
  );
  app.get('/api/v1/libraries', async (req) => {
    authorize(req);
    return ordered();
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
      if (!libraries.includes(library))
        throw new ApiError(409, 'Library changed. Refresh Discover.');
      return { hasMusic: shelves.some((s) => s.items.length > 0) };
    },
  );
  const images = new Map<string, Promise<Buffer>>();
  const thumbnails = new Map<
    string,
    { type: string; value: Buffer; until: number }
  >();
  let generation = 0;
  function clearCache(part?: 'images' | 'feeds') {
    if (part !== 'feeds') {
      generation++;
      controls?.catalogArt?.clear();
      thumbnails.clear();
      images.clear();
    }
    if (part !== 'images') {
      evidence.clear();
      cache.clear();
    }
  }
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
      if (!entry || (controls && isBlocked(controls.db, entry.item)))
        return reply.code(404).send();
      const saved = thumbnails.get(key);
      if (saved && saved.until > Date.now())
        return reply.type(saved.type).send(saved.value);
      const epoch = generation;
      if (queue.length >= 48) return reply.code(429).send();
      let image = images.get(key);
      if (!image) {
        image = load(entry.source, entry.id).finally(() => {
          if (images.get(key) === image) images.delete(key);
        });
        images.set(key, image);
      }
      const value = await image.catch(() => null);
      authorize(req);
      if (
        !libraries.includes(entry.source) ||
        (controls && isBlocked(controls.db, entry.item))
      )
        return reply.code(404).send();
      const type = value && mime(value);
      if (!type || !value || value.length > 2000000)
        return reply.code(404).send();
      if (epoch === generation && controls?.options().cacheImages) {
        thumbnails.set(key, { value, type, until: Date.now() + 300000 });
        if (thumbnails.size > 16)
          thumbnails.delete(thumbnails.keys().next().value!);
      }
      return reply.type(type).send(value);
    },
  );

  function changeLibrary(name: Source, library?: Library) {
    const order = ['Plex', 'Jellyfin', 'Navidrome', 'Lidarr'];
    libraries = [
      ...libraries.filter((l) => l.name !== name),
      ...(library ? [library] : []),
    ].sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
    sources = libraries.map((l) => l.name);
    lastRead.delete(name);
    controls?.catalogArt?.revoke();
    clearCache();
    covers.clear();
    artists.clear();
    albums.clear();
  }
  function replaceCatalog(next?: ReturnType<typeof lidarrCatalog>) {
    lidarr = next;
    changeLibrary('Lidarr', next?.library);
  }
  return {
    clearCache,
    // Only reuse approved, still-registered cover URLs. A request list must
    // never start a metadata search or send a member's history to a provider.
    requestCovers: () => {
      const art = new Map<string, string>();
      for (const [key, { item }] of covers) {
        const ref = albumRef(item);
        if (ref) art.set(ref, '/api/v1/art/' + key);
      }
      return art;
    },
    statistics: () => ({
      sources: [...sources],
      images: thumbnails.size + (controls?.catalogArt?.size() ?? 0),
      feeds: cache.size,
    }),
    replaceCatalog,
    removeLibrary: (name: Source) => changeLibrary(name),
    replaceLibrary: (library: Library) => changeLibrary(library.name, library),
    resolveArtist,
    resolveAlbum,
    match,
    bounded,
    lastRead,
  };
}
