import type { Source, Music, Shelf } from '../shared/contracts.mts';
import { privateDestination, bytes, secret } from './remote.mts';

export type Library = {
  name: Source;
  browse: (query: string, artist: string) => Promise<Shelf[]>;
  image: (id: string) => Promise<Buffer>;
};
type Provider = Exclude<Source, 'Lidarr'>;
type Fields = Record<string, unknown>;
export function fields(value: unknown): Fields {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw Error('Invalid library response');
  return value as Fields;
}
export function rows(value: unknown): Fields[] {
  if (!Array.isArray(value)) throw Error('Invalid library list');
  return value.map(fields);
}
export const text = (x: unknown) =>
  typeof x === 'string' ? x.trim().slice(0, 180) : '';
export const safeId = (x: unknown) =>
  typeof x === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(x) ? x : '';
export const year = (x: unknown) =>
  typeof x === 'number' && Number.isInteger(x) && x > 1000 && x < 10000
    ? x
    : undefined;
export const shelf = (title: string, items: Music[]) => ({ title, items });
function album(
  id: unknown,
  title: unknown,
  artist: unknown,
  artistId: unknown,
  date: unknown,
  art: unknown,
): Music {
  return {
    kind: 'album',
    id: safeId(id),
    title: text(title),
    artist: text(artist),
    artistId: safeId(artistId),
    year: year(date),
    art: safeId(art),
  };
}
function musician(id: unknown, name: unknown, art: unknown): Music {
  return {
    kind: 'artist',
    id: safeId(id),
    title: text(name),
    art: safeId(art),
  };
}

