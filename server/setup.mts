import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ApiError, body } from './auth.mts';
import { digest, token, transaction } from './database.mts';
import type { Library, MediaCandidate } from './media.mts';
import { recordHealth } from './health.mts';
import { inspectLidarr } from './lidarr-setup.mts';
import type { Read } from './service.mts';
import type {
  Source,
  SetupStatus,
  Inspection,
  Choice,
  Selection,
} from '../shared/contracts.mts';

type Lidarr = { base: string; read: Read };
type Saved = {
  scope: string;
  library: string;
  version: string;
  checked: number;
  summary: string;
};
const names: Source[] = ['Lidarr', 'Plex', 'Jellyfin', 'Navidrome'];
const limits = { config: { rateLimit: { max: 20, timeWindow: 60000 } } };
const stale = () =>
  new ApiError(
    409,
    'Settings changed. Reload setup and check the service again.',
  );

export function setupRegistry(
  db: DatabaseSync,
  lidarr: Lidarr | undefined,
  candidates: MediaCandidate[],
) {
  const saved = (name: Source) =>
    db.prepare('SELECT * FROM connections WHERE source=?').get(name) as
      Saved | undefined;
  const candidate = (name: Source) => candidates.find((c) => c.name === name);
  function scope(name: Source) {
    return name === 'Lidarr'
      ? lidarr
        ? digest(lidarr.base)
        : undefined
      : candidate(name)?.scope;
  }
  function current(name: Source) {
    const row = saved(name),
      fixed = candidate(name)?.defaultId;
    return row && row.scope === scope(name) && (!fixed || fixed === row.library)
      ? row
      : undefined;
  }
  const libraries = candidates.flatMap((c) => {
    const id = c.defaultId || current(c.name)?.library;
    return id ? [c.connect(id)] : [];
  });
  function status(): SetupStatus {
    const settings = db.prepare('SELECT * FROM settings WHERE id=1').get()!;
    return {
      revision: Number(settings.revision),
      complete: !!settings.setupComplete,
      services: names.map((name) => {
        const row = current(name);
        const selection: Selection = {
          root: '',
          quality: '',
          metadata: '',
          library: row?.library ?? '',
        };
        if (row && name === 'Lidarr') {
          selection.root = String(settings.rootFolderId);
          selection.quality = String(settings.qualityProfileId);
          selection.metadata = String(settings.metadataProfileId);
        }
        return {
          name,
          configured: !!scope(name),
          active:
            name === 'Lidarr'
              ? !!lidarr
              : !!(row || candidate(name)?.defaultId),
          verified: row
            ? {
                version: row.version,
                checked: row.checked,
                summary: row.summary,
                selection,
              }
            : undefined,
        };
      }),
    };
  }

  async function inspect(source: Source): Promise<Inspection> {
    if (lidarr && source === 'Lidarr') return inspectLidarr(lidarr.read);
    const service = candidate(source);
    if (!service)
      throw new ApiError(409, 'Configure the service on the server first.');
    try {
      const result = await service.inspect();
      if (!result.libraries.length) throw Error();
      return result;
    } catch {
      throw new ApiError(
        502,
        'Cannot list music libraries. Check the server, key, permissions and music folders.',
      );
    }
  }
  const pending = new Set<Source>();
  function register(
    app: FastifyInstance,
    authorize: (
      req: FastifyRequest,
      level: 'admin' | 'recent',
    ) => { id: number; username: string },
    replaceLibrary: (library: Library) => void,
  ) {
    const tests = new Map<
      string,
      {
        account: number;
        source: Source;
        revision: number;
        at: number;
        options: Inspection;
      }
    >();
    function nameOf(value: string) {
      const name = names.find((n) => n === value);
      if (!name) throw new ApiError(400, 'Unknown service.');
      return name;
    }
    async function run<T>(name: Source, job: () => Promise<T>) {
      if (pending.has(name))
        throw new ApiError(409, 'A check is already running for this service.');
      pending.add(name);
      try {
        return await job();
      } finally {
        pending.delete(name);
      }
    }
    function commit(
      req: FastifyRequest,
      revision: string,
      action: string,
      update: () => void,
    ) {
      return transaction(db, () => {
        const user = authorize(req, 'recent');
        if (String(status().revision) !== revision) throw stale();
        update();
        db.prepare('UPDATE settings SET revision=revision+1 WHERE id=1').run();
        db.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(
          'setup',
          Date.now(),
          user.username,
          action,
          'success',
        );
        return status();
      });
    }
    app.get('/api/v1/setup', async (req) => {
      authorize(req, 'admin');
      return status();
    });
    app.post('/api/v1/setup/check', limits, async (req) => {
      authorize(req, 'admin');
      const source = nameOf(body(req, 'source').source);
      const revision = status().revision;
      const options = await run(source, () => inspect(source));
      const user = authorize(req, 'admin');
      if (status().revision !== revision) throw stale();
      const check = token();
      tests.set(check, {
        account: user.id,
        source,
        revision,
        at: Date.now(),
        options,
      });
      if (tests.size > 32) tests.delete(tests.keys().next().value!);
      return { check, revision, options };
    });
    app.post('/api/v1/setup/save', limits, async (req) => {
      const user = authorize(req, 'recent');
      const data = body(
        req,
        'source',
        'check',
        'revision',
        'root',
        'quality',
        'metadata',
        'library',
      );
      const name = nameOf(data.source);
      const { revision, root, quality, metadata, library } = data;
      const test = tests.get(data.check);
      if (
        !test ||
        test.account !== user.id ||
        test.source !== name ||
        test.revision !== status().revision ||
        String(test.revision) !== revision ||
        Date.now() - test.at > 300000
      )
        throw stale();
      return run(name, async () => {
        const options = await inspect(name);
        if (JSON.stringify(options) !== JSON.stringify(test.options))
          throw stale();
        const invalid = () =>
          new ApiError(400, 'Select valid settings from the current service.');
        function label(list: Choice[], id: string) {
          const entry = list.find((v) => v.id === id);
          if (!entry) throw invalid();
          return entry.name;
        }
        let summary: string, active: Library | undefined;
        if ('folders' in options) {
          if (library) throw invalid();
          summary = [
            label(options.folders, root),
            label(options.quality, quality),
            label(options.metadata, metadata),
          ].join(' · ');
        } else {
          if (root || quality || metadata) throw invalid();
          summary = label(options.libraries, library);
          try {
            active = candidate(name)!.connect(library);
            await active.browse('', '');
          } catch {
            throw new ApiError(
              502,
              'Cannot read that music library. Previous settings are unchanged.',
            );
          }
        }
        const state = commit(req, revision, 'configure-' + name, () => {
          // Existing requests are bound to this revision. Record a fresh
          // health check separately when re-saving the same target.
          const previous = saved(name);
          let checked = Math.max(Date.now(), (previous?.checked ?? 0) + 1);
          if (name === 'Lidarr') {
            const old = submissionConfig();
            if (
              old &&
              old.root === Number(root) &&
              old.quality === Number(quality) &&
              old.metadata === Number(metadata) &&
              previous?.version === options.version
            )
              checked = old.revision;
            else if (
              previous &&
              db
                .prepare(
                  `SELECT 1 FROM requests WHERE decision='pending' OR processing='queued' UNION ALL SELECT 1 FROM jobs WHERE kind='submit' AND state IN ('queued','leased') LIMIT 1`,
                )
                .get()
            )
              throw new ApiError(
                409,
                'Resolve pending requests and queued submissions before changing Lidarr profiles.',
              );
            db.prepare(
              'UPDATE settings SET rootFolderId=?,qualityProfileId=?,metadataProfileId=? WHERE id=1',
            ).run(Number(root), Number(quality), Number(metadata));
          }
          recordHealth(db, name, scope(name)!, options.version);
          db.prepare(
            'INSERT OR REPLACE INTO connections(source,scope,version,library,summary,checked) VALUES(?,?,?,?,?,?)',
          ).run(name, scope(name)!, options.version, library, summary, checked);
        });
        tests.delete(data.check);
        if (active) replaceLibrary(active);
        return state;
      });
    });
    app.post('/api/v1/setup/finish', limits, async (req) => {
      authorize(req, 'recent');
      const { revision } = body(req, 'revision');
      return commit(req, revision, 'finish-setup', () =>
        db.prepare('UPDATE settings SET setupComplete=1 WHERE id=1').run(),
      );
    });
  }
  function metadataProfile() {
    if (!current('Lidarr')) return;
    const id = db
      .prepare('SELECT metadataProfileId FROM settings WHERE id=1')
      .get()?.metadataProfileId;
    return typeof id === 'number' ? id : undefined;
  }
  function submissionConfig() {
    const row = current('Lidarr');
    if (!row) return;
    const settings = db
      .prepare(
        'SELECT rootFolderId AS root, qualityProfileId AS quality, metadataProfileId AS metadata FROM settings WHERE id=1',
      )
      .get() as { root: number; quality: number; metadata: number };
    if (
      ![settings.root, settings.quality, settings.metadata].every(
        (id) => Number.isSafeInteger(id) && id > 0,
      )
    )
      return;
    return { ...settings, scope: row.scope, revision: row.checked };
  }
  return {
    libraries,
    register,
    metadataProfile,
    submissionConfig,
    status,
    scope,
    candidate,
    pending,
  };
}
