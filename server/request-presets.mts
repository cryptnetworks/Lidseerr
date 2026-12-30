import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import type { User } from '../shared/contracts.mts';
import type {
  DeliveryPreset,
  PresetChoices,
  PresetRule,
} from '../shared/request-parity.mts';
import { ruleOrder } from '../shared/request-parity.mts';
import type { Read } from './service.mts';
import { allowed } from './access.mts';
import { ApiError, body, deny } from './auth.mts';
import { digest, transaction } from './database.mts';
import { inspectLidarr } from './lidarr-setup.mts';
import { rows } from './media.mts';
import { refreshSelection } from './lookup.mts';
import { albumStatus } from './album-status.mts';

type Config = { scope: string; revision: number };
type Services = { config: () => Config | undefined; read?: Read };
export type Preset = DeliveryPreset & { fingerprint: string };
const invalid = () =>
  new ApiError(
    409,
    'Lidarr settings changed or the preset is unavailable. Refresh and verify the profiles.',
  );
function number(raw: string) {
  if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(Number(raw)))
    throw new ApiError(400, 'Choose a valid profile option.');
  return Number(raw);
}

function requireConfig(services: Services) {
  const config = services.config();
  if (!config || !services.read)
    throw new ApiError(
      409,
      'Finish Lidarr setup before choosing delivery options.',
    );
  return { ...config, read: services.read };
}

function available(db: DatabaseSync, { scope, revision }: Config) {
  return db
    .prepare(
      'SELECT id,name,root,quality,metadata,tag,applies FROM request_presets WHERE active=1 AND scope=? AND revision=? ORDER BY priority=0,priority,id',
    )
    .all(scope, revision) as PresetRule[];
}

export function presetFor(
  db: DatabaseSync,
  id: number,
  { scope, revision }: Config,
) {
  const preset = db
    .prepare(
      'SELECT id,name,root,quality,metadata,tag,fingerprint FROM request_presets WHERE id=? AND active=1 AND scope=? AND revision=?',
    )
    .get(id, scope, revision) as Preset | undefined;
  if (!preset) throw invalid();
  return preset;
}

type Values = Pick<DeliveryPreset, 'root' | 'quality' | 'metadata' | 'tag'>;
async function tagList(read: Read) {
  const labels = rows(await read('tag'));
  const ids = labels.map((x) => x.id);
  if (
    ids.some(
      (id) => typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1,
    ) ||
    new Set(ids).size !== ids.length
  )
    throw invalid();
  return labels;
}

// Include the raw profile settings and root path in a digest only. Free
// space and other volatile root-folder statistics must not invalidate it.
async function fingerprint(read: Read, values: Values, expectedPath?: unknown) {
  const [roots, quality, metadata, tags] = await Promise.all([
    read('rootfolder').then(rows),
    read('qualityprofile').then(rows),
    read('metadataprofile').then(rows),
    values.tag ? tagList(read) : [],
  ]);
  const one = (items: typeof roots, id: number) => {
    const matches = items.filter((row) => row.id === id);
    if (matches.length !== 1) throw invalid();
    return matches[0];
  };
  const root = one(roots, values.root);
  if (root.accessible !== true || typeof root.path !== 'string' || !root.path)
    throw invalid();
  if (expectedPath !== undefined && expectedPath !== root.path) throw invalid();
  return digest(
    JSON.stringify([
      root.id,
      root.name,
      root.path,
      one(quality, values.quality),
      one(metadata, values.metadata),
      values.tag ? one(tags, values.tag) : null,
    ]),
  );
}

export async function checkPreset(
  read: Read,
  preset: Preset,
  expectedPath?: unknown,
) {
  if ((await fingerprint(read, preset, expectedPath)) !== preset.fingerprint)
    throw invalid();
}

