import { filterShelves } from './lists.mts';
import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Music, User } from '../shared/contracts.mts';
import { ApiError, body } from './auth.mts';
import { transaction } from './database.mts';
import { validSearch } from './lookup.mts';
import { musicBrainz, mbid, type Transport } from './musicbrainz.mts';

export function createMetadataTables(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE metadata_settings(
      id INTEGER PRIMARY KEY CHECK(id=1),
      revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
      artist TEXT NOT NULL DEFAULT 'Lidarr' CHECK(artist IN ('Lidarr','MusicBrainz')),
      album TEXT NOT NULL DEFAULT 'Lidarr' CHECK(album IN ('Lidarr','MusicBrainz')),
      tested INTEGER, available INTEGER CHECK(available IN (0,1))
    ) STRICT;
    INSERT INTO metadata_settings(id) VALUES(1);
  `);
}

export function registerMetadata(
  app: FastifyInstance,
  db: DatabaseSync,
  authorize: (req: FastifyRequest, level: 'user' | 'admin' | 'recent') => User,
  resolveAlbum: (input: Record<string, string>) => Music,
  transport: Transport = {},
  match?: (
    group: string,
    artist: string,
    valid: () => boolean,
  ) => Promise<Music>,
  fallback?: (item: Music) => string | undefined,
) {
  const path = '/api/v1/metadata';
  const mb = musicBrainz(transport);
  const now = transport.now ?? (() => performance.now());
  // An artist or group must have been shown to this member recently.
  // These IDs cannot authorize requests until Lidarr independently matches them.
  const selections = new Map<string, number>();
  function remember(key: string) {
    selections.delete(key);
    selections.set(key, now() + 600000);
    if (selections.size > 4096)
      selections.delete(selections.keys().next().value!);
  }

  function status() {
    const row = db
      .prepare(
        'SELECT revision,artist,album,search,tested,available FROM metadata_settings WHERE id=1',
      )
      .get();
    if (!row) throw new ApiError(503, 'Metadata settings are unavailable.');
    return {
      revision: Number(row.revision),
      artist: String(row.artist),
      album: String(row.album),
      search: row.search === 1,
      tested: row.tested,
      available: row.available === 1,
    };
  }
  function current(revision: string) {
    const state = status();
    if (String(state.revision) !== revision)
      throw new ApiError(
        409,
        'Metadata settings changed. Refresh and try again.',
      );
    return state;
  }
  function audit(
    actor: User,
    action: 'metadata.test' | 'metadata.save',
    ok = true,
  ) {
    db.prepare(
      "INSERT INTO events(key,time,actor,action,outcome) VALUES('metadata',?,?,?,?)",
    ).run(Date.now(), actor.username, action, ok ? 'success' : 'failed');
  }
  app.get(path, async (req) => {
    authorize(req, 'admin');
    return status();
  });
  app.get(path + '/search', async (req) => {
    authorize(req, 'user');
    return { enabled: status().search };
  });
  const recentResult = () =>
    new ApiError(409, 'Select a current MusicBrainz result and try again.');
  function access(req: FastifyRequest, user: User, artist: string, group = '') {
    const state = status();
    if (!state.search)
      throw new ApiError(409, 'MusicBrainz search is disabled.');
    if ((group && mbid(group) !== group) || (artist && mbid(artist) !== artist))
      throw recentResult();
    const prefix = user.id + ':';
    const key = prefix + artist + (group ? ':' + group : '');
    const selected = () => !artist || (selections.get(key) ?? 0) > now();
    if (!selected()) throw recentResult();
    function valid() {
      return (
        authorize(req, 'user').id === user.id &&
        status().revision === state.revision &&
        selected()
      );
    }
    return { valid, prefix, revision: state.revision };
  }
  app.post(
    path + '/search',
    {
      config: {
        rateLimit: {
          max: 12,
          timeWindow: 60000,
          keyGenerator: (req) => 'mb-search-' + authorize(req, 'user').id,
        },
      },
    },
    async (req) => {
      const user = authorize(req, 'user');
      const {
        query,
        artist,
        page = '0',
      } = body(
        req,
        'query',
        'artist',
        ...(Object.hasOwn(req.body ?? {}, 'page') ? ['page'] : []),
      );
      if (!/^(?:[0-9]|1[0-9])$/.test(page))
        throw new ApiError(400, 'Invalid page.');
      if (artist ? !!query : !validSearch(query))
        throw new ApiError(400, 'Use an artist or album name.');
      const { valid, prefix, revision } = access(req, user, artist);
      const results = await mb.search(
        query.trim(),
        artist,
        revision,
        valid,
        Number(page),
      );
      if (!valid()) throw recentResult();
      if (!results)
        throw new ApiError(
          502,
          'MusicBrainz search is unavailable. Try again later.',
        );
      const shelves = filterShelves(db, results.shelves);
      for (const row of shelves) {
        for (const item of row.items) {
          if (item.kind === 'artist') remember(prefix + item.id);
          else if (item.artistMbid) {
            remember(prefix + item.artistMbid);
            remember(prefix + item.artistMbid + ':' + item.id);
          }
        }
      }
      return {
        shelves: shelves
          .filter((row) => row.items.length)
          .map((s) => ({
            ...s,
            items: s.items.map((item) => ({
              ...item,
              fallbackArt: fallback?.(item),
            })),
          })),
        ...(results.more ? { more: true } : {}),
      };
    },
  );
  app.post(
    path + '/match',
    {
      config: {
        rateLimit: {
          max: 30,
          timeWindow: 60000,
          keyGenerator: (req) => 'mb-match-' + authorize(req, 'user').id,
        },
      },
    },
    async (req) => {
      const user = authorize(req, 'user');
      const { group, artist } = body(req, 'group', 'artist');
      if (!group || !artist) throw recentResult();
      const { valid } = access(req, user, artist, group);
      if (!match) throw new ApiError(409, 'Connect Lidarr to request music.');
      const item = await match(group, artist, valid);
      if (
        !valid() ||
        item.kind !== 'album' ||
        item.mbid !== group ||
        item.artistMbid !== artist
      )
        throw recentResult();
      return item;
    },
  );
  app.post(path + '/save', async (req) =>
    transaction(db, () => {
      const actor = authorize(req, 'recent');
      const { revision, artist, album, search } = body(
        req,
        'revision',
        'artist',
        'album',
        ...(Object.hasOwn(req.body ?? {}, 'search') ? ['search'] : []),
      );
      const prior = current(revision);
      if (search !== undefined && search !== '0' && search !== '1')
        throw new ApiError(400, 'Select a valid search setting.');
      if (
        ![artist, album].every(
          (value) => value === 'Lidarr' || value === 'MusicBrainz',
        )
      )
        throw new ApiError(400, 'Select a supported provider.');
      db.prepare(
        'UPDATE metadata_settings SET artist=?, album=?, search=?, revision=revision+1, tested=NULL, available=NULL WHERE id=1',
      ).run(artist, album, Number(search ?? prior.search));
      audit(actor, 'metadata.save');
      selections.clear();
      mb.clear();
      return status();
    }),
  );
  app.post(
    path + '/test',
    { config: { rateLimit: { max: 5, timeWindow: 60000 } } },
    async (req) => {
      const actor = authorize(req, 'recent');
      const { revision } = body(req, 'revision');
      const state = current(revision);
      if (
        !state.search &&
        state.artist !== 'MusicBrainz' &&
        state.album !== 'MusicBrainz'
      )
        throw new ApiError(400, 'Enable MusicBrainz before testing.');
      // The public Various Artists record keeps library selections out of tests.
      const result = await mb.read(
        'artist',
        '89ad4ac3-39f7-470e-963a-56509c546377',
        state.revision,
        () => {
          authorize(req, 'recent');
          return state.revision === status().revision;
        },
        true,
      );
      return transaction(db, () => {
        authorize(req, 'recent');
        current(revision);
        const ok = result !== undefined;
        db.prepare(
          'UPDATE metadata_settings SET tested=?, available=? WHERE id=1',
        ).run(Date.now(), Number(ok));
        audit(actor, 'metadata.test', ok);
        return status();
      });
    },
  );
  app.post(
    path + '/album',
    { config: { rateLimit: { max: 30, timeWindow: 60000 } } },
    async (req) => {
      authorize(req, 'user');
      const input = body(req, 'source', 'id', 'group', 'artist');
      const item = resolveAlbum(input);
      const state = status();
      if (state.album === 'Lidarr' && state.artist === 'Lidarr') return {};
      const valid = () => {
        authorize(req, 'user');
        const current = resolveAlbum(input);
        return (
          status().revision === state.revision &&
          current.mbid === item.mbid &&
          current.artistMbid === item.artistMbid
        );
      };
      const [album, artist] = await Promise.all([
        state.album === 'MusicBrainz'
          ? mb.read('release-group', item.mbid, state.revision, valid)
          : undefined,
        state.artist === 'MusicBrainz'
          ? mb.read('artist', item.artistMbid, state.revision, valid)
          : undefined,
      ]);
      return valid() ? { album, artist } : {};
    },
  );
}
