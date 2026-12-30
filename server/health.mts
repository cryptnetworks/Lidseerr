import { setPlatform } from './platform.mts';
import { jobCounts } from './jobs.mts';
import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type {
  HealthStatus,
  SetupService,
  Source,
  User,
} from '../shared/contracts.mts';
import type { setupRegistry } from './setup.mts';
import type { Integration, Rotations, Slot } from './credentials.mts';
import type { Library, MediaCandidate } from './media.mts';
import { inspectLidarr } from './lidarr-setup.mts';
import { transaction } from './database.mts';
import { ApiError, body } from './auth.mts';

export function recordHealth(
  db: DatabaseSync,
  source: Source,
  scope: string,
  version?: string,
  slot?: Slot,
) {
  db.prepare(
    `INSERT INTO service_health(source,scope,checked,healthy,version,slot) VALUES(?,?,?,?,?,coalesce(?,'A'))
  ON CONFLICT(source) DO UPDATE SET scope=excluded.scope,checked=excluded.checked,healthy=excluded.healthy,
  version=coalesce(excluded.version,CASE WHEN scope=excluded.scope THEN version END),
  slot=CASE WHEN scope=excluded.scope THEN coalesce(?,slot) ELSE excluded.slot END`,
  ).run(
    source,
    scope,
    Date.now(),
    Number(!!version),
    version ?? null,
    slot ?? null,
    slot ?? null,
  );
}

async function probe(
  service: SetupService,
  client: Integration | MediaCandidate,
) {
  const selected = service.verified?.selection;
  let library: Library | undefined;
  if ('read' in client) {
    const { version, folders, metadata, quality } = await inspectLidarr(
      client.read,
    );
    if (
      selected &&
      (!folders.some((c) => c.id === selected.root) ||
        !metadata.some((c) => c.id === selected.metadata) ||
        !quality.some((c) => c.id === selected.quality))
    )
      throw Error('Invalid profiles');
    return { version, library };
  }
  const { version, libraries } = await client.inspect();
  if (!libraries.length) throw Error('Missing libraries');
  const id = selected?.library || client.defaultId;
  if (id) {
    if (!id.split(',').every((part) => libraries.some((c) => c.id === part)))
      throw Error('Missing selection');
    library = client.connect(id);
    await library.browse('', '');
  }
  return { version, library };
}