// A single read per endpoint binds the approved display choices and the
// stored fingerprint to the same snapshot. Never return the raw snapshot.
async function choices(services: Services) {
  const { read, scope, revision } = requireConfig(services);
  const cache = new Map<string, Promise<unknown>>();
  const snapshot: Read = (route) => {
    if (!cache.has(route)) cache.set(route, read(route));
    return cache.get(route)!;
  };
  const { folders, quality, metadata } = await inspectLidarr(snapshot);
  const labels = await tagList(snapshot);
  const roots = rows(await snapshot('rootfolder')).map(
    ({ id, name, path, accessible }) => [id, name, path, accessible],
  );
  const tags = labels.map((t) => Number(t.id));
  const options: PresetChoices = {
    folders,
    quality,
    metadata,
    tags,
    revision: digest(
      JSON.stringify([
        scope,
        revision,
        roots,
        await snapshot('qualityprofile'),
        await snapshot('metadataprofile'),
        labels,
      ]),
    ),
  };
  return { options, snapshot };
}

export async function verifyOverride(
  db: DatabaseSync,
  services: Services,
  requestId: number,
  presetId: number,
  strict: boolean,
  editing = false,
) {
  const config = requireConfig(services);
  const preset = presetId ? presetFor(db, presetId, config) : undefined;
  const info = db
    .prepare(
      `SELECT r.releaseGroup AS mbid,s.artistMbid,s.lidarrAlbumId,c.type,o.release,o.expected
    FROM requests r JOIN request_context c ON c.requestId=r.id JOIN album_snapshots s ON s.id=r.snapshotId
    LEFT JOIN request_options o ON o.requestId=r.id
    WHERE r.id=? AND r.decision=? AND c.scope=? AND c.revision=?`,
    )
    .get(
      requestId,
      editing ? 'approved' : 'pending',
      config.scope,
      config.revision,
    );
  if (!info) throw invalid();
  const group = String(info.mbid),
    artist = String(info.artistMbid);
  const { read } = config;
  const current = await refreshSelection(read, {
    kind: 'album',
    id: group,
    mbid: group,
    artistMbid: artist,
    title: '',
    type: String(info.type),
    localId: info.lidarrAlbumId ? String(info.lidarrAlbumId) : undefined,
  });
  if (preset) {
    if (
      current.fresh.localId ||
      rows(await read('artist', { mbId: artist })).length
    )
      throw new ApiError(
        409,
        'Existing artists keep their own profiles, tags and folders.',
      );
    await checkPreset(read, preset);
  }
  const status = await albumStatus(
    read,
    current.fresh,
    preset?.metadata ??
      Number(
        db.prepare('SELECT metadataProfileId FROM settings').get()
          ?.metadataProfileId,
      ),
    current.release,
  );
  if (status.profile !== 'allowed' || status.state !== 'missing')
    throw new ApiError(
      409,
      'Advanced options require a missing release allowed by the selected profile.',
    );
  if (
    strict &&
    (!info.release ||
      !info.expected ||
      info.release !== status.releaseMbid ||
      info.expected !== status.expected)
  )
    throw new ApiError(
      409,
      'The monitored edition changed. Recheck the release in Lidarr.',
    );
}

