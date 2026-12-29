import type { DatabaseSync } from 'node:sqlite';
import { setTimeout as pause } from 'node:timers/promises';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Music, User } from '../shared/contracts.mts';
import { ApiError, body } from './auth.mts';
import { transaction } from './database.mts';
import { fields } from './media.mts';
import { bytes } from './remote.mts';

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

type Resource = 'artist' | 'release-group';
type Transport = {
  send?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

function plain(value: unknown) {
  return typeof value === 'string' &&
    value.length <= 100 &&
    !/[\p{C}\p{Zl}\p{Zp}<>]/u.test(value)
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

function client({
  send = fetch,
  now = () => performance.now(),
  sleep = pause,
}: Transport) {
  const cache = new Map<string, { until: number; value: string }>();
  const pending = new Map<string, Promise<string | undefined>>();
  // One small queue for the entire instance, including administrator tests.
  let tail = Promise.resolve();
  let earliest = 0;

  function read(
    kind: Resource,
    raw: string | undefined,
    revision: number,
    valid: () => boolean,
    test = false,
  ) {
    if (
      !raw ||
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(raw) ||
      /^0+-0+-0+-0+-0+$/.test(raw)
    )
      return;
    const id = raw.toLowerCase();
    const path = kind + '/' + id;
    const key = revision + ':' + path + (test ? ':test' : '');
    const hit = cache.get(key);
    if (hit && hit.until > now()) return hit.value;
    const waiting = pending.get(key);
    if (waiting) return waiting;
    if (pending.size >= 4) return;
    const result = tail
      .then(async () => {
        const delay = earliest - now();
        if (delay > 0) await sleep(Math.ceil(delay));
        if (!valid()) return;
        earliest = now() + 1000;
        const response = await send(
          'https://musicbrainz.org/ws/2/' + path + '?inc=genres&fmt=json',
          {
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
          },
        );
        const data = JSON.parse(
          (await bytes(response, 65536)).toString('utf8'),
        );
        const value = summary(kind, id, data);
        if (!valid() || value === undefined) return;
        if (!test) {
          cache.set(key, { value, until: now() + 3600000 });
          if (cache.size > 128) cache.delete(cache.keys().next().value!);
        }
        return value;
      })
      .catch(() => undefined)
      .finally(() => pending.delete(key));
    pending.set(key, result);
    tail = result.then(() => {});
    return result;
  }
  return { read, clear: () => cache.clear() };
}

export function registerMetadata(
  app: FastifyInstance,
  db: DatabaseSync,
  authorize: (req: FastifyRequest, level: 'user' | 'admin' | 'recent') => User,
  resolveAlbum: (input: Record<string, string>) => Music,
  transport: Transport = {},
) {
  const path = '/api/v1/metadata';
  const mb = client(transport);
  function status() {
    const row = db
      .prepare(
        'SELECT revision,artist,album,tested,available FROM metadata_settings WHERE id=1',
      )
      .get();
    if (!row) throw new ApiError(503, 'Metadata settings are unavailable.');
    return {
      revision: Number(row.revision),
      artist: String(row.artist),
      album: String(row.album),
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
  app.post(path + '/save', async (req) =>
    transaction(db, () => {
      const actor = authorize(req, 'recent');
      const { revision, artist, album } = body(
        req,
        'revision',
        'artist',
        'album',
      );
      current(revision);
      if (
        ![artist, album].every(
          (value) => value === 'Lidarr' || value === 'MusicBrainz',
        )
      )
        throw new ApiError(400, 'Select a supported provider.');
      db.prepare(
        'UPDATE metadata_settings SET artist=?, album=?, revision=revision+1, tested=NULL, available=NULL WHERE id=1',
      ).run(artist, album);
      audit(actor, 'metadata.save');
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
      if (state.artist !== 'MusicBrainz' && state.album !== 'MusicBrainz')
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
      authorize(req, 'user');
      return valid() ? { album, artist } : {};
    },
  );
}
