import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance } from 'fastify';
import { transaction } from './database.mts';
import { notifyProgress } from './notifications.mts';
import { claim } from './jobs.mts';
import { fields, rows } from './media.mts';
import { canonicalNamedAddress, serviceDestination } from './remote.mts';
import { lidarrRequest } from './service-request.mts';
import {
  submitAlbum,
  type PreflightPhase,
  type SubmissionTarget,
  type Write,
} from './submission.mts';
import type { Read } from './service.mts';
import { albumStatus } from './album-status.mts';
import type { Role } from '../shared/contracts.mts';
import { allowed } from './access.mts';
import { automatic } from './request-extensions.mts';
import { assertRequestAllowed } from './list-policy.mts';
import { checkPreset, presetFor } from './request-presets.mts';
import { preferences } from './preferences.mts';

type Config = Pick<SubmissionTarget, 'root' | 'quality' | 'metadata'> & {
  scope: string;
  revision: number;
};
type Configuration = () => Config | undefined;
type Work = {
  id: number;
  requestId: number;
  lease: string;
  generation: number;
};
type Outcome = 'submitted' | 'finished' | 'review';

function assertSafe(value: unknown): asserts value {
  if (!value) throw Error('Submission requires review');
}
function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}
function oneAlbum(payload: Record<string, unknown>) {
  const ids = payload.albumIds;
  assertSafe(Array.isArray(ids) && ids.length === 1 && positive(ids[0]));
  return ids[0];
}
function identifier(value: unknown) {
  return (
    typeof value === 'string' &&
    /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(value) &&
    /[a-f1-9]/i.test(value)
  );
}

// A non-empty tag is authorized only on the exact artist payload that passed
// the worker's latest profile, lease and reviewer checks. Consume it once.
const authorizedTags = new WeakMap<object, number>();

// Deliberately separate from the read client. A configured API key alone never
// creates this capability. Pin writes to the operator's exact approved base URL.
export function submissionWriter(
  base: string,
  key: string,
  http: boolean,
  approved: string,
  publicHost = '',
): Write {
  const url = serviceDestination('Lidarr', base, key, http, publicHost);
  assertSafe(
    (canonicalNamedAddress('Lidarr', base) ?? base) ===
      (canonicalNamedAddress('Lidarr', approved) ??
        approved.replace(/\/?$/, '/')),
  );
  return async (route, payload) => {
    if (route === 'command' || route === 'album/monitor') {
      oneAlbum(payload);
      assertSafe(
        Object.keys(payload).length === 2 &&
          (route === 'command'
            ? payload.name === 'AlbumSearch'
            : payload.monitored === true),
      );
    } else {
      assertSafe(route === 'artist');
      const tag = authorizedTags.get(payload);
      authorizedTags.delete(payload);
      const options = fields(payload.addOptions);
      const groups = options.albumsToMonitor;
      assertSafe(
        Object.keys(payload).sort().join(',') ===
          'addOptions,artistName,foreignArtistId,metadataProfileId,monitorNewItems,monitored,qualityProfileId,rootFolderPath,tags' &&
          payload.monitored === true &&
          identifier(payload.foreignArtistId) &&
          positive(payload.metadataProfileId) &&
          positive(payload.qualityProfileId) &&
          typeof payload.artistName === 'string' &&
          payload.artistName.trim() &&
          typeof payload.rootFolderPath === 'string' &&
          payload.rootFolderPath.trim() &&
          payload.monitorNewItems === 'none' &&
          Array.isArray(payload.tags) &&
          (tag === undefined
            ? payload.tags.length === 0
            : payload.tags.length === 1 &&
              positive(tag) &&
              payload.tags[0] === tag) &&
          Object.keys(options).length === 2 &&
          options.searchForMissingAlbums === false &&
          Array.isArray(groups) &&
          groups.length === 1 &&
          identifier(groups[0]),
      );
    }
    const { data } = await lidarrRequest(
      new URL('api/v1/' + route, url),
      key,
      10000,
      2_000_000,
      {
        method: route === 'album/monitor' ? 'PUT' : 'POST',
        body: JSON.stringify(payload),
      },
      publicHost,
    );
    return data.length ? JSON.parse(data.toString()) : null;
  };
}

