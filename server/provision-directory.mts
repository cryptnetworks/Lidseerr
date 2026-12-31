import type { Player } from '../shared/library-sync.mts';
import { maxDirectory } from '../shared/provision.mts';

export type DirectoryUser = { id: string; name: string };
type Recordset = Record<string, unknown>;
function record(value: unknown): Recordset {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw Error('Invalid user directory');
  return value as Recordset;
}
function uuid(id: unknown) {
  if (
    typeof id !== 'string' ||
    !/^(?:[a-f0-9]{32}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/i.test(
      id,
    ) ||
    !/[1-9a-f]/i.test(id)
  )
    return '';
  return id.replaceAll('-', '').toLowerCase();
}
export function accountName(value: unknown, key?: string) {
  if (
    typeof value !== 'string' ||
    value.length > 100 ||
    !value.trim() ||
    (key && value.toLowerCase().includes(key.toLowerCase())) ||
    /[\p{C}<>\\/\p{Zl}\p{Zp}]|[a-f0-9]{32}|(?:password|api[ _-]?key|token)\s*[:=]/iu.test(
      value,
    )
  )
    return '';
  return value.trim();
}
// The authenticated client owns transport, DNS, timeouts, limits, URLs and
// credentials. Never follow a path, avatar or token in a directory response.
export function providerDirectory(
  source: Player,
  send: (path: string, params: Record<string, string>) => Promise<Buffer>,
  key: string,
) {
  return async (selection: string): Promise<DirectoryUser[]> => {
    const path =
      source === 'Plex'
        ? 'accounts'
        : source === 'Jellyfin'
          ? 'Users'
          : 'rest/getUsers';
    const data: unknown = JSON.parse(
      (
        await send(path, source === 'Jellyfin' ? { IsDisabled: 'false' } : {})
      ).toString(),
    );
    let records: unknown = data;
    if (source === 'Plex') {
      const container = record(record(data).MediaContainer);
      records = container.Account ?? (container.size === 0 ? [] : undefined);
    } else if (source === 'Navidrome') {
      const response = record(record(data)['subsonic-response']);
      if (response.status !== 'ok' || response.type !== 'navidrome')
        throw Error('Directory not available');
      records = record(response.users).user ?? [];
    }
    if (!Array.isArray(records) || records.length > maxDirectory)
      throw Error('Invalid directory');
    const found: DirectoryUser[] = [];
    for (const entry of records) {
      const fields = record(entry);
      const label =
        source === 'Plex'
          ? fields.name
          : source === 'Jellyfin'
            ? fields.Name
            : fields.username;
      const name = accountName(label, key);
      if (!name) continue;
      let id: string;
      if (source === 'Plex') {
        if (typeof fields.id !== 'string' && !Number.isSafeInteger(fields.id))
          continue;
        id = String(fields.id);
        if (!/^[1-9][0-9]{0,18}$/.test(id) || fields.deleted || fields.disabled)
          continue;
      } else if (source === 'Jellyfin') {
        id = uuid(fields.Id);
        if (!id || !fields.Policy) continue;
        const policy = record(fields.Policy);
        if (policy.IsDisabled !== false || policy.EnableMediaPlayback === false)
          continue;
        if (policy.EnableAllFolders !== true) {
          if (!Array.isArray(policy.EnabledFolders)) continue;
          const allowed = new Set(
            policy.EnabledFolders.map(uuid).filter(Boolean),
          );
          if (
            !selection.split(',').every((folder) => allowed.has(uuid(folder)))
          )
            continue;
        }
      } else {
        if (fields.disabled || fields.streamRole === false) continue;
        id = name.toLowerCase();
      }
      found.push({ id, name });
    }
    return found;
  };
}