export function registerPresets(
  app: FastifyInstance,
  db: DatabaseSync,
  services: Services,
  authorize: (req: FastifyRequest, level?: 'recent') => User,
) {
  const path = '/api/v1/requests/presets';
  function administrator(req: FastifyRequest) {
    const actor = authorize(req, 'recent');
    if (actor.role !== 'admin') deny();
    return actor;
  }
  const limit = { config: { rateLimit: { max: 10, timeWindow: 60000 } } };
  const audit = (actor: User, id: number) =>
    db
      .prepare("INSERT INTO events VALUES(?,?,?,'request-preset','success')")
      .run('preset:' + id, Date.now(), actor.username);
  app.get(path, async (req) => {
    const actor = authorize(req);
    if (!allowed(db, actor, 'advanced') || !allowed(db, actor, 'review'))
      deny();
    const config = services.config();
    return config ? available(db, config) : [];
  });
  app.get(path + '/choices', limit, async (req) => {
    administrator(req);
    const { options } = await choices(services);
    administrator(req);
    return options;
  });
  app.post(path, limit, async (req) => {
    administrator(req);
    const input = body(
      req,
      'revision',
      'name',
      'root',
      'quality',
      'metadata',
      'tag',
    );
    const name = input.name.trim();
    if (!/^[\p{L}\p{N} _-]{1,60}$/u.test(name) || /[a-z0-9_-]{32}/i.test(name))
      throw new ApiError(
        400,
        'Use a short preset name with letters, numbers, spaces or hyphens.',
      );
    const config = requireConfig(services);
    const { options: current, snapshot } = await choices(services);
    const values = {
      root: number(input.root),
      quality: number(input.quality),
      metadata: number(input.metadata),
      tag: input.tag ? number(input.tag) : 0,
    };
    if (
      current.revision !== input.revision ||
      !current.folders.some((x) => x.id === input.root) ||
      !current.quality.some((x) => x.id === input.quality) ||
      !current.metadata.some((x) => x.id === input.metadata) ||
      (values.tag && !current.tags.includes(values.tag))
    )
      throw invalid();
    const signature = await fingerprint(snapshot, values);
    return transaction(db, () => {
      const actor = administrator(req);
      const latest = requireConfig(services);
      if (latest.scope !== config.scope || latest.revision !== config.revision)
        throw invalid();
      const active = available(db, latest);
      if (
        active.length >= 20 ||
        active.some((p) => p.name.toLowerCase() === name.toLowerCase())
      )
        throw new ApiError(
          409,
          'Choose a unique name and keep at most 20 active presets.',
        );
      const row = db
        .prepare(
          'INSERT INTO request_presets(scope,revision,name,root,quality,metadata,tag,fingerprint) VALUES(?,?,?,?,?,?,?,?)',
        )
        .run(
          config.scope,
          config.revision,
          name,
          values.root,
          values.quality,
          values.metadata,
          values.tag,
          signature,
        );
      audit(actor, Number(row.lastInsertRowid));
      return available(db, latest);
    });
  });
  // Rules only propose existing presets. An individual reviewer still
  // selects the exact immutable preset. Reordering cannot change a job.
  app.post(path + '/rules', async (req) =>
    transaction(db, () => {
      const actor = administrator(req);
      const { previous, next } = body(req, 'previous', 'next');
      const config = requireConfig(services);
      const active = available(db, config);
      if (previous !== ruleOrder(active)) throw invalid();
      const ids = new Set(active.map((p) => p.id));
      const rows = next.split(',');
      if (!active.length || active.length !== rows.length) throw invalid();
      for (const [index, row] of rows.entries()) {
        const match = /^([1-9]\d*):(off|both|Album|EP)$/.exec(row);
        if (!match) throw invalid();
        const id = number(match[1]);
        if (!ids.delete(id)) throw invalid();
        db.prepare(
          'UPDATE request_presets SET priority=?,applies=? WHERE id=?',
        ).run(index + 1, match[2], id);
        if (active[index].id !== id || active[index].applies !== match[2])
          audit(actor, id);
      }
      return available(db, config);
    }),
  );
  app.post(path + '/retire', async (req) =>
    transaction(db, () => {
      const actor = administrator(req);
      const id = number(body(req, 'id').id);
      const config = requireConfig(services);
      presetFor(db, id, config);
      if (
        db
          .prepare(
            "SELECT 1 FROM request_options o JOIN requests r ON r.id=o.requestId WHERE o.presetId=? AND r.processing='queued'",
          )
          .get(id)
      )
        throw new ApiError(409, 'This preset is in use by a queued request.');
      db.prepare('UPDATE request_presets SET active=0 WHERE id=?').run(id);
      audit(actor, id);
      return available(db, config);
    }),
  );
}
