import type { HealthStatus } from '../shared/contracts.mts';
import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { token, transaction } from './database.mts';
import { pruneEvents } from './audit.mts';
import { ApiError, body } from './auth.mts';
import { bytes } from './remote.mts';
import type { QueueReport, InstallationReport } from '../shared/operations.mts';

type Kind = 'maintenance' | 'submit' | 'reconcile' | 'notify';
type Lease = {
  id: number;
  kind: Kind;
  requestId: number | null;
  generation: number;
  attempts: number;
  lease: string;
};
type Handler = (job: Pick<Lease, 'requestId' | 'generation'>) => Promise<void>;
const hour = 3600000;
const leaseDuration = 60000;

export function createJobControls(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE job_controls(
      id INTEGER PRIMARY KEY CHECK(id=1),
      revision INTEGER NOT NULL DEFAULT 1,
      minutes INTEGER NOT NULL DEFAULT 60 CHECK(minutes IN (15,30,60)),
      next INTEGER NOT NULL DEFAULT 0,
      last INTEGER,
      manual INTEGER
    ) STRICT;
    INSERT INTO job_controls(id) VALUES(1);
  `);
}

const control = (db: DatabaseSync) =>
  db.prepare('SELECT * FROM job_controls WHERE id=1').get() as {
    revision: number;
    minutes: number;
    next: number;
    last: number | null;
    manual: number | null;
  };
const maintenanceJob = (db: DatabaseSync) =>
  db
    .prepare(
      "SELECT id,state FROM jobs WHERE kind='maintenance' AND state IN ('queued','leased') ORDER BY state,due,id LIMIT 1",
    )
    .get();

function releaseNumber(value: unknown) {
  if (typeof value !== 'string' || !/^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(value))
    return;
  return value.split('.').map(Number);
}

async function latestRelease(version: string) {
  // No installed version, instance ID, referrer, credentials or library
  // fields leave the server. Only a bounded numeric release tag comes back.
  const response = await fetch(
    'https://api.github.com/repos/cryptnetworks/Lidseerr/releases/latest',
    {
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(5000),
      headers: {
        'User-Agent': 'Lidseerr',
        Accept: 'application/vnd.github+json',
      },
    },
  );
  const data = JSON.parse((await bytes(response, 262144)).toString('utf8'));
  const tag = data?.tag_name;
  const current = releaseNumber(version.split('-')[0]);
  const latest =
    typeof tag === 'string' &&
    tag.startsWith('v') &&
    releaseNumber(tag.slice(1));
  if (!current || !latest || data.draft !== false || data.prerelease !== false)
    throw Error();
  const changed = latest.findIndex((part, index) => part !== current[index]);
  return {
    tag: String(tag),
    newer:
      changed < 0 ? version.includes('-') : latest[changed] > current[changed],
  };
}

// Generation identifies a single recurring check, delivery event or approval.
// A duplicate enqueue must never reset a lease, failure or completed operation.
export function enqueue(
  db: DatabaseSync,
  kind: Kind,
  requestId: number | null,
  generation: number,
  due = Date.now(),
) {
  return (
    db
      .prepare(
        `INSERT INTO jobs(kind, requestId, generation, due)
    VALUES(?,?,?,?) ON CONFLICT(operationKey) DO NOTHING`,
      )
      .run(kind, requestId, generation, due).changes === 1
  );
}

function fail(db: DatabaseSync, job: Lease, now: number) {
  // An interrupted submission may have changed Lidarr. Never replay it blindly.
  const state =
    job.kind === 'submit' ? 'review' : job.attempts >= 5 ? 'failed' : 'queued';
  const delay = Math.min(1000 * 2 ** (job.attempts - 1), 8000);
  const updated = db
    .prepare(
      `UPDATE jobs SET state=?,due=?,lease=NULL,expires=NULL
      WHERE id=? AND lease=?`,
    )
    .run(state, now + delay, job.id, job.lease);
  return updated.changes ? state : 'lost';
}

export function claim(db: DatabaseSync, kind: Kind, now = Date.now()) {
  return transaction(db, () => {
    // Recover a bounded number of interrupted jobs per poll.
    const expired = db
      .prepare(
        `SELECT id,kind,attempts,lease FROM jobs
        WHERE kind=? AND state='leased' AND expires<=? LIMIT 32`,
      )
      .all(kind, now);
    for (const job of expired) fail(db, job as Lease, now);
    return db
      .prepare(
        `UPDATE jobs SET state='leased', attempts=attempts+1, lease=?, expires=?
      WHERE id=(SELECT id FROM jobs WHERE kind=? AND state='queued' AND due<=?
        ORDER BY due,id LIMIT 1)
      RETURNING id,kind,requestId,generation,attempts,lease`,
      )
      .get(token(), now + leaseDuration, kind, now) as Lease | undefined;
  });
}

// The handler runs outside the SQLite transaction. A stale worker cannot ACK
// reclaimed work. Never serialize handler exceptions, job payloads or secrets.
export async function runOne(
  db: DatabaseSync,
  kind: Kind,
  handler: Handler,
  clock = Date.now,
  log: (line: string) => void = console.error,
) {
  const job = claim(db, kind, clock());
  if (!job) return 'idle';
  try {
    await handler({ requestId: job.requestId, generation: job.generation });
  } catch {
    const outcome = fail(db, job, clock());
    log(
      JSON.stringify({
        event: 'job_error',
        kind: job.kind,
        attempt: job.attempts,
        outcome,
      }),
    );
    return outcome;
  }
  const finished = db
    .prepare(
      `UPDATE jobs SET state='complete', lease=NULL, expires=NULL
      WHERE id=? AND lease=? AND expires>?`,
    )
    .run(job.id, job.lease, clock());
  return finished.changes ? 'complete' : 'lost';
}

function maintenance(db: DatabaseSync, now: number) {
  transaction(db, () => {
    pruneEvents(db, now);
    db.prepare('DELETE FROM sessions WHERE active<=? OR created<=?').run(
      now - hour / 2,
      now - 168 * hour,
    );
    db.prepare('DELETE FROM invitations WHERE expires<=?').run(now);
    db.prepare(
      "DELETE FROM jobs WHERE kind='maintenance' AND state='complete' AND due<?",
    ).run(now - 24 * hour);
  });
}

export function jobCounts(db: DatabaseSync) {
  return db
    .prepare(
      `SELECT count(*) FILTER (WHERE state='queued') AS queued,
      count(*) FILTER (WHERE state='leased') AS leased,
      count(*) FILTER (WHERE state='failed') AS failed,
      count(*) FILTER (WHERE state='review') AS review FROM jobs`,
    )
    .get() as HealthStatus['jobs'];
}

export function registerJobs(
  app: FastifyInstance,
  db: DatabaseSync,
  requireAdmin: (req: FastifyRequest) => unknown,
  recent?: (req: FastifyRequest) => { username: string },
  version = '',
) {
  let lastPoll = 0;
  let polling = false;
  let timer: ReturnType<typeof setInterval>;
  const poll = async () => {
    if (polling) return;
    polling = true;
    try {
      const now = Date.now();
      const schedule = control(db);
      if (now >= schedule.next) {
        transaction(db, () => {
          const width = schedule.minutes * 60000;
          if (!maintenanceJob(db)) {
            // Distinguish scheduled runs from legacy hourly generations
            // and manual runs, even after a change in cadence.
            const generation = Math.floor(now / 60000) + 1000000000;
            enqueue(db, 'maintenance', null, generation, now);
          }
          db.prepare(
            'UPDATE job_controls SET next=?,revision=revision+1 WHERE id=1',
          ).run(now + width);
        });
      }
      const outcome = await runOne(db, 'maintenance', async () =>
        maintenance(db, now),
      );
      if (outcome === 'complete')
        db.prepare(
          'UPDATE job_controls SET last=?,manual=NULL,revision=revision+1 WHERE id=1',
        ).run(Date.now());
      else if (outcome === 'failed')
        db.exec(
          'UPDATE job_controls SET manual=NULL,revision=revision+1 WHERE id=1',
        );
      lastPoll = Date.now();
    } catch {
      lastPoll = 0;
      console.error('{"event":"worker_unavailable"}');
    } finally {
      polling = false;
    }
  };
  app.addHook('onReady', async () => {
    await poll();
    timer = setInterval(() => void poll(), 5000);
    timer.unref();
  });
  app.addHook('preClose', async () => clearInterval(timer));
  const ready = () => lastPoll > 0 && Date.now() - lastPoll < 15000;
  app.get('/ready', async (_, reply) => {
    const ok = ready();
    return reply.code(ok ? 200 : 503).send({ ready: ok });
  });
  app.get('/api/v1/jobs', async (req) => {
    requireAdmin(req);
    return { ready: ready(), ...jobCounts(db) };
  });
  function report(): QueueReport {
    const schedule = control(db);
    const job = maintenanceJob(db);
    const last = db
      .prepare(
        "SELECT state FROM jobs WHERE kind='maintenance' ORDER BY id DESC LIMIT 1",
      )
      .get();
    return {
      revision: schedule.revision,
      minutes: schedule.minutes,
      next: schedule.next,
      last: schedule.last,
      ready: ready(),
      state: job
        ? job.state === 'leased'
          ? 'running'
          : 'queued'
        : last?.state === 'failed'
          ? 'failed'
          : 'idle',
      canCancel: job?.state === 'queued' && job.id === schedule.manual,
      totals: jobCounts(db),
    };
  }
  const log = (actor: string, action: string, outcome = 'success') =>
    db
      .prepare("INSERT INTO events VALUES('operations',?,?,?,?)")
      .run(Date.now(), actor, action, outcome);
  app.get('/api/v1/jobs/status', async (req) => {
    requireAdmin(req);
    return report();
  });
  app.post(
    '/api/v1/jobs/control',
    { config: { rateLimit: { max: 12, timeWindow: 60000 } } },
    async (req) => {
      if (!recent) throw new ApiError(403, 'Access denied.');
      const user = recent(req);
      const { action, minutes, revision } = body(
        req,
        'action',
        'minutes',
        'revision',
      );
      if (
        !['run', 'cancel', 'schedule'].includes(action) ||
        !['15', '30', '60'].includes(minutes)
      )
        throw new ApiError(
          400,
          'Choose a supported housekeeping action and interval.',
        );
      return transaction(db, () => {
        const prior = report();
        const stale = () =>
          new ApiError(409, 'Housekeeping changed. Refresh and try again.');
        if (String(prior.revision) !== revision) throw stale();
        const now = Date.now();
        if (action === 'run') {
          if (
            polling ||
            maintenanceJob(db) ||
            !enqueue(db, 'maintenance', null, now, now)
          )
            throw stale();
          db.prepare(
            'UPDATE job_controls SET manual=?,revision=revision+1 WHERE id=1',
          ).run(maintenanceJob(db)!.id);
        } else if (action === 'cancel') {
          // Never cancel a claimed job or delete anything beyond an
          // administrator-queued housekeeping run.
          if (
            !prior.canCancel ||
            !db
              .prepare(
                "DELETE FROM jobs WHERE kind='maintenance' AND state='queued' AND id=(SELECT manual FROM job_controls WHERE id=1)",
              )
              .run().changes
          )
            throw stale();
          db.exec(
            'UPDATE job_controls SET manual=NULL,revision=revision+1 WHERE id=1',
          );
        } else {
          db.prepare(
            'UPDATE job_controls SET minutes=?,next=?,revision=revision+1 WHERE id=1',
          ).run(
            Number(minutes),
            Math.min(prior.next, now + Number(minutes) * 60000),
          );
        }
        log(user.username, 'maintenance-' + action);
        return report();
      });
    },
  );
  function installation(): InstallationReport {
    const totals = db
      .prepare(
        `SELECT count(*) AS requests,count(*) FILTER(WHERE decision='pending') AS pending,
      count(*) FILTER(WHERE processing='finished') AS completed FROM requests`,
      )
      .get()!;
    const services = db
      .prepare(
        'SELECT count(*) AS checked,count(*) FILTER(WHERE healthy=0) AS unhealthy FROM service_health',
      )
      .get()!;
    return {
      channel: releaseNumber(version)
        ? 'stable'
        : version.includes('-')
          ? 'prerelease'
          : 'unknown',
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      ready: ready(),
      users: Number(
        db.prepare('SELECT count(*) AS n FROM users WHERE enabled=1').get()!.n,
      ),
      requests: Number(totals.requests),
      pending: Number(totals.pending),
      completed: Number(totals.completed),
      checkedServices: Number(services.checked),
      unhealthy: Number(services.unhealthy),
    };
  }
  app.get('/api/v1/installation', async (req) => {
    requireAdmin(req);
    return installation();
  });
  let checking = false;
  app.post(
    '/api/v1/installation/check',
    { config: { rateLimit: { max: 3, timeWindow: 60000 } } },
    async (req) => {
      if (!recent) throw new ApiError(403, 'Access denied.');
      const user = recent(req);
      if (body(req, 'confirm').confirm !== 'api.github.com')
        throw new ApiError(400, 'Confirm the GitHub update check.');
      if (checking)
        throw new ApiError(409, 'An update check is already running.');
      checking = true;
      try {
        const update = await latestRelease(version).catch(() => undefined);
        recent(req);
        log(user.username, 'release-check', update ? 'success' : 'failed');
        if (!update)
          throw new ApiError(502, 'Could not check the latest public release.');
        return { ...installation(), update };
      } finally {
        checking = false;
      }
    },
  );
  return ready;
}
