import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ApiError, body } from './auth.mts';
import { digest, token, transaction } from './database.mts';
import type { Library, MediaCandidate } from './media.mts';
import { recordHealth } from './health.mts';
import { ServiceDnsError } from './service-request.mts';
import { serviceIdentity } from './remote.mts';
import { inspectLidarr } from './lidarr-setup.mts';
import { revokeLibrarySync } from './library-sync.mts';
import { players } from '../shared/platform.mts';
import {
  activePlatform,
  adoptPlatform,
  platformStatus,
  setPlatform,
} from './platform.mts';
import { maxShares, type Player } from '../shared/library-sync.mts';
import type {
  ConnectionSettings,
  Integration as Lidarr,
  StagedConnection,
} from './credentials.mts';
import type {
  Source,
  SetupStatus,
  Inspection,
  Choice,
  Selection,
} from '../shared/contracts.mts';

type Saved = {
  scope: string;
  library: string;
  version: string;
  checked: number;
  summary: string;
};
const names: Source[] = ['Lidarr', ...players];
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
  connections?: ConnectionSettings,
) {
  const saved = (name: Source) =>
    db.prepare('SELECT * FROM connections WHERE source=?').get(name) as
      Saved | undefined;
  const candidate = (name: Source) => candidates.find((c) => c.name === name);
  function scope(name: Source) {
    return name === 'Lidarr'
      ? lidarr
        ? digest(serviceIdentity(lidarr))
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
  const ready = candidates.flatMap((client) => {
    const id = client.defaultId || current(client.name)?.library;
    return id ? [{ client, id }] : [];
  });
  adoptPlatform(
    db,
    ready.map(({ client }) => client.name),
  );
  const libraries = ready
    .filter(({ client }) => client.name === activePlatform(db))
    .map(({ client, id }) => client.connect(id));
  function share(name: Player) {
    if (activePlatform(db) !== name) return;
    const client = candidate(name);
    const row = current(name);
    const selection = client?.defaultId || row?.library;
    if (!client?.scanner || !selection) return;
    return {
      key: digest(
        JSON.stringify([
          client.scope,
          selection,
          row?.checked,
          client.scanner.fingerprint,
        ]),
      ),
      selection,
      scanner: client.scanner,
    };
  }
  function status(): SetupStatus {
    const settings = db.prepare('SELECT * FROM settings WHERE id=1').get()!;
    const platform = platformStatus(db);
    return {
      platform,
      revision: Number(settings.revision),
      complete: !!settings.setupComplete,
      services: names.map((name) => {
        const removed = db
          .prepare(
            "SELECT 1 FROM library_sync WHERE source=? AND issue='removed'",
          )
          .get(name);
        const row = !removed ? current(name) : undefined;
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
          connection: connections?.describe(name),
          configured: !!scope(name),
          active:
            name === 'Lidarr'
              ? !!lidarr
              : platform.source === name &&
                !removed &&
                !!(row || candidate(name)?.defaultId),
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

  async function inspect(
    source: Source,
    staged?: StagedConnection,
  ): Promise<Inspection> {
    const service =
      staged?.client ?? (source === 'Lidarr' ? lidarr : candidate(source));
    if (!service)
      throw new ApiError(409, 'Configure the service on the server first.');
    if ('read' in service) return inspectLidarr(service.read);
    try {
      const result = await service.inspect();
      if (!result.libraries.length) throw Error();
      return result;
    } catch (error) {
      if (error instanceof ServiceDnsError)
        throw new ApiError(409, error.hint(source));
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
    runtime: {
      busy: () => boolean;
      replace: (client?: Lidarr) => void;
      remove: (name: Source) => void;
    },
  ) {
    const tests = new Map<
      string,
      {
        account: number;
        source: Source;
        revision: number;
        at: number;
        options: Inspection;
        session: string;
        staged?: StagedConnection;
      }
    >();
    const binding = (req: FastifyRequest) =>
      digest(
        req.cookies['__Host-lidseerr'] ?? req.cookies['lidseerr-dev'] ?? '',
      );
    const lifetime = 300000;
    // A staged client may hold a replacement secret until save. Bound
    // retention even if the administrator closes the browser.
    const cleanup = setInterval(() => {
      for (const [id, test] of tests)
        if (Date.now() - test.at >= lifetime) tests.delete(id);
    }, 10000);
    cleanup.unref();
    app.addHook('onClose', async () => {
      clearInterval(cleanup);
      tests.clear();
    });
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
    async function checkService(
      req: FastifyRequest,
      source: Source,
      staged?: StagedConnection,
    ) {
      const revision = status().revision;
      const level = staged ? 'recent' : 'admin';
      const options = await run(source, () => inspect(source, staged));
      const user = authorize(req, level);
      if (status().revision !== revision) throw stale();
      const check = token();
      const session = binding(req);
      if (staged) {
        for (const [id, previous] of tests)
          if (
            previous.staged &&
            previous.source === source &&
            previous.session === session
          )
            tests.delete(id);
      }
      tests.set(check, {
        account: user.id,
        source,
        revision,
        at: Date.now(),
        options,
        session,
        staged,
      });
      if (tests.size > 32) tests.delete(tests.keys().next().value!);
      return { check, revision, options };
    }
    app.post('/api/v1/setup/check', limits, async (req) => {
      authorize(req, 'admin');
      return checkService(req, nameOf(body(req, 'source').source));
    });
    app.post(
      '/api/v1/setup/connection',
      {
        bodyLimit: 12288,
        config: { rateLimit: { max: 10, timeWindow: 60000 } },
      },
      async (req) => {
        const user = authorize(req, 'recent');
        const input = body(
          req,
          'source',
          'url',
          'key',
          'allowHttp',
          'revision',
          ...(Object.hasOwn(req.body ?? {}, 'publicHost')
            ? ['publicHost']
            : []),
        );
        const name = nameOf(input.source);
        if (!connections)
          throw new ApiError(409, 'Connection editing is unavailable.');
        if (input.revision !== String(status().revision)) throw stale();
        if (!['0', '1'].includes(input.allowHttp))
          throw new ApiError(400, 'Choose a valid transport.');
        const staged = connections.stage(
          name,
          input.url,
          input.key,
          input.allowHttp === '1',
          input.publicHost,
        );
        function audit(outcome: string) {
          db.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(
            'setup',
            Date.now(),
            user.username,
            'test-' + name,
            outcome,
          );
        }
        try {
          const checked = await checkService(req, name, staged);
          audit('success');
          return checked;
        } catch (error) {
          audit('failed');
          if (
            error instanceof ApiError &&
            [401, 403, 409, 504].includes(error.statusCode)
          )
            throw error;
          throw new ApiError(
            502,
            'Connection test failed. Check the address, permissions and key. The current connection is unchanged.',
          );
        }
      },
    );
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
        ...(Object.hasOwn(req.body ?? {}, 'share') ? ['share'] : []),
        ...(Object.hasOwn(req.body ?? {}, 'activate') ? ['activate'] : []),
      );
      const name = nameOf(data.source);
      const { revision, root, quality, metadata, library } = data;
      const test = tests.get(data.check);
      if (
        !test ||
        test.account !== user.id ||
        test.session !== binding(req) ||
        test.source !== name ||
        test.revision !== status().revision ||
        String(test.revision) !== revision ||
        Date.now() - test.at >= lifetime
      )
        throw stale();
      return run(name, async () => {
        const staged = test.staged;
        const options = await inspect(name, staged);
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
          if (
            library ||
            data.share !== undefined ||
            data.activate !== undefined
          )
            throw invalid();
          summary = [
            label(options.folders, root),
            label(options.quality, quality),
            label(options.metadata, metadata),
          ].join(' · ');
        } else {
          if (root || quality || metadata) throw invalid();
          const selected = library.split(',');
          if (
            selected.length > maxShares ||
            new Set(selected).size !== selected.length ||
            selected.slice().sort().join(',') !== library ||
            (selected.length > 1 &&
              (name === 'Navidrome' || data.share !== library)) ||
            (data.share !== undefined && data.share !== library)
          )
            throw invalid();
          const platform = platformStatus(db);
          if (data.activate !== undefined && data.activate !== name)
            throw invalid();
          if (
            (platform.conflict ||
              (platform.source && platform.source !== name)) &&
            (data.activate !== name || data.share !== library)
          )
            throw new ApiError(
              409,
              'Confirm the media server change and shared music selection.',
            );
          summary = selected
            .map((id) => label(options.libraries, id))
            .join(' · ');
          try {
            const target = staged?.client ?? candidate(name);
            if (!target || !('connect' in target)) throw invalid();
            active = target.connect(library);
            await active.browse('', '');
          } catch {
            throw new ApiError(
              502,
              'Cannot read that music library. Previous settings are unchanged.',
            );
          }
        }
        const destination = staged?.scope ?? scope(name);
        if (!destination) throw stale();
        let files: ReturnType<StagedConnection['persist']> | undefined;
        try {
          commit(req, revision, 'configure-' + name, () => {
            if (
              tests.get(data.check) !== test ||
              Date.now() - test.at >= lifetime
            )
              throw stale();
            // Existing requests are bound to this revision. Record a fresh
            // health check separately when re-saving the same target.
            const previous = saved(name);
            let checked = Math.max(Date.now(), (previous?.checked ?? 0) + 1);
            if (name === 'Lidarr') {
              if (staged && runtime.busy())
                throw new ApiError(
                  409,
                  'An import check is running. Try again shortly.',
                );
              if (
                staged &&
                previous &&
                previous.scope !== destination &&
                db
                  .prepare(
                    "SELECT 1 FROM requests WHERE decision='approved' AND processing<>'finished' LIMIT 1",
                  )
                  .get()
              )
                throw new ApiError(
                  409,
                  'Finish active imports before switching Lidarr servers.',
                );
              const old = submissionConfig();
              if (
                old &&
                old.scope === destination &&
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
            if (staged) files = staged.persist();
            if (name !== 'Lidarr') {
              // A recheck with identical access must not revoke invitations or
              // erase a healthy scan. Explicitly reselecting a revoked share,
              // rotating credentials or changing libraries starts a new grant.
              if (
                !staged &&
                previous?.scope === destination &&
                previous.library === library &&
                previous.version === options.version &&
                previous.summary === summary &&
                status().services.some((s) => s.name === name && s.active)
              )
                checked = previous.checked;
              else setPlatform(db, name);
            }
            recordHealth(
              db,
              name,
              destination,
              options.version,
              staged ? 'A' : undefined,
            );
            db.prepare(
              'INSERT OR REPLACE INTO connections(source,scope,version,library,summary,checked) VALUES(?,?,?,?,?,?)',
            ).run(
              name,
              destination,
              options.version,
              library,
              summary,
              checked,
            );
          });
        } catch (error) {
          files?.rollback();
          throw error;
        }
        // No asynchronous work between committing a verified selection and
        // swapping the client. Previous requests keep their original scope.
        tests.clear();
        staged?.activate();
        if (staged && 'read' in staged.client) {
          lidarr = staged.client;
          runtime.replace(lidarr);
        }
        if (active) {
          for (const other of players)
            if (other !== name) runtime.remove(other);
          replaceLibrary(active);
        }
        files?.committed();
        return status();
      });
    });
    app.post('/api/v1/setup/disconnect', limits, async (req) => {
      authorize(req, 'recent');
      const { source, revision } = body(req, 'source', 'revision');
      const name = nameOf(source);
      if (!connections || pending.has(name))
        throw new ApiError(409, 'The connection is unavailable or busy.');
      let apply: () => void;
      commit(req, revision, 'disconnect-' + name, () => {
        if (name === 'Lidarr') {
          if (
            runtime.busy() ||
            db
              .prepare(
                `SELECT 1 FROM requests WHERE decision='pending' OR (decision='approved' AND processing<>'finished')
            UNION ALL SELECT 1 FROM jobs WHERE kind='submit' AND state IN ('queued','leased') LIMIT 1`,
              )
              .get()
          )
            throw new ApiError(
              409,
              'Finish active requests and import checks before disconnecting Lidarr.',
            );
          db.exec(
            'UPDATE settings SET rootFolderId=NULL,qualityProfileId=NULL,metadataProfileId=NULL WHERE id=1',
          );
        }
        apply = connections.disconnect(name);
        if (name !== 'Lidarr') {
          const platform = platformStatus(db);
          if (
            platform.source === name ||
            (platform.conflict &&
              !players.some(
                (other) =>
                  other !== name &&
                  (candidate(other)?.defaultId || saved(other)),
              ))
          )
            setPlatform(db, '');
          else revokeLibrarySync(db, name);
        }
        db.prepare(
          "UPDATE preferences SET defaultSource='',revision=revision+1 WHERE defaultSource=?",
        ).run(name);
        db.prepare('DELETE FROM connections WHERE source=?').run(name);
        db.prepare('DELETE FROM service_health WHERE source=?').run(name);
      });
      tests.clear();
      apply!();
      if (name === 'Lidarr') {
        lidarr = undefined;
        runtime.replace();
      } else runtime.remove(name);
      return status();
    });
    app.post('/api/v1/setup/finish', limits, async (req) => {
      authorize(req, 'recent');
      const { revision } = body(req, 'revision');
      return commit(req, revision, 'finish-setup', () => {
        if (platformStatus(db).conflict)
          throw new ApiError(
            409,
            'Choose one media server before finishing setup.',
          );
        db.prepare('UPDATE settings SET setupComplete=1 WHERE id=1').run();
      });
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
    share,
    candidate,
    pending,
  };
}
