import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type {
  Preferences,
  SystemSettings,
  User,
} from '../shared/contracts.mts';
import { ApiError, body } from './auth.mts';
import { transaction } from './database.mts';

type Details = Omit<SystemSettings, 'preferences'>;

export function createPreferenceTables(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE preferences(
      id INTEGER PRIMARY KEY CHECK(id=1),
      revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
      title TEXT NOT NULL DEFAULT 'Lidseerr' CHECK(length(title) BETWEEN 1 AND 40 AND title=trim(title)),
      defaultSource TEXT NOT NULL DEFAULT '' CHECK(defaultSource IN ('','Lidarr','Plex','Jellyfin','Navidrome')),
      hideRequested INTEGER NOT NULL DEFAULT 0 CHECK(hideRequested IN (0,1)),
      hideAvailable INTEGER NOT NULL DEFAULT 0 CHECK(hideAvailable IN (0,1)),
      cacheImages INTEGER NOT NULL DEFAULT 0 CHECK(cacheImages IN (0,1)),
      allowPartial INTEGER NOT NULL DEFAULT 1 CHECK(allowPartial IN (0,1)),
      allowEP INTEGER NOT NULL DEFAULT 1 CHECK(allowEP IN (0,1)),
      dnsCacheEnabled INTEGER NOT NULL DEFAULT 0 CHECK(dnsCacheEnabled IN (0,1)),
      dnsCacheForceMinTtl INTEGER NOT NULL DEFAULT 0 CHECK(dnsCacheForceMinTtl BETWEEN 0 AND 60),
      dnsCacheForceMaxTtl INTEGER NOT NULL DEFAULT 300 CHECK(dnsCacheForceMaxTtl BETWEEN 1 AND 3600 AND dnsCacheForceMaxTtl>=dnsCacheForceMinTtl),
      timeout INTEGER NOT NULL DEFAULT 12 CHECK(timeout BETWEEN 5 AND 60),
      pollMinutes INTEGER NOT NULL DEFAULT 1 CHECK(pollMinutes BETWEEN 1 AND 60),
      libraryHours INTEGER NOT NULL DEFAULT 6 CHECK(libraryHours BETWEEN 1 AND 24)
    ) STRICT;
    INSERT INTO preferences(id) VALUES(1);
  `);
}

export function preferences(db: DatabaseSync): Preferences {
  const row = db.prepare('SELECT * FROM preferences WHERE id=1').get();
  if (!row) throw new ApiError(503, 'Settings are unavailable.');
  return {
    revision: Number(row.revision),
    title: String(row.title),
    defaultSource: row.defaultSource as Preferences['defaultSource'],
    hideRequested: row.hideRequested === 1,
    hideAvailable: row.hideAvailable === 1,
    cacheImages: row.cacheImages === 1,
    allowPartial: row.allowPartial === 1,
    allowEP: row.allowEP === 1,
    dnsCacheEnabled: row.dnsCacheEnabled === 1,
    dnsCacheForceMinTtl: Number(row.dnsCacheForceMinTtl),
    dnsCacheForceMaxTtl: Number(row.dnsCacheForceMaxTtl),
    timeout: Number(row.timeout),
    pollMinutes: Number(row.pollMinutes),
    libraryHours: Number(row.libraryHours),
  };
}

function integer(value: string, min: number, max: number) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max || String(n) !== value)
    throw new ApiError(400, 'Use whole numbers within the supported range.');
  return n;
}

function flag(value: string) {
  if (value !== '0' && value !== '1')
    throw new ApiError(400, 'Invalid setting.');
  return Number(value);
}

export function registerPreferences(
  app: FastifyInstance,
  db: DatabaseSync,
  authorize: (req: FastifyRequest, level: 'admin' | 'recent') => User,
  details: () => Details,
  clearCache: () => void,
) {
  const path = '/api/v1/preferences';
  // Explicitly limit diagnostics to non-secret values even if the caller
  // also tracks private connection information.
  function snapshot() {
    const { origin, sources, images, feeds, writer, version, schema } =
      details();
    return {
      preferences: preferences(db),
      origin,
      sources,
      images,
      feeds,
      writer,
      version,
      schema,
    };
  }
  function audit(actor: User, action: 'preferences' | 'clear-cache') {
    db.prepare(
      "INSERT INTO events(key,time,actor,action,outcome) VALUES('setup',?,?,?,'success')",
    ).run(Date.now(), actor.username, action);
  }
  function flush() {
    try {
      clearCache();
    } catch {
      throw new ApiError(503, 'Could not clear the cache.');
    }
  }
  app.get(path, async (req) => {
    authorize(req, 'admin');
    return snapshot();
  });
  app.post(path, async (req) =>
    transaction(db, () => {
      const actor = authorize(req, 'recent');
      const input = body(
        req,
        'revision',
        'title',
        'defaultSource',
        'hideRequested',
        'hideAvailable',
        'cacheImages',
        'allowPartial',
        'allowEP',
        'timeout',
        'dnsCacheEnabled',
        'dnsCacheForceMinTtl',
        'dnsCacheForceMaxTtl',
        'pollMinutes',
        'libraryHours',
      );
      const revision = integer(input.revision, 1, Number.MAX_SAFE_INTEGER - 1);
      const title = input.title.normalize('NFC').trim();
      if (
        Array.from(title).length > 40 ||
        !/[\p{L}\p{N}\p{P}\p{S}]/u.test(title) ||
        /[\p{C}\p{Zl}\p{Zp}<>]/u.test(input.title)
      )
        throw new ApiError(
          400,
          'Choose a plain text title of 1–40 characters.',
        );
      if (
        input.defaultSource &&
        !details().sources.some((name) => name === input.defaultSource)
      )
        throw new ApiError(
          400,
          'Choose a connected music library or automatic selection.',
        );
      const previous = preferences(db);
      const minTTL = integer(input.dnsCacheForceMinTtl, 0, 60);
      const maxTTL = integer(
        input.dnsCacheForceMaxTtl,
        Math.max(1, minTTL),
        3600,
      );
      const pollMinutes = integer(input.pollMinutes, 1, 60);
      const libraryHours = integer(input.libraryHours, 1, 24);
      const updated = db
        .prepare(
          `
      UPDATE preferences SET revision=revision+1,title=?,defaultSource=?,hideRequested=?,hideAvailable=?,
        cacheImages=?,allowPartial=?,allowEP=?,dnsCacheEnabled=?,dnsCacheForceMinTtl=?,dnsCacheForceMaxTtl=?,timeout=?,pollMinutes=?,libraryHours=?
      WHERE id=1 AND revision=?
    `,
        )
        .run(
          title,
          input.defaultSource,
          flag(input.hideRequested),
          flag(input.hideAvailable),
          flag(input.cacheImages),
          flag(input.allowPartial),
          flag(input.allowEP),
          flag(input.dnsCacheEnabled),
          minTTL,
          maxTTL,
          integer(input.timeout, 5, 60),
          pollMinutes,
          libraryHours,
          revision,
        );
      if (updated.changes !== 1)
        throw new ApiError(409, 'Settings changed. Refresh before saving.');
      // Recompute pending timers from their last attempt. Never postpone work
      // already due or an explicit immediate check (due=0).
      const now = Date.now();
      if (previous.pollMinutes !== pollMinutes)
        db.prepare(
          "UPDATE request_progress SET due=attempted+? WHERE state<>'finished' AND due>?",
        ).run(pollMinutes * 60000, now);
      if (previous.libraryHours !== libraryHours)
        db.prepare(
          "UPDATE request_progress SET due=attempted+? WHERE state='finished' AND due>?",
        ).run(libraryHours * 3600000, now);
      audit(actor, 'preferences');
      if (
        previous.cacheImages !== (input.cacheImages === '1') ||
        previous.dnsCacheEnabled !== (input.dnsCacheEnabled === '1') ||
        previous.dnsCacheForceMinTtl !== minTTL ||
        previous.dnsCacheForceMaxTtl !== maxTTL
      )
        flush();
      return snapshot();
    }),
  );
  app.post(path + '/cache', async (req) =>
    transaction(db, () => {
      const actor = authorize(req, 'recent');
      body(req);
      audit(actor, 'clear-cache');
      flush();
      return snapshot();
    }),
  );
}
