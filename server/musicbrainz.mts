import { setTimeout as pause } from 'node:timers/promises';
import type { Music, Shelf } from '../shared/contracts.mts';
import { digest } from './database.mts';
import { fields, rows, shelf, year } from './media.mts';
import { bytes } from './remote.mts';

type Resource = 'artist' | 'release-group';
export type Transport = {
  send?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

function plain(value: unknown) {
  return typeof value === 'string' &&
    value.length <= 100 &&
    !/[\p{C}\p{Zl}\p{Zp}<>]|\/\/|^(?:javascript|mailto|data):/iu.test(value)
    ? value.trim()
    : '';
}

// Never forward links, identifiers, credits or upstream error messages. These
// strings are strictly supplemental, separate from album and request identity.
function summary(kind: Resource, id: string, data: unknown) {
  const item = fields(data);
  const artist = kind === 'artist';
  if (item.id !== id || !plain(artist ? item.name : item.title)) return;
  const tags = Array.isArray(item.genres)
    ? item.genres
        .slice(0, 3)
        .map((g) => plain(g?.name))
        .filter(Boolean)
    : [];
  const date = plain(item['first-release-date']);
  const release = /^\d{4}(-\d{2}){0,2}$/.test(date)
    ? 'First released ' + date
    : '';
  const area = artist && item.area ? plain(fields(item.area).name) : '';
  const details = artist
    ? [plain(item.type), area || plain(item.country)]
    : [release, plain(item['primary-type'])];
  return [...details, plain(item.disambiguation), tags.join(', ')]
    .filter(Boolean)
    .join(' · ');
}

export function mbid(raw: unknown) {
  return typeof raw === 'string' &&
    /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(raw) &&
    /[1-9a-f]/i.test(raw)
    ? raw.toLowerCase()
    : undefined;
}

function parseResults(data: unknown, kind: Resource, owner = '') {
  const artist = kind === 'artist';
  const records = rows(fields(data)[artist ? 'artists' : 'release-groups']);
  if (records.length > (owner ? 100 : 25)) throw Error('Invalid result count.');
  const found = new Map<string, Music | undefined>();
  for (const row of records) {
    const id = mbid(row.id);
    if (!id) continue;
    // Even if a group occurs twice under different credits there must be
    // no choice of a "first" identity for a request.
    const duplicate = found.has(id);
    found.set(id, undefined);
    if (duplicate) continue;
    const title = plain(artist ? row.name : row.title);
    if (!title) continue;
    const detail = plain(row.disambiguation);
    if (artist) {
      found.set(id, {
        kind: 'artist',
        id,
        mbid: id,
        title,
        type: plain(row.type),
        ...(plain(row.country) ? { country: plain(row.country) } : {}),
        ...(Array.isArray(row.aliases) &&
        row.aliases.some((a) => plain(a?.name))
          ? {
              aliases: row.aliases
                .map((a) => plain(a?.name))
                .filter(Boolean)
                .slice(0, 8),
            }
          : {}),
        detail,
      });
      continue;
    }
    const type = plain(row['primary-type']);
    const credits = row['artist-credit'];
    if (
      !['Album', 'EP'].includes(type) ||
      !Array.isArray(credits) ||
      !credits.length ||
      credits.length > 8
    )
      continue;
    if (credits.length > 1) {
      // Joint credits are deliberately display-only. Do not remember a
      // single artist as the owner of the release group for submission.
      const ids = credits.map((c) => mbid(c?.artist?.id));
      const names = credits.map((c) => plain(c?.artist?.name));
      if (
        !ids.includes(id) &&
        ids.every(Boolean) &&
        names.every(Boolean) &&
        new Set(ids).size === ids.length &&
        (!owner || ids.includes(owner))
      )
        found.set(id, {
          kind: 'album',
          id,
          mbid: id,
          title,
          type,
          detail,
          artist: names.join(' & '),
          credits: names,
        });
      continue;
    }
    const credit = credits[0]?.artist;
    const artistId = mbid(credit?.id);
    const name = plain(credit?.name);
    if (!artistId || !name || (owner && artistId !== owner)) continue;
    const date = plain(row['first-release-date']);
    found.set(id, {
      kind: 'album',
      id,
      mbid: id,
      title,
      detail,
      type,
      artist: name,
      artistId,
      artistMbid: artistId,
      year: /^\d{4}(-\d{2}){0,2}$/.test(date)
        ? year(Number(date.slice(0, 4)))
        : undefined,
    });
  }
  const total =
    fields(data)[artist ? 'count' : owner ? 'release-group-count' : 'count'];
  return {
    items: [...found.values()].filter((item) => !!item),
    count: records.length,
    total: Number.isSafeInteger(total) ? Number(total) : undefined,
  };
}

export function musicBrainz({
  send = fetch,
  now = () => performance.now(),
  sleep = pause,
}: Transport) {
  // One queue for the entire instance including details and administrative tests.
  let active = 0;
  let tail = Promise.resolve();
  let earliest = 0;
  function resource<T>(maxBytes: number, ttl: number, capacity: number) {
    const cache = new Map<string, { until: number; value: T }>();
    const pending = new Map<string, Promise<T | undefined>>();
    function load(
      path: string,
      revision: number,
      valid: () => boolean,
      parse: (data: unknown) => T | undefined,
      test = false,
    ) {
      // Do not retain a member's raw query in a cache key.
      const key = revision + ':' + digest(path) + (test ? ':test' : '');
      const hit = cache.get(key);
      if (hit && hit.until > now()) return hit.value;
      const waiting = pending.get(key);
      if (waiting) return waiting;
      if (active >= 4) return;
      active++;
      const result = tail
        .then(async () => {
          const delay = earliest - now();
          if (delay > 0) await sleep(Math.ceil(delay));
          if (!valid()) return;
          earliest = now() + 1000;
          const response = await send('https://musicbrainz.org/ws/2/' + path, {
            method: 'GET',
            redirect: 'error',
            credentials: 'omit',
            referrerPolicy: 'no-referrer',
            headers: {
              Accept: 'application/json',
              'User-Agent':
                'Lidseerr/0.1 ( https://github.com/cryptnetworks/Lidseerr )',
            },
            signal: AbortSignal.timeout(4000),
          });
          const data = JSON.parse(
            (await bytes(response, maxBytes)).toString('utf8'),
          );
          const value = parse(data);
          if (!valid() || value === undefined) return;
          if (!test) {
            cache.set(key, { value, until: now() + ttl });
            if (cache.size > capacity) cache.delete(cache.keys().next().value!);
          }
          return value;
        })
        .catch(() => undefined)
        .finally(() => {
          active--;
          pending.delete(key);
        });
      pending.set(key, result);
      tail = result.then(() => {});
      return result;
    }
    return { load, clear: () => cache.clear() };
  }
  const details = resource<string>(65536, 3600000, 128);
  const results = resource<ReturnType<typeof parseResults>>(524288, 60000, 64);
  function read(
    kind: Resource,
    raw: string | undefined,
    revision: number,
    valid: () => boolean,
    test = false,
  ) {
    const id = mbid(raw);
    if (!id) return;
    return details.load(
      kind + '/' + id + '?inc=genres&fmt=json',
      revision,
      valid,
      (data) => summary(kind, id, data),
      test,
    );
  }

  async function search(
    term: string,
    artist: string,
    revision: number,
    valid: () => boolean,
    page = 0,
  ): Promise<{ shelves: Shelf[]; more?: boolean } | undefined> {
    function load(kind: Resource, params: Record<string, string>) {
      const path =
        kind +
        '?' +
        new URLSearchParams({
          ...params,
          ...(page ? { offset: String(page * (artist ? 100 : 25)) } : {}),
          limit: artist ? '100' : '25',
          fmt: 'json',
        });
      return results.load(path, revision, valid, (data) =>
        parseResults(data, kind, artist),
      );
    }
    if (artist) {
      const albums = await load('release-group', {
        artist,
        inc: 'artist-credits',
        type: 'album|ep',
      });
      if (!albums) return;
      return {
        more:
          page < 19 &&
          ((albums.total ?? 0) > (page + 1) * 100 ||
            (!albums.total && albums.count === 100)),
        shelves: [
          shelf(
            'Albums and EPs',
            albums.items.sort((a, b) => (b.year ?? 0) - (a.year ?? 0)),
          ),
        ],
      };
    }
    // Literal Lucene phrase: field names and boolean operators are fixed.
    const literal = '"' + term.replace(/["\\]/g, '\\$&') + '"';
    const [artists, albums] = await Promise.all([
      load('artist', { query: 'artist:' + literal }),
      load('release-group', {
        query:
          'releasegroup:' +
          literal +
          ' AND (primarytype:album OR primarytype:ep)',
      }),
    ]);
    if (!artists || !albums) return;
    return {
      more:
        page < 19 &&
        [artists, albums].some((v) =>
          v.total !== undefined ? v.total > (page + 1) * 25 : v.count === 25,
        ),
      shelves: [shelf('Artists', artists.items), shelf('Albums', albums.items)],
    };
  }
  return {
    read,
    search,
    clear() {
      details.clear();
      results.clear();
    },
  };
}