function targetFor(
  db: DatabaseSync,
  job: Work,
  config: Configuration,
): SubmissionTarget {
  const current = config();
  const row = db
    .prepare(
      `
    SELECT r.releaseGroup AS groupId,s.artistMbid AS artist,s.lidarrAlbumId AS localId,
      o.presetId,o.requireEdition,o.release,o.expected,o.delay,
      c.scope,c.revision,c.type,c.automatic,owner.id AS ownerId,owner.role AS ownerRole,
      decider.id AS approver,decider.role AS approverRole
      FROM requests r JOIN request_context c ON r.id=c.requestId
    JOIN album_snapshots s ON r.snapshotId=s.id AND r.releaseGroup=s.releaseGroup
    LEFT JOIN request_options o ON o.requestId=r.id
    JOIN users owner ON r.owner=owner.id AND owner.enabled=1
    JOIN users decider ON c.approvedBy=decider.id AND decider.enabled=1
    WHERE r.id=? AND r.decision='approved' AND r.processing='queued' AND
    NOT EXISTS (SELECT 1 FROM holds h WHERE h.scope=c.scope AND
      json_extract(h.data,'$.finding') IS NOT 'imported' AND
      (json_extract(h.data,'$.target.group')=r.releaseGroup OR
       json_extract(h.data,'$.albumId')=s.lidarrAlbumId))`,
    )
    .get(job.requestId);
  assertSafe(
    job.generation === 1 &&
      current &&
      row &&
      current.scope === row.scope &&
      current.revision === row.revision,
  );
  assertRequestAllowed(db, job.requestId);
  assertSafe(
    allowed(
      db,
      { id: Number(row.ownerId), role: row.ownerRole as Role },
      'request',
    ),
  );
  assertSafe(
    String(row.type).toLowerCase() !== 'ep' || preferences(db).allowEP,
  );
  assertSafe(
    row.automatic
      ? row.ownerId === row.approver &&
          automatic(db, Number(row.ownerId), String(row.type))
      : allowed(
          db,
          { id: Number(row.approver), role: row.approverRole as Role },
          'review',
        ),
  );
  if (row.presetId || row.requireEdition || row.delay)
    assertSafe(
      !row.automatic &&
        allowed(
          db,
          { id: Number(row.approver), role: row.approverRole as Role },
          'advanced',
        ),
    );
  const preset = row.presetId
    ? presetFor(db, Number(row.presetId), current)
    : undefined;
  return {
    group: String(row.groupId),
    artist: String(row.artist),
    root: preset?.root ?? current.root,
    metadata: preset?.metadata ?? current.metadata,
    quality: preset?.quality ?? current.quality,
    ...(preset && { preset }),
    ...(row.requireEdition && {
      edition: { id: String(row.release), tracks: Number(row.expected) },
    }),
    ...(positive(row.localId) ? { localId: row.localId } : {}),
  };
}

// Read-only reconciliation. A matching title or a vanished queue entry cannot
// acknowledge a search. Only an exact, durably recorded command can do so.
async function reconcile(
  db: DatabaseSync,
  id: number,
  read: Read,
  target: SubmissionTarget,
): Promise<Outcome> {
  const receipt = db
    .prepare(
      "SELECT albumId,commandId FROM submission_steps WHERE requestId=? AND step='command' AND accepted IS NOT NULL",
    )
    .get(id);
  if (receipt && positive(receipt.commandId) && positive(receipt.albumId)) {
    const task = fields(await read('command/' + receipt.commandId));
    const records = rows(await read('album', { foreignAlbumId: target.group }));
    const album = records[0];
    if (
      records.length === 1 &&
      album.id === receipt.albumId &&
      (!target.localId || target.localId === album.id) &&
      album.foreignAlbumId === target.group &&
      fields(album.artist).foreignArtistId === target.artist &&
      task.id === receipt.commandId &&
      task.name === 'AlbumSearch' &&
      task.status === 'completed' &&
      task.result === 'successful' &&
      oneAlbum(fields(task.body)) === receipt.albumId
    )
      return 'submitted';
  }
  const coverage = await albumStatus(
    read,
    {
      id: target.group,
      kind: 'album',
      title: '',
      artistMbid: target.artist,
      mbid: target.group,
      localId: target.localId ? String(target.localId) : undefined,
    },
    target.metadata,
  );
  return coverage.state === 'imported' &&
    (!target.edition ||
      (target.edition.id === coverage.releaseMbid &&
        target.edition.tracks === coverage.expected))
    ? 'finished'
    : 'review';
}

