import type { HealthStatus } from '../shared/contracts.mts';
import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { token, transaction } from './database.mts';
import { pruneEvents } from './audit.mts';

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
    // Expired bootstrap codes remain renewable until the first administrator exists.
    db.prepare(
      'DELETE FROM invitations WHERE issuer IS NOT NULL AND expires<=?',
    ).run(now);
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
) {
  let lastPoll = 0;
  let timer: ReturnType<typeof setInterval>;
  const poll = async () => {
    try {
      const now = Date.now();
      enqueue(db, 'maintenance', null, Math.floor(now / hour), now);
      await runOne(db, 'maintenance', async () => maintenance(db, now));
      lastPoll = Date.now();
    } catch {
      lastPoll = 0;
      console.error('{"event":"worker_unavailable"}');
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
  return ready;
}
