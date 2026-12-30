import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
  type BigIntStats,
} from 'node:fs';
import { isIPv4 } from 'node:net';
import { isAbsolute, join, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Source } from '../shared/contracts.mts';
import {
  canonicalNamedAddress,
  serviceDestination,
  privateDestination,
} from './remote.mts';

// Server-only fields. url is a nonsecret base URL, allowHttp is the explicit
// LAN exception, and key is the supplied credential (never return it to UI).
type Config = {
  url: string;
  allowHttp: boolean;
  publicHost?: string;
  key: string;
};
type Row = {
  url: string;
  allowHttp: number;
  publicHost: string;
  credential: string;
};
type File = { path: string; info: BigIntStats };
type Stored = { directory: File; file: File };
const sources: Source[] = ['Lidarr', 'Plex', 'Jellyfin', 'Navidrome'];
const {
  O_RDONLY,
  O_WRONLY,
  O_CREAT,
  O_EXCL,
  O_DIRECTORY,
  O_NOFOLLOW,
  O_NONBLOCK,
} = constants;
const stat = (path: string) => lstatSync(path, { bigint: true });
const descriptor = (fd: number) => fstatSync(fd, { bigint: true });

function check(condition: unknown): asserts condition {
  if (!condition) throw Error('Invalid connection configuration.');
}

// Validate the original text before WHATWG URL normalization can quietly
// convert non-canonical addresses, relative paths or escaped separators.
export function validateConnection(
  url: string,
  key: string,
  allowHttp: boolean,
  source?: Source,
  publicHost = '',
): string {
  try {
    check(
      typeof key === 'string' &&
        key.length > 0 &&
        key.length <= 4096 &&
        !/[^!-~]/.test(key),
    );
    check(
      typeof url === 'string' &&
        typeof allowHttp === 'boolean' &&
        typeof publicHost === 'string' &&
        url.length <= 2048,
    );
    let base = source ? canonicalNamedAddress(source, url) : undefined;
    if (base && source) {
      // URL.href drops explicit HTTP :80 and HTTPS :443. An absent port
      // would select the service default on the next startup.
      serviceDestination(source, base, key, allowHttp, publicHost);
    } else {
      check(!publicHost);
      const match =
        /^https?:\/\/(\d{1,3}(?:\.\d{1,3}){3})(?::[1-9]\d{0,4})?(?:\/[A-Za-z0-9_-]+)*\/?$/.exec(
          url,
        );
      check(match && isIPv4(match[1]) && match[1] !== '127.0.0.1');
      base = privateDestination(url.replace(/\/?$/, '/'), key, allowHttp).href;
    }
    check(
      base.length <= 2048 &&
        !url.toLowerCase().includes(key.toLowerCase()) &&
        !base.toLowerCase().includes(key.toLowerCase()),
    );
    return base;
  } catch {
    throw Error(
      source
        ? 'Use a private IP or valid hostname and a separate service key. Public access requires approval for the exact HTTPS domain.'
        : 'Enter a private IPv4 server URL and a separate API key. HTTP requires explicit approval.',
    );
  }
}

function owned(info: BigIntStats) {
  const uid = process.getuid?.();
  return uid !== undefined && info.uid === BigInt(uid);
}
function same(a: BigIntStats, b: BigIntStats) {
  return a.dev === b.dev && a.ino === b.ino;
}
function directory(dir: string, create: boolean): File {
  check(isAbsolute(dir));
  const root = resolve(dir);
  const info = stat(root);
  check(info.isDirectory() && owned(info) && !(info.mode & 0o022n));
  const canonical = realpathSync.native(root);
  check(same(info, stat(canonical)));
  const path = join(canonical, 'managed-credentials');
  if (create && !lstatSync(path, { throwIfNoEntry: false }))
    mkdirSync(path, { mode: 0o700 });
  const child = stat(path);
  check(child.isDirectory() && owned(child) && !(child.mode & 0o077n));
  return { path, info: child };
}

// No SQL value becomes a path component. Bind the file to its original
// service, transport policy and canonical destination without storing the key
// or any key-derived verifier in the database.
function location(folder: File, source: Source, row: Row) {
  check(
    typeof row.credential === 'string' && /^[a-f0-9]{64}$/.test(row.credential),
  );
  check(
    typeof row.url === 'string' && (row.allowHttp === 0 || row.allowHttp === 1),
  );
  const hash = createHash('sha256')
    // Preserve v8 file names when there is no public approval.
    .update(
      JSON.stringify([
        source,
        row.url,
        row.allowHttp,
        row.credential,
        ...(row.publicHost ? [row.publicHost] : []),
      ]),
    )
    .digest('hex');
  return join(folder.path, source + '-' + hash + '.key');
}