export function registerHealth(
  app: FastifyInstance,
  db: DatabaseSync,
  authorize: (req: FastifyRequest, level: 'staff' | 'admin' | 'recent') => User,
  setup: ReturnType<typeof setupRegistry>,
  currentLidarr: () => Integration | undefined,
  rotations: Rotations,
  ready: () => boolean,
  catalog: (name: Source) => number | undefined,
  replaceLibrary: (library: Library) => void,
) {
  function snapshot(admin: boolean): HealthStatus {
    const { revision, services, platform } = setup.status();
    const deliveries = db
      .prepare(
        `SELECT count(*) FILTER(WHERE state IN ('queued','sending')) AS pending,
    count(*) FILTER(WHERE state='failed') AS failed,count(*) FILTER(WHERE state='uncertain') AS uncertain FROM discord_delivery`,
      )
      .get() as HealthStatus['deliveries'];
    const progress = db
      .prepare(
        `SELECT max(checked) AS checked,count(*) FILTER(WHERE failed=1) AS failed FROM request_progress`,
      )
      .get() as HealthStatus['progress'];
    return {
      revision,
      ready: ready(),
      writes: !!currentLidarr()?.write,
      jobs: jobCounts(db),
      deliveries,
      progress,
      services: services
        .filter((s) => s.name === 'Lidarr' || s.name === platform?.source)
        .map(({ name, active, configured, verified, connection }) => {
          const health = db
            .prepare(
              'SELECT version,checked,healthy FROM service_health WHERE source=? AND scope=?',
            )
            .get(name, setup.scope(name) ?? null);
          const raw = String(health?.version ?? verified?.version ?? '');
          const credentials = rotations.get(name);
          return {
            name,
            active,
            configured,
            version: /^\d{1,6}(?:\.\d{1,9}){2,3}$/.test(raw) ? raw : undefined,
            checked: health ? Number(health.checked) : verified?.checked,
            healthy: health ? !!health.healthy : verified ? true : undefined,
            catalog: catalog(name),
            ...(admin && configured && !connection?.managed
              ? { slot: credentials?.current ?? 'A', alternate: !!credentials }
              : {}),
          };
        }),
    };
  }
  const route = '/api/v1/integrations';
  app.get(route + '/readiness', async (req) => {
    authorize(req, 'staff');
    const state = snapshot(false);
    const lidarr = state.services.find((s) => s.name === 'Lidarr');
    return {
      catalog:
        !!lidarr?.active &&
        lidarr.healthy !== false &&
        !!(lidarr.checked || lidarr.catalog),
      review: !!db
        .prepare("SELECT 1 FROM users WHERE enabled=1 AND role='admin'")
        .get(),
      configured: !!setup.submissionConfig(),
      ready: state.ready,
      writes: state.writes,
      checked: state.progress.checked,
      imported: Number(
        db
          .prepare(
            "SELECT count(*) AS total FROM request_progress p JOIN request_context c ON c.requestId=p.requestId WHERE c.scope=? AND p.library='imported' AND p.failed=0",
          )
          .get(setup.scope('Lidarr') ?? null)?.total,
      ),
    };
  });
  app.get(route, async (req) =>
    snapshot(authorize(req, 'staff').role === 'admin'),
  );
  for (const rotate of [false, true]) {
    const level = rotate ? 'recent' : 'admin';
    app.post(
      route + (rotate ? '/rotate' : '/test'),
      { config: { rateLimit: { max: 12, timeWindow: 60000 } } },
      async (req) => {
        const actor = authorize(req, level);
        const input = rotate
          ? body(req, 'source', 'revision', 'slot')
          : body(req, 'source', 'revision');
        const state = setup.status();
        const service = state.services.find((s) => s.name === input.source);
        if (
          !service?.configured ||
          (service.name !== 'Lidarr' &&
            (!service.active || state.platform?.source !== service.name))
        )
          throw new ApiError(400, 'Select a configured service.');
        const name = service.name;
        const scope = setup.scope(name)!;
        const slots = rotations.get(name);
        function audit(outcome: string) {
          db.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(
            'setup',
            Date.now(),
            actor.username,
            (rotate ? 'rotate-' : 'test-') + name,
            outcome,
          );
        }
        const stale = () =>
          new ApiError(409, 'Settings changed. Refresh and try again.');
        if (
          String(state.revision) !== input.revision ||
          (rotate && (!slots || input.slot !== slots.current))
        ) {
          audit('stale');
          throw stale();
        }
        if (setup.pending.has(name)) {
          audit('busy');
          throw new ApiError(409, 'A check is already in progress.');
        }
        const busy = new ApiError(
          409,
          'A submission is running. Retry when it finishes.',
        );
        setup.pending.add(name);
        try {
          const staged = rotate ? slots!.stage() : undefined;
          const client =
            staged?.client ??
            (name === 'Lidarr' ? currentLidarr() : setup.candidate(name));
          if (!client) throw Error();
          const { version, library } = await probe(service, client);
          if (
            rotate &&
            service.verified &&
            service.verified.version !== version
          )
            throw Error();
          transaction(db, () => {
            authorize(req, level);
            if (
              state.revision !== setup.status().revision ||
              setup.scope(name) !== scope
            )
              throw stale();
            if (staged) {
              if (!staged.unchanged()) throw Error();
              if (name !== 'Lidarr') setPlatform(db, name);
              if (
                name === 'Lidarr' &&
                db
                  .prepare(
                    "SELECT 1 FROM jobs WHERE kind='submit' AND state='leased'",
                  )
                  .get()
              )
                throw busy;
              db.exec('UPDATE settings SET revision=revision+1 WHERE id=1');
            }
            recordHealth(
              db,
              name,
              scope,
              version,
              staged ? (slots!.current === 'A' ? 'B' : 'A') : undefined,
            );
            audit('success');
          });
          // No await between commit and swapping in the validated clients.
          staged?.activate();
          if (staged && library) replaceLibrary(library);
        } catch (error) {
          authorize(req, level);
          if (state.revision !== setup.status().revision) {
            audit('stale');
            throw stale();
          }
          if (error === busy) {
            audit('busy');
            throw busy;
          }
          transaction(db, () => {
            if (!rotate) recordHealth(db, name, scope);
            audit('failed');
          });
          throw new ApiError(
            502,
            rotate
              ? 'Alternate key check failed. Check permissions, version and saved choices. The active key is unchanged.'
              : 'Connection check failed. Check the server, active key and selected profiles or library.',
          );
        } finally {
          setup.pending.delete(name);
        }
        return snapshot(true);
      },
    );
  }
}
