import { createHash } from 'node:crypto';
import type { Source, Music, Shelf } from '../shared/contracts.mts';
import {
  canonicalNamedAddress,
  serviceDestination,
  secret,
} from './remote.mts';
import { ServiceDnsError, serviceRequest } from './service-request.mts';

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

function client(
  name: Provider,
  address: string,
  key: string,
  http: boolean,
  timeout?: () => number,
  publicHost = '',
) {
  const base = serviceDestination(
    name,
    address.replace(/\/?$/, '/'),
    key,
    http,
    publicHost,
  );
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
      headers['Content-Type'] =
        'application/x-www-form-urlencoded;charset=UTF-8';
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
    const { data } = await serviceRequest(
      name,
      url,
      headers,
      timeout?.() ?? 12000,
      image ? 2_000_000 : 4_000_000,
      body ? { method: 'POST', body } : undefined,
      publicHost,
    );
    return data;
  }
  async function get(path: string, params: Record<string, string>) {
    const result = fields(JSON.parse((await send(path, params)).toString()));
    if (!nav) return result;
    const data = fields(result['subsonic-response']);
    if (data.status !== 'ok') throw Error('Navidrome unavailable');
    return data;
  }
  return { send, get, nav };
}

const sectionPattern = /^[1-9]\d{0,8}$/;
const uuidPattern =
  /^(?:[a-f\d]{32}|[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12})$/i;