export function mediaLibrary(
  name: Provider,
  address: string,
  key: string,
  section = '',
  http = false,
): Library {
  const base = privateDestination(address.replace(/\/?$/, '/'), key, http);
  if (name === 'Plex' && !/^[1-9]\d{0,8}$/.test(section))
    throw Error('Set PLEX_SECTION_ID to the music section number.');
  if (
    name === 'Jellyfin' &&
    !/^(?:[a-f\d]{32}|[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12})$/i.test(section)
  )
    throw Error('Set JELLYFIN_LIBRARY_ID to the music folder ID.');
  const nav = name === 'Navidrome';
  async function send(
    path: string,
    params: Record<string, string>,
    image = false,
  ) {
    const url = new URL(path, base);
    const headers: Record<string, string> = {
      'User-Agent': 'Lidseerr/0.1',
      Accept: image ? 'image/jpeg, image/png, image/webp' : 'application/json',
    };
    let body: URLSearchParams | undefined;
    if (nav) {
      body = new URLSearchParams({
        ...params,
        apiKey: key,
        c: 'Lidseerr',
        v: '1.16.1',
        f: 'json',
      });
    } else {
      url.search = new URLSearchParams(params).toString();
      if (name === 'Plex') {
        headers['X-Plex-Token'] = key;
        headers['X-Plex-Client-Identifier'] = 'lidseerr-music';
        headers['X-Plex-Product'] = 'Lidseerr';
        headers['X-Plex-Version'] = '0.1';
      } else {
        if (!/^[a-zA-Z0-9_-]+$/.test(key))
          throw Error('Invalid Jellyfin token');
        headers.Authorization =
          'MediaBrowser Client="Lidseerr", Device="Lidseerr", DeviceId="lidseerr-music", Version="0.1", Token="' +
          key +
          '"';
      }
    }
    const response = await fetch(url, {
      method: nav ? 'POST' : 'GET',
      headers,
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
    });
    return bytes(response, image ? 2_000_000 : 4_000_000);
  }
  async function get(path: string, params: Record<string, string>) {
    const result = fields(JSON.parse((await send(path, params)).toString()));
    if (!nav) return result;
    const data = fields(result['subsonic-response']);
    if (data.status !== 'ok') throw Error('Navidrome unavailable');
    return data;
  }
  async function browse(query: string, artist: string) {
    if (artist && !safeId(artist)) throw Error('Invalid artist');
    let albums: Music[],
      artists: Music[] = [];
    if (name === 'Plex') {
      const list = async (type: string) => {
        const path = artist
          ? 'library/metadata/' + artist + '/children'
          : 'library/sections/' + section + '/all';
        const data = fields(
          (
            await get(path, {
              'X-Plex-Container-Start': '0',
              'X-Plex-Container-Size': artist ? '200' : '40',
              ...(artist
                ? {}
                : {
                    type,
                    ...(query ? { title: query } : { sort: 'addedAt:desc' }),
                  }),
            })
          ).MediaContainer,
        );
        return rows(data.Metadata ?? (data.size === 0 ? [] : undefined));
      };
      albums = (await list('9'))
        .filter((r) => r.type === 'album')
        .map((r) =>
          album(
            r.ratingKey,
            r.title,
            r.parentTitle,
            r.parentRatingKey,
            r.year,
            r.thumb ? r.ratingKey : '',
          ),
        );
      if (query)
        artists = (await list('8'))
          .filter((r) => r.type === 'artist')
          .map((r) => musician(r.ratingKey, r.title, r.ratingKey));
    } else if (name === 'Jellyfin') {
      const args = {
        ParentId: section,
        Recursive: 'true',
        Limit: artist ? '200' : '40',
        ...(query
          ? { SearchTerm: query }
          : {
              SortBy: artist ? 'PremiereDate' : 'DateCreated',
              SortOrder: 'Descending',
            }),
      };
      const data = await get('Items', {
        ...args,
        IncludeItemTypes: 'MusicAlbum',
        ...(artist ? { AlbumArtistIds: artist } : {}),
      });
      albums = rows(data.Items).map((r) => {
        const credit = Array.isArray(r.AlbumArtists)
          ? r.AlbumArtists[0]
          : undefined;
        return album(
          r.Id,
          r.Name,
          r.AlbumArtist ?? credit?.Name,
          credit?.Id,
          r.ProductionYear,
          r.Id,
        );
      });
      if (query)
        artists = rows((await get('Artists/AlbumArtists', args)).Items).map(
          (r) => musician(r.Id, r.Name, r.Id),
        );
    } else {
      if (artist) {
        const data = fields(
          (await get('rest/getArtist', { id: artist })).artist,
        );
        albums = rows(data.album ?? []).map((r) =>
          album(
            r.id,
            r.name,
            r.artist ?? data.name,
            r.artistId ?? artist,
            r.year,
            r.coverArt,
          ),
        );
      } else if (query) {
        const data = fields(
          (
            await get('rest/search3', {
              query,
              albumCount: '40',
              artistCount: '40',
              songCount: '0',
            })
          ).searchResult3,
        );
        albums = rows(data.album ?? []).map((r) =>
          album(r.id, r.name, r.artist, r.artistId, r.year, r.coverArt),
        );
        artists = rows(data.artist ?? []).map((r) =>
          musician(r.id, r.name, r.coverArt),
        );
      } else {
        const data = fields(
          (await get('rest/getAlbumList2', { type: 'newest', size: '40' }))
            .albumList2,
        );
        albums = rows(data.album ?? []).map((r) =>
          album(r.id, r.name, r.artist, r.artistId, r.year, r.coverArt),
        );
      }
    }
    albums = albums.filter((a) => a.id && a.title).slice(0, artist ? 200 : 40);
    if (!artist && !query) {
      for (const item of albums)
        if (
          item.artistId &&
          item.artist &&
          !artists.some((a) => a.id === item.artistId)
        )
          artists.push(
            musician(item.artistId, item.artist, nav ? '' : item.artistId),
          );
    }
    return [
      shelf(query || artist ? 'Albums' : 'Recently Added', albums),
      shelf('Artists', artists.filter((a) => a.id && a.title).slice(0, 40)),
    ];
  }
  return {
    name,
    browse,
    image: async (id) => {
      if (!safeId(id)) throw Error();
      if (nav) return send('rest/getCoverArt', { id, size: '400' }, true);
      return name === 'Plex'
        ? send('library/metadata/' + id + '/thumb', {}, true)
        : send('Items/' + id + '/Images/Primary', { maxWidth: '400' }, true);
    },
  };
}

export function mediaLibraries(env: NodeJS.ProcessEnv) {
  const result: Library[] = [];
  for (const name of ['Plex', 'Jellyfin', 'Navidrome'] as const) {
    const prefix = name.toUpperCase();
    const url = env[prefix + '_URL'],
      file = env[prefix + '_KEY_FILE'];
    const section =
      name === 'Plex'
        ? env.PLEX_SECTION_ID
        : name === 'Jellyfin'
          ? env.JELLYFIN_LIBRARY_ID
          : undefined;
    if (!url && !file && !section) continue;
    if (!url || !file) throw Error('Provide URL and key file for ' + name);
    result.push(
      mediaLibrary(
        name,
        url,
        secret(file),
        section,
        env[prefix + '_ALLOW_PRIVATE_HTTP'] === '1',
      ),
    );
  }
  return result;
}
