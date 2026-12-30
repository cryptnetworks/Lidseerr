import { ApiError } from './auth.mts';
import { DockerPeerError } from './docker-lidarr.mts';
import type { Read } from './service.mts';

type Choice = { id: string; name: string };

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

async function load(read: Read, route: string) {
  try {
    return await read(route);
  } catch (error) {
    // An upstream error can contain a URL, raw response or credentials.
    if (error instanceof DockerPeerError)
      throw new ApiError(
        409,
        'Docker must resolve lidarr to one private container on a shared network. Check the service name and network.',
      );
    if (
      record(error) &&
      (error.name === 'TimeoutError' ||
        error.name === 'AbortError' ||
        (record(error.cause) && error.cause.code === 'UND_ERR_CONNECT_TIMEOUT'))
    )
      throw new ApiError(
        504,
        'Lidarr timed out. Check the address and port from the Lidseerr container. On a shared Docker network, try the service name lidarr.',
      );
    throw new ApiError(
      502,
      'Cannot read Lidarr settings. Check the address, API key and connection.',
    );
  }
}

function choices(
  input: unknown,
  kind: 'root folder' | 'quality profile' | 'metadata profile',
): Choice[] {
  const folders = kind === 'root folder';
  const invalid = () =>
    new ApiError(
      502,
      `Lidarr returned invalid ${kind} settings. Check IDs and names in Lidarr.`,
    );
  if (!Array.isArray(input)) throw invalid();
  const ids = new Set<number>();
  const result: Choice[] = [];
  for (const item of input) {
    if (!record(item)) throw invalid();
    const { id, name } = item;
    if (
      typeof id !== 'number' ||
      !Number.isSafeInteger(id) ||
      id < 1 ||
      ids.has(id)
    )
      throw invalid();
    ids.add(id);
    if (folders && item.accessible !== true) continue;
    // Use the configured display label only. Never substitute the filesystem path.
    if (
      typeof name !== 'string' ||
      !name.trim() ||
      name.length > 128 ||
      /[\\/\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name) ||
      /[a-f0-9]{32}|(?:api[ _-]?key|token|password)\s*[:=]/i.test(name)
    )
      throw invalid();
    result.push({ id: String(id), name: name.trim() });
  }
  if (!result.length)
    throw new ApiError(
      409,
      folders
        ? 'Lidarr needs an accessible root folder. Check folder permissions in Lidarr.'
        : `Create a ${kind} in Lidarr before continuing.`,
    );
  return result;
}

export async function inspectLidarr(read: Read): Promise<{
  version: string;
  folders: Choice[];
  quality: Choice[];
  metadata: Choice[];
}> {
  const status = await load(read, 'system/status');
  if (
    !record(status) ||
    status.appName !== 'Lidarr' ||
    typeof status.version !== 'string' ||
    !/^3\.\d{1,5}\.\d{1,5}\.\d{1,9}$/.test(status.version)
  )
    throw new ApiError(
      409,
      'Expected a Lidarr 3.x server. Check the address and version.',
    );

  const [roots, quality, metadata] = await Promise.all([
    load(read, 'rootfolder'),
    load(read, 'qualityprofile'),
    load(read, 'metadataprofile'),
  ]);
  return {
    version: status.version,
    folders: choices(roots, 'root folder'),
    quality: choices(quality, 'quality profile'),
    metadata: choices(metadata, 'metadata profile'),
  };
}