function readRow(db: DatabaseSync, source: Source) {
  check(sources.includes(source));
  return db
    .prepare(
      'SELECT url,allowHttp,publicHost,credential FROM managed_connections WHERE source=?',
    )
    .get(source) as Row | undefined;
}
function privateFile(info: BigIntStats) {
  const permissions = info.mode & 0o777n;
  return (
    info.isFile() &&
    owned(info) &&
    info.nlink === 1n &&
    (permissions === 0o400n || permissions === 0o600n)
  );
}
function readFile(folder: File, path: string, limit: number) {
  const before = stat(path);
  check(privateFile(before));
  const fd = openSync(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  try {
    const info = descriptor(fd);
    check(
      same(before, info) &&
        privateFile(info) &&
        info.size > 0n &&
        info.size <= BigInt(limit),
    );
    const data = Buffer.alloc(limit + 1);
    const length = readSync(fd, data, 0, data.length, 0);
    check(
      BigInt(length) === info.size && descriptor(fd).ctimeNs === info.ctimeNs,
    );
    return {
      data: data.subarray(0, length),
      stored: { directory: folder, file: { path, info } },
    };
  } finally {
    closeSync(fd);
  }
}

function read(folder: File, source: Source, row: Row) {
  const { data, stored } = readFile(
    folder,
    location(folder, source, row),
    4096,
  );
  const key = data.toString('latin1');
  const allowHttp = row.allowHttp === 1;
  const url = validateConnection(
    row.url,
    key,
    allowHttp,
    source,
    row.publicHost,
  );
  check(row.url === url);
  return {
    config: {
      url,
      allowHttp,
      key,
      ...(row.publicHost && { publicHost: row.publicHost }),
    },
    stored,
  };
}

/** dir is the absolute service-owned data directory. Only an absent source
 * returns undefined. A broken managed credential must not trigger fallback. */
export function loadManaged(
  db: DatabaseSync,
  dir: string,
  source: Source,
): Config | undefined {
  try {
    const row = readRow(db, source);
    return row ? read(directory(dir, false), source, row).config : undefined;
  } catch {
    throw Error(
      'The saved connection is unavailable. Check the private credential storage.',
    );
  }
}

// A callback may run after the DB transaction has finished. Never unlink a
// replacement file or follow a redirected directory during cleanup.
function discard(stored: Stored | undefined) {
  if (!stored) return;
  try {
    const { directory, file } = stored;
    const folder = stat(directory.path);
    if (
      !same(folder, directory.info) ||
      !folder.isDirectory() ||
      !owned(folder) ||
      folder.mode & 0o077n
    )
      return;
    const current = stat(file.path);
    if (
      privateFile(current) &&
      same(current, file.info) &&
      current.ctimeNs === file.info.ctimeNs
    )
      unlinkSync(file.path);
  } catch {
    // A failed cleanup can leave an owner-only orphan. A committed row must
    // never be reported as rolled back or cause the active key to be removed.
  }
}

function writeFile(folder: File, path: string, data: Buffer): Stored {
  let staged: Stored | undefined;
  try {
    const fd = openSync(path, O_CREAT | O_EXCL | O_WRONLY | O_NOFOLLOW, 0o600);
    try {
      check(privateFile(descriptor(fd)));
      writeFileSync(fd, data);
      fsyncSync(fd);
    } finally {
      try {
        staged = { directory: folder, file: { path, info: descriptor(fd) } };
      } finally {
        closeSync(fd);
      }
    }
    const parent = openSync(folder.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
    try {
      const written = stat(path);
      check(
        same(folder.info, descriptor(parent)) &&
          same(staged.file.info, written) &&
          privateFile(written) &&
          written.size === BigInt(data.length) &&
          written.ctimeNs === staged.file.info.ctimeNs,
      );
      fsyncSync(parent);
    } finally {
      closeSync(parent);
    }
    return staged;
  } catch {
    discard(staged);
    throw Error('Cannot write private credential storage.');
  }
}

function cleanup(staged: Stored, prior?: Stored) {
  let done = false;
  function finish(commit: boolean) {
    if (done) return;
    done = true;
    discard(commit ? prior : staged);
  }
  return { rollback: () => finish(false), committed: () => finish(true) };
}

// Private settings and push subscriptions share the same file ownership,
// durability and cleanup rules. Purpose is a server-side namespace only.
const maxPrivate = 32768;
function privatePath(folder: File, purpose: string, credential: string) {
  check(
    typeof purpose === 'string' && purpose.length > 0 && purpose.length <= 512,
  );
  check(typeof credential === 'string' && /^[a-f0-9]{64}$/.test(credential));
  const id = createHash('sha256')
    .update(JSON.stringify([purpose, credential]))
    .digest('hex');
  return join(folder.path, 'private-' + id + '.json');
}
function privateRecord(dir: string, purpose: string, credential: string) {
  try {
    const folder = directory(dir, false);
    return readFile(
      folder,
      privatePath(folder, purpose, credential),
      maxPrivate,
    );
  } catch {
    throw Error('Cannot read private credential storage.');
  }
}
export function loadPrivate(
  dir: string,
  purpose: string,
  credential: string,
): string {
  const { data } = privateRecord(dir, purpose, credential);
  const text = data.toString('utf8');
  check(Buffer.from(text).equals(data));
  return text;
}

/** Create inside the transaction, then either commit the new handle and call
 * committed(), or roll back and call rollback(). Never store contents in SQL. */
export function savePrivate(
  dir: string,
  purpose: string,
  contents: string,
  previous?: string,
) {
  try {
    const data = Buffer.from(contents, 'utf8');
    check(
      data.length > 0 &&
        data.length <= maxPrivate &&
        data.toString('utf8') === contents,
    );
    const prior =
      previous === undefined
        ? undefined
        : privateRecord(dir, purpose, previous).stored;
    const folder = prior?.directory ?? directory(dir, true);
    const credential = randomBytes(32).toString('hex');
    const staged = writeFile(
      folder,
      privatePath(folder, purpose, credential),
      data,
    );
    return { credential, ...cleanup(staged, prior) };
  } catch {
    throw Error('Cannot save private credential storage.');
  }
}

/** Call the returned cleanup only after committing deletion of the handle. */
export function removePrivate(
  dir: string,
  purpose: string,
  credential: string,
): () => void {
  const { stored } = privateRecord(dir, purpose, credential);
  return () => discard(stored);
}

/** Remove the binding in the caller's transaction. Invoke the returned
 * cleanup only after COMMIT. A rollback keeps the original key usable. */
export function removeManaged(
  db: DatabaseSync,
  dir: string,
  source: Source,
): () => void {
  try {
    check(db.isTransaction);
    const row = readRow(db, source);
    if (!row) return () => {};
    const previous = read(directory(dir, false), source, row).stored;
    check(
      db
        .prepare(
          'DELETE FROM managed_connections WHERE source=? AND credential=?',
        )
        .run(source, row.credential).changes === 1,
    );
    return () => {
      try {
        if (!db.isOpen || db.isTransaction) return;
        const active = db
          .prepare('SELECT 1 FROM managed_connections WHERE credential=?')
          .get(row.credential);
        if (!active) discard(previous);
      } catch {
        // If removal cannot be confirmed, keep the private file.
      }
    };
  } catch {
    throw Error(
      'The connection could not be removed. Check the private credential storage.',
    );
  }
}

/** Stage inside the caller's write transaction. Call committed() only after
 * COMMIT succeeds, or rollback() after ROLLBACK, including on a commit error. */
export function saveManaged(
  db: DatabaseSync,
  dir: string,
  source: Source,
  config: Config,
) {
  let staged: Stored | undefined;
  try {
    check(db.isTransaction);
    const { key, allowHttp, publicHost = '' } = config;
    const url = validateConnection(
      config.url,
      key,
      allowHttp,
      source,
      publicHost,
    );
    const previous = readRow(db, source);
    const folder = directory(dir, !previous);
    const prior = previous ? read(folder, source, previous).stored : undefined;
    const credential = randomBytes(32).toString('hex');
    const path = location(folder, source, {
      url,
      allowHttp: Number(allowHttp),
      publicHost,
      credential,
    });
    staged = writeFile(folder, path, Buffer.from(key));
    check(
      db
        .prepare(
          'INSERT INTO managed_connections(source,url,allowHttp,credential,publicHost) VALUES(?,?,?,?,?) ' +
            'ON CONFLICT(source) DO UPDATE SET url=excluded.url,allowHttp=excluded.allowHttp,credential=excluded.credential,publicHost=excluded.publicHost',
        )
        .run(source, url, Number(allowHttp), credential, publicHost).changes ===
        1,
    );
    return cleanup(staged, prior);
  } catch {
    discard(staged);
    throw Error(
      'The connection could not be saved. Check the private credential storage.',
    );
  }
}