function libraryId(name: Provider, id: unknown) {
  if (typeof id !== 'string') return '';
  if (name === 'Plex') return sectionPattern.test(id) ? id : '';
  if (name === 'Jellyfin')
    return uuidPattern.test(id) && /[1-9a-f]/i.test(id)
      ? id.replaceAll('-', '').toLowerCase()
      : '';
  return id === 'account' ? id : '';
}
export function mediaLibrary(
  name: Provider,
  address: string,
  key: string,
  section = '',
  http = false,
  timeout?: () => number,
  publicHost = '',
): Library {
  const { get, send, nav } = client(
    name,
    address,
    key,
    http,
    timeout,
    publicHost,
  );
  if (!nav && !libraryId(name, section))
    throw Error('Set a valid music library ID for ' + name);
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

type Choice = { id: string; name: string };
export type MediaCandidate = {
  name: Provider;
  scope: string;
  defaultId: string;
  inspect: () => Promise<{ version: string; libraries: Choice[] }>;
  connect: (id: string) => Library;
};

function versionNumber(raw: unknown) {
  // Keep build labels and commit identifiers out of the setup response.
  const parsed =
    typeof raw === 'string' &&
    /^v?(\d{1,6}(?:\.\d{1,9}){2,3})(?:[-+][a-z\d.-]{1,48})?(?: \([a-f\d]{5,40}\))?$/i.exec(
      raw,
    );
  if (!parsed) throw Error('Invalid server version');
  return parsed[1];
}

export function mediaScope(name: Provider, address: string, publicHost = '') {
  const base =
    canonicalNamedAddress(name, address) ??
    new URL(address.replace(/\/?$/, '/')).href;
  return createHash('sha256')
    .update(JSON.stringify([name, publicHost ? 'public:' + base : base]))
    .digest('hex');
}

export function candidate(
  name: Provider,
  url: string,
  key: string,
  section: string,
  http: boolean,
  timeout?: () => number,
  publicHost = '',
): MediaCandidate {
  const { get } = client(name, url, key, http, timeout, publicHost);
  const defaultId = libraryId(name, section);
  if (section && !defaultId) throw Error('Invalid library ID for ' + name);
  const scope = mediaScope(name, url, publicHost);
  async function inspect() {
    const libraries: Choice[] = [];
    const seen = new Set<string>();
    function add(raw: unknown, label: unknown) {
      const id = libraryId(name, raw);
      if (!id || seen.has(id) || (defaultId && defaultId !== id)) return;
      if (
        typeof label !== 'string' ||
        label.length > 128 ||
        label.includes(key) ||
        id.includes(key) ||
        /[\\/\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(label) ||
        /[a-f0-9]{32}|(?:api[ _-]?key|token|password)\s*[:=]/i.test(label)
      )
        return;
      const title = text(label);
      if (!title) return;
      seen.add(id);
      libraries.push({ id, name: title });
    }
    let version: string;
    if (name === 'Plex') {
      const identity = fields((await get('identity', {})).MediaContainer);
      if (!safeId(identity.machineIdentifier)) throw Error();
      version = versionNumber(identity.version);
      const sectionList = fields(
        (await get('library/sections', {})).MediaContainer,
      );
      for (const row of rows(
        sectionList.Directory ?? (sectionList.size === 0 ? [] : undefined),
      )) {
        if (row.type === 'artist') add(row.key, row.title);
      }
    } else if (name === 'Jellyfin') {
      const info = await get('System/Info/Public', {});
      if (
        !/^jellyfin(?:[ .]server)?$/i.test(text(info.ProductName)) ||
        !safeId(info.Id)
      )
        throw Error();
      version = versionNumber(info.Version);
      for (const row of rows((await get('Library/MediaFolders', {})).Items)) {
        if (text(row.CollectionType).toLowerCase() === 'music')
          add(row.Id, row.Name);
      }
    } else {
      const data = await get('rest/getMusicFolders', {});
      if (data.type !== 'navidrome') throw Error();
      version = versionNumber(data.serverVersion);
      // OpenSubsonic getArtist does not guarantee a musicFolderId filter.
      // Offer only the whole account, never a misleading per-folder selection.
      const folders = rows(fields(data.musicFolders).musicFolder ?? []);
      if (
        folders.some(
          (row) => !Number.isSafeInteger(row.id) || Number(row.id) < 0,
        )
      )
        throw Error();
      if (folders.length)
        add('account', 'All music available to this Navidrome account');
    }
    libraries.sort((a, b) => a.id.localeCompare(b.id));
    return { version, libraries };
  }
  return {
    name,
    scope,
    defaultId,
    async inspect() {
      try {
        return await inspect();
      } catch (error) {
        if (error instanceof ServiceDnsError) throw error;
      }
      // Do not attach the upstream error. It may contain a key or private path.
      throw Error('Could not inspect ' + name + ' music libraries.');
    },
    connect(id) {
      const selected = libraryId(name, id);
      if (!selected || (defaultId && defaultId !== selected))
        throw Error('Invalid music library selection.');
      return mediaLibrary(name, url, key, selected, http, timeout, publicHost);
    },
  };
}

export function mediaCandidates(
  env: NodeJS.ProcessEnv,
  create: typeof candidateFromFile = candidateFromFile,
): MediaCandidate[] {
  const result: MediaCandidate[] = [];
  for (const name of ['Plex', 'Jellyfin', 'Navidrome'] as const) {
    const prefix = name.toUpperCase();
    const url = env[prefix + '_URL'],
      file = env[prefix + '_KEY_FILE'];
    const section =
      env[name === 'Plex' ? 'PLEX_SECTION_ID' : prefix + '_LIBRARY_ID'] ?? '';
    if (!url && !file && !section) continue;
    if (!url || !file) throw Error('Provide URL and key file for ' + name);
    result.push(
      create(
        name,
        canonicalNamedAddress(name, url) ?? url,
        file,
        section,
        env[prefix + '_ALLOW_PRIVATE_HTTP'] === '1',
        env[prefix + '_PUBLIC_HTTPS_HOST'] ?? '',
      ),
    );
  }
  return result;
}

function candidateFromFile(
  name: Provider,
  url: string,
  file: string,
  section: string,
  http: boolean,
  publicHost = '',
) {
  return candidate(
    name,
    url,
    secret(file),
    section,
    http,
    undefined,
    publicHost,
  );
}