export async function submitNext(
  db: DatabaseSync,
  config: Configuration,
  read: Read,
  write: Write,
) {
  // Inspect interrupted leases before the generic queue can quarantine them.
  const now = Date.now();
  const interrupted = db
    .prepare(
      `SELECT id,requestId,lease,generation FROM jobs
    WHERE kind='submit' AND state='leased' AND expires<=? ORDER BY id LIMIT 1`,
    )
    .get(now) as Work | undefined;
  const job = (interrupted ?? claim(db, 'submit', now)) as Work | undefined;
  if (!job) return 'idle';
  const validLease = () =>
    db
      .prepare(
        "SELECT 1 FROM jobs WHERE id=? AND state='leased' AND lease=? AND expires>?",
      )
      .get(job.id, job.lease, Date.now());
  let outcome: Outcome = 'review';
  let preflightFailure = false;
  let phase: PreflightPhase = 'approval';
  try {
    const target = targetFor(db, job, config);
    const current = () => {
      assertSafe(
        JSON.stringify(targetFor(db, job, config)) === JSON.stringify(target),
      );
    };
    if (
      interrupted ||
      db
        .prepare('SELECT 1 FROM submission_steps WHERE requestId=?')
        .get(job.requestId)
    ) {
      outcome = await reconcile(db, job.requestId, read, target);
    } else {
      const dispatch: Write = async (step, payload) => {
        if (target.preset)
          await checkPreset(
            read,
            target.preset,
            step === 'artist' ? payload.rootFolderPath : undefined,
          );
        if (step === 'artist')
          assertSafe(
            payload.qualityProfileId === target.quality &&
              payload.metadataProfileId === target.metadata &&
              payload.foreignArtistId === target.artist &&
              JSON.stringify(payload.tags) ===
                JSON.stringify(target.preset?.tag ? [target.preset.tag] : []),
          );
        const albumId = step === 'artist' ? null : oneAlbum(payload);
        transaction(db, () => {
          assertSafe(validLease());
          current();
          db.prepare(
            'INSERT INTO submission_steps(requestId,step,started,albumId) VALUES(?,?,?,?)',
          ).run(job.requestId, step, Date.now(), albumId);
        });
        if (step === 'artist' && target.preset?.tag)
          authorizedTags.set(payload, target.preset.tag);
        let result: unknown;
        try {
          result = await write(step, payload);
        } finally {
          authorizedTags.delete(payload);
        }
        let commandId: number | null = null;
        if (step === 'command') {
          const task = fields(result);
          assertSafe(
            positive(task.id) &&
              task.name === 'AlbumSearch' &&
              oneAlbum(fields(task.body)) === albumId,
          );
          commandId = task.id;
        }
        assertSafe(validLease());
        db.prepare(
          'UPDATE submission_steps SET accepted=?,commandId=? WHERE requestId=? AND step=?',
        ).run(Date.now(), commandId, job.requestId, step);
        return result;
      };
      outcome = await submitAlbum(read, dispatch, target, (value) => {
        phase = value;
      });
      preflightFailure =
        outcome === 'review' &&
        !db
          .prepare('SELECT 1 FROM submission_steps WHERE requestId=?')
          .get(job.requestId);
      if (
        outcome === 'review' &&
        db
          .prepare('SELECT 1 FROM submission_steps WHERE requestId=?')
          .get(job.requestId)
      ) {
        current();
        outcome = await reconcile(db, job.requestId, read, target);
      }
    }
    current();
  } catch {
    outcome = 'review';
    preflightFailure = false;
  }
  return transaction(db, () => {
    if (!interrupted && !validLease()) return 'lost';
    const result = db
      .prepare(
        "UPDATE jobs SET state=?,lease=NULL,expires=NULL WHERE id=? AND lease=? AND state='leased'",
      )
      .run(outcome === 'review' ? 'review' : 'complete', job.id, job.lease);
    if (!result.changes) return 'lost';
    const now = Date.now();
    if (preflightFailure)
      db.prepare(
        `INSERT INTO request_preflight_failures(requestId,failed,phase)
        SELECT requestId,?,? FROM jobs WHERE id=? AND attempts IN (1,2) AND state='review'
        AND NOT EXISTS(SELECT 1 FROM submission_steps WHERE requestId=jobs.requestId)`,
      ).run(now, phase, job.id);
    if (
      db
        .prepare(
          "UPDATE requests SET processing=? WHERE id=? AND decision='approved' AND processing='queued'",
        )
        .run(outcome, job.requestId).changes
    ) {
      db.prepare(
        'INSERT INTO request_history(requestId,time,action) VALUES(?,?,?)',
      ).run(job.requestId, now, outcome);
      db.prepare('UPDATE request_progress SET due=0 WHERE requestId=?').run(
        job.requestId,
      );
      if (outcome === 'finished')
        notifyProgress(db, job.requestId, 'finished', now);
    }
    db.prepare(
      "INSERT INTO events VALUES(?,?,'@worker','album-submission',?)",
    ).run('request:' + job.requestId, now, outcome);
    return outcome;
  });
}

export function registerSubmissionWorker(
  app: FastifyInstance,
  db: DatabaseSync,
  config: Configuration,
  read: Read,
  write: Write,
) {
  let pending: Promise<unknown> | undefined;
  let timer: ReturnType<typeof setInterval>;
  app.addHook('onReady', async () => {
    timer = setInterval(() => {
      if (!pending)
        pending = submitNext(db, config, read, write)
          .catch(() =>
            console.error('{"event":"submission_worker_unavailable"}'),
          )
          .finally(() => {
            pending = undefined;
          });
    }, 2500);
    timer.unref();
  });
  app.addHook('preClose', async () => {
    clearInterval(timer);
    await pending;
  });
}
