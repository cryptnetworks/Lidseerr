import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  type BigIntStats,
} from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Music } from '../shared/contracts.mts';
import { digest, token } from './database.mts';
import { identity, isBlocked, tags } from './list-policy.mts';

const route = '/api/v1/catalog-art/';
const limit = 2_000_000;
const stat = (path: string) =>
  lstatSync(path, { bigint: true, throwIfNoEntry: false });
function trusted(info?: BigIntStats): info is BigIntStats {
  const uid = process.getuid?.();
  return (
    !!info &&
    uid !== undefined &&
    (info.uid === 0n || info.uid === BigInt(uid)) &&
    !(info.mode & 0o022n)
  );
}
function directory(path: string) {
  const info = stat(path);
  return trusted(info) && info.isDirectory();
}
function rootOf(path?: string) {
  if (!path || !isAbsolute(path)) return;
  try {
    const dir = resolve(path);
    if (directory(dir)) return realpathSync.native(dir);
  } catch {
    /* Optional artwork only. */
  }
}

type Ref = { item: Music; name: string };
function locate(root: string, ref: Ref) {
  const base = join(root, 'catalog-art');
  const folder = join(base, ref.item.kind);
  if (!directory(root) || !directory(base) || !directory(folder)) return;
  const path = join(folder, ref.name);
  const info = stat(path);
  if (
    !trusted(info) ||
    !info.isFile() ||
    info.nlink !== 1n ||
    info.size < 32n ||
    info.size > BigInt(limit)
  )
    return;
  return { path, info };
}

// Check JPEG boundaries, frame dimensions and the start of scan. Never
// choose a content type from the extension or pass through arbitrary files.
function jpeg(data: Buffer) {
  if (
    data.readUInt16BE(0) !== 0xffd8 ||
    data.readUInt16BE(data.length - 2) !== 0xffd9
  )
    return false;
  let frame = false;
  for (let offset = 2; offset + 4 < data.length - 2;) {
    if (data[offset] !== 0xff) return false;
    const type = data[offset + 1],
      length = data.readUInt16BE(offset + 2);
    const next = offset + 2 + length;
    if (length < 2 || next >= data.length - 2) return false;
    if (type === 0xc0 || type === 0xc1 || type === 0xc2) {
      if (frame || length < 11 || data[offset + 4] !== 8) return false;
      const height = data.readUInt16BE(offset + 5),
        width = data.readUInt16BE(offset + 7);
      if (!height || !width || height > 4096 || width > 4096) return false;
      frame = true;
    } else if (type === 0xda) {
      return (
        frame &&
        length >= 8 &&
        data.indexOf(Buffer.from([0xff, 0xd9]), next) === data.length - 2
      );
    } else if (!(
      type === 0xc4 ||
      type === 0xdb ||
      type === 0xdd ||
      type === 0xfe ||
      (type >= 0xe0 && type <= 0xef)
    ))
      return false;
    offset = next;
  }
  return false;
}

function stamp(info: BigIntStats) {
  return [info.dev, info.ino, info.size, info.ctimeNs].join(':');
}
function read(path: string, info: BigIntStats) {
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const unchanged = () =>
      stamp(fstatSync(fd, { bigint: true })) === stamp(info);
    if (!unchanged()) return;
    const bytes = Buffer.alloc(Number(info.size));
    if (
      readSync(fd, bytes, 0, bytes.length, 0) === bytes.length &&
      unchanged() &&
      jpeg(bytes)
    )
      return bytes;
  } finally {
    closeSync(fd);
  }
}

export function registerCatalogArt(
  app: FastifyInstance,
  db: DatabaseSync,
  authorize: (req: FastifyRequest) => unknown,
  directory?: string,
  cacheImages: () => boolean = () => false,
) {
  const root = rootOf(directory);
  let salt = token();
  const refs = new Map<string, Ref>();
  const cache = new Map<
    string,
    { bytes: Buffer; stamp: string; until: number }
  >();
  function fallback(item: Music) {
    if (!root || !['artist', 'album'].includes(item.kind)) return;
    const { artist, group } = identity(item);
    const mbid = item.kind === 'artist' ? artist : group;
    if (!artist || !mbid) return;
    // Retain just enough trusted Discover context to recheck current rules.
    const ref: Ref = {
      name: mbid + '.jpg',
      item: {
        id: '',
        kind: item.kind,
        title: '',
        mbid,
        artistMbid: artist,
        genres: tags(item),
      },
    };
    try {
      if (!locate(root, ref)) return;
    } catch {
      return;
    }
    const ticket = digest(salt + JSON.stringify(ref.item));
    refs.delete(ticket);
    refs.set(ticket, ref);
    if (refs.size > 4096) refs.delete(refs.keys().next().value!);
    return route + ticket;
  }
  app.get<{ Params: { ticket: string } }>(
    route + ':ticket',
    { config: { rateLimit: { max: 400, timeWindow: 60000 } } },
    async (req, reply) => {
      authorize(req);
      const ref = refs.get(req.params.ticket);
      const missing = () => reply.code(404).send();
      if (!root || !ref || isBlocked(db, ref.item)) return missing();
      const cacheable = cacheImages();
      try {
        const file = locate(root, ref);
        if (!file) return missing();
        const { path, info } = file;
        const cached = cacheable && cache.get(path);
        let bytes: Buffer | undefined;
        if (cached && cached.until > Date.now() && cached.stamp === stamp(info))
          bytes = cached.bytes;
        else {
          cache.delete(path);
          bytes = read(path, info);
          if (!bytes) return missing();
          if (cacheable) {
            cache.set(path, {
              bytes,
              stamp: stamp(info),
              until: Date.now() + 300000,
            });
            if (cache.size > 16) cache.delete(cache.keys().next().value!);
          }
        }
        return reply
          .header('Cache-Control', 'no-store')
          .header('X-Content-Type-Options', 'nosniff')
          .header('Cross-Origin-Resource-Policy', 'same-origin')
          .type('image/jpeg')
          .send(bytes);
      } catch {
        return missing();
      }
    },
  );
  return {
    fallback,
    clear: () => cache.clear(),
    revoke() {
      salt = token();
      refs.clear();
      cache.clear();
    },
    size() {
      for (const [key, value] of cache)
        if (value.until <= Date.now()) cache.delete(key);
      return cache.size;
    },
  };
}
