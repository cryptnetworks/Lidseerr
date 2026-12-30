import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { User } from '../shared/contracts.mts';
import {
  maxDirectory,
  maxImport,
  navidromeRoster,
  type ImportRow,
  type IssuedClaim,
} from '../shared/provision.mts';
import type { setupRegistry } from './setup.mts';
import { accountName, type DirectoryUser } from './provision-directory.mts';
import { ApiError, body, validateUsername } from './auth.mts';
import { digest, token, transaction } from './database.mts';
import { platformStatus } from './platform.mts';

type Registry = Pick<
  ReturnType<typeof setupRegistry>,
  'candidate' | 'share' | 'status'
>;
const endpoint = '/api/v1/provision';
const day = 24 * 60 * 60 * 1000;

export function createProvisioning(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE provision_claims (
      invitation INTEGER PRIMARY KEY REFERENCES invitations(id) ON DELETE CASCADE,
      source TEXT NOT NULL CHECK(source IN ('Plex','Jellyfin','Navidrome')),
      binding TEXT NOT NULL,
      identity TEXT UNIQUE NOT NULL,
      alias TEXT UNIQUE NOT NULL,
      labelHash TEXT NOT NULL,
      username TEXT COLLATE NOCASE UNIQUE NOT NULL,
      exported INTEGER NOT NULL CHECK(exported IN (0,1))
    ) STRICT;
    CREATE TABLE provision_links (
      userId INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      source TEXT NOT NULL CHECK(source IN ('Plex','Jellyfin','Navidrome')),
      identity TEXT UNIQUE NOT NULL,
      alias TEXT UNIQUE NOT NULL
    ) STRICT;
    CREATE TRIGGER revoke_provisioning AFTER UPDATE OF revision ON playback_platform
      WHEN NEW.revision<>OLD.revision BEGIN
      DELETE FROM invitations WHERE id IN (SELECT invitation FROM provision_claims);
    END;
  `);
}

function current(db: DatabaseSync, setup: Registry) {
  const active = platformStatus(db);
  const source = active.source;
  if (!source || active.conflict) return;
  const services = setup
    .status()
    .services.filter((s) => s.name !== 'Lidarr' && s.active);
  if (services.length !== 1 || services[0].name !== source) return;
  const candidate = setup.candidate(source);
  const share = setup.share(source);
  if (!candidate?.directory || !share) return;
  const scope = candidate.scope;
  const binding = digest(
    JSON.stringify([source, active.revision, share.key, scope]),
  );
  const read = candidate.directory;
  return { source, scope, binding, read: () => read(share.selection) };
}
type Current = NonNullable<ReturnType<typeof current>>;
type Candidate = { name: string; identity: string; alias: string };
function prepare(provider: Current, rows: DirectoryUser[]) {
  if (rows.length > maxDirectory) throw Error('Too many users');
  const ids = new Set<string>();
  const aliases = new Set<string>();
  return rows.map(({ id, name }): Candidate => {
    if (!id || !name) throw Error('Invalid account');
    const identity = digest(JSON.stringify([provider.scope, 'id', id]));
    // OpenSubsonic uses a username, while Navidrome exports immutable IDs.
    // Keep both deduplication keys without persisting the remote names.
    const alias =
      provider.source === 'Navidrome'
        ? digest(JSON.stringify([provider.scope, 'name', name.toLowerCase()]))
        : identity;
    if (ids.has(identity) || aliases.has(alias))
      throw Error('Duplicate account');
    ids.add(identity);
    aliases.add(alias);
    return { name, identity, alias };
  });
}
async function live(provider: Current) {
  try {
    return prepare(provider, await provider.read());
  } catch {
    throw new ApiError(
      502,
      provider.source === 'Navidrome'
        ? 'Navidrome did not return a user list. Import a user export from this server instead.'
        : 'Cannot read users from ' +
            provider.source +
            '. Check the server connection and directory permissions.',
    );
  }
}
function snapshot(provider: Current, raw: string) {
  if (provider.source !== 'Navidrome')
    throw new ApiError(400, 'Only Navidrome user exports are supported.');
  try {
    return prepare(
      provider,
      navidromeRoster(raw).map(({ id, username }) => ({
        id,
        name: accountName(username),
      })),
    );
  } catch {
    throw new ApiError(
      400,
      'Choose a valid Navidrome user export with unique accounts.',
    );
  }
}
function available(db: DatabaseSync) {
  const user = db.prepare('SELECT 1 FROM users WHERE username=?');
  const linked = db.prepare(
    'SELECT 1 FROM provision_links WHERE identity=? OR alias=?',
  );
  const pending = db.prepare(
    'SELECT 1 FROM provision_claims p JOIN invitations i ON p.invitation=i.id WHERE i.expires>? AND (p.identity=? OR p.alias=?)',
  );
  const reserved = db.prepare(
    'SELECT 1 FROM provision_claims p JOIN invitations i ON p.invitation=i.id WHERE p.username=? AND i.expires>?',
  );
  return (
    { identity, alias }: Candidate,
    username: string,
  ): ImportRow['state'] => {
    if (linked.get(identity, alias)) return 'imported';
    if (pending.get(Date.now(), identity, alias)) return 'pending';
    if (user.get(username) || reserved.get(username, Date.now()))
      return 'taken';
    return 'ready';
  };
}

export function reservedUsername(db: DatabaseSync, username: string) {
  return !!db
    .prepare(
      'SELECT 1 FROM provision_claims p JOIN invitations i ON p.invitation=i.id WHERE p.username=? AND i.expires>?',
    )
    .get(username, Date.now());
}

// Called only after a valid invitation lookup. A valid code is still bound to
// the chosen local name, provider, library selection and directory identity.
// Re-check both before and after password hashing in the signup route.
export async function checkClaim(
  db: DatabaseSync,
  setup: Registry | undefined,
  hash: string,
  username: string,
) {
  const row = db
    .prepare(
      `SELECT p.*,u.role,u.enabled FROM provision_claims p
    JOIN invitations i ON i.id=p.invitation JOIN users u ON u.id=i.issuer WHERE i.hash=?`,
    )
    .get(hash);
  if (!row) return;
  const invalid = () => new ApiError(400, 'Invalid or expired code.');
  const valid = () => {
    const provider = setup && current(db, setup);
    if (
      !provider ||
      provider.binding !== row.binding ||
      row.username !== username ||
      !db
        .prepare(
          `SELECT 1 FROM provision_claims p JOIN invitations i ON p.invitation=i.id
        JOIN users u ON u.id=i.issuer WHERE i.id=? AND i.hash=? AND u.enabled=1 AND u.role='admin'`,
        )
        .get(row.invitation, hash)
    )
      throw invalid();
    return provider;
  };
  const provider = valid();
  if (!row.exported) {
    const users = await live(provider);
    if (
      !users.some(
        (u) => u.identity === row.identity && digest(u.name) === row.labelHash,
      )
    )
      throw invalid();
  }
  valid();
  return () => {
    valid();
    return (id: number) => {
      db.prepare(
        'INSERT INTO provision_links(userId,source,identity,alias) VALUES(?,?,?,?)',
      ).run(id, row.source, row.identity, row.alias);
    };
  };
}

function changed(): never {
  throw new ApiError(
    409,
    'The directory or selection changed. Load users again.',
  );
}
function invalid(): never {
  throw new ApiError(
    400,
    'Select up to 20 different users and unique local usernames.',
  );
}
function parseSelection(raw: string, list: Candidate[]) {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    invalid();
  }
  if (!Array.isArray(value) || !value.length || value.length > maxImport)
    invalid();
  const names = new Set<string>(),
    indexes = new Set<number>();
  return value.map((entry) => {
    if (!entry || typeof entry !== 'object' || Object.keys(entry).length !== 2)
      invalid();
    const { index, username } = entry;
    if (
      !Number.isSafeInteger(index) ||
      !list[index] ||
      typeof username !== 'string' ||
      indexes.has(index) ||
      names.has(username.toLowerCase())
    )
      invalid();
    validateUsername(username);
    names.add(username.toLowerCase());
    indexes.add(index);
    return { remote: list[index], username: username as string };
  });
}

export function registerProvisioning(
  app: FastifyInstance,
  db: DatabaseSync,
  auth: (req: FastifyRequest, level: 'admin' | 'recent') => User,
  setup: Registry,
) {
  const previews = new Map<
    string,
    {
      owner: string;
      binding: string;
      expires: number;
      list: Candidate[];
      exported: boolean;
    }
  >();
  const limit = { config: { rateLimit: { max: 15, timeWindow: '1 minute' } } };
  const session = (req: FastifyRequest) =>
    digest(auth(req, 'recent').id + '|' + req.headers['x-csrf-token']);
  const recheck = (req: FastifyRequest, owner: string, binding: string) => {
    if (session(req) !== owner || current(db, setup)?.binding !== binding)
      changed();
  };
  app.get(endpoint + '/status', async (req) => {
    auth(req, 'admin');
    const provider = current(db, setup);
    return provider
      ? { source: provider.source, revision: provider.binding }
      : {};
  });
  app.post(
    endpoint + '/preview',
    { ...limit, bodyLimit: 1024 * 1024 },
    async (req) => {
      const owner = session(req);
      const { revision, roster } = body(req, 'revision', 'roster');
      const provider = current(db, setup);
      if (!provider || revision !== provider.binding) changed();
      const list = roster ? snapshot(provider, roster) : await live(provider);
      recheck(req, owner, revision);
      const state = available(db);
      const rows = list.map((remote, index): ImportRow => {
        const name = remote.name;
        const username = name
          .split('@')[0]
          .replace(/[^a-zA-Z0-9._-]+/g, '-')
          .slice(0, 40);
        return {
          index,
          name,
          username: username.length >= 3 ? username : '',
          state: state(remote, username),
        };
      });
      const receipt = token();
      const now = Date.now();
      for (const [key, item] of previews)
        if (item.expires <= now || item.owner === owner) previews.delete(key);
      if (previews.size >= 20) previews.delete(previews.keys().next().value!);
      previews.set(receipt, {
        owner,
        binding: revision,
        list,
        exported: !!roster,
        expires: now + 300000,
      });
      return { receipt, rows, exported: !!roster };
    },
  );
  app.post(endpoint + '/import', limit, async (req) => {
    const owner = session(req);
    const { receipt, selection } = body(req, 'receipt', 'selection');
    const staged = previews.get(receipt);
    const provider = current(db, setup);
    if (
      !staged ||
      staged.owner !== owner ||
      staged.expires <= Date.now() ||
      !provider ||
      provider.binding !== staged.binding
    )
      changed();
    const selected = parseSelection(selection, staged.list);
    if (!staged.exported) {
      const refreshed = await live(provider);
      if (
        selected.some(
          ({ remote }) =>
            !refreshed.some(
              (user) =>
                user.identity === remote.identity && user.name === remote.name,
            ),
        )
      )
        changed();
    }
    return transaction(db, () => {
      recheck(req, owner, staged.binding);
      if (previews.get(receipt) !== staged || staged.expires <= Date.now())
        changed();
      const actor = auth(req, 'recent');
      db.prepare('DELETE FROM invitations WHERE expires<=?').run(Date.now());
      const state = available(db);
      const expires = Date.now() + day;
      const issued = selected.map(({ remote, username }): IssuedClaim => {
        if (state(remote, username) !== 'ready') changed();
        const code = token();
        const id = Number(
          db
            .prepare(
              'INSERT INTO invitations(hash,expires,issuer) VALUES(?,?,?)',
            )
            .run(digest(code), expires, actor.id).lastInsertRowid,
        );
        db.prepare(
          'INSERT INTO provision_claims(invitation,source,binding,identity,alias,labelHash,username,exported) VALUES(?,?,?,?,?,?,?,?)',
        ).run(
          id,
          provider.source,
          provider.binding,
          remote.identity,
          remote.alias,
          digest(remote.name),
          username,
          Number(staged.exported),
        );
        db.prepare("INSERT INTO events VALUES(?,?,?,'invite','success')").run(
          String(id),
          Date.now(),
          actor.username,
        );
        return { id, username, code, expires, name: remote.name };
      });
      previews.delete(receipt);
      return { issued };
    });
  });
}
