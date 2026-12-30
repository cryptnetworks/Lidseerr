import { preferences } from './preferences.mts';
import type { DatabaseSync } from 'node:sqlite';
import type { SetupService, Source } from '../shared/contracts.mts';
import { digest } from './database.mts';
import {
  candidate,
  mediaCandidates,
  mediaScope,
  type MediaCandidate,
} from './media.mts';
import {
  loadManaged,
  removeManaged,
  saveManaged,
  validateConnection,
} from './connection-store.mts';
import { ApiError } from './auth.mts';
import { canonicalNamedAddress, secret, serviceIdentity } from './remote.mts';
import type { Read } from './service.mts';
import type { Write } from './submission.mts';
import { submissionWriter } from './submission-worker.mts';

export type Integration = {
  base: string;
  publicHost?: string;
  read: Read;
  write?: Write;
};
type Client = Integration | MediaCandidate;
type Description = NonNullable<SetupService['connection']>;
export type StagedConnection = {
  client: Client;
  scope: string;
  persist: () => ReturnType<typeof saveManaged>;
  activate: () => void;
};
export type ConnectionSettings = {
  directory: string;
  describe: (source: Source) => Description;
  stage: (
    source: Source,
    url: string,
    key: string,
    allowHttp: boolean,
    publicHost?: string,
  ) => StagedConnection;
  disconnect: (name: Source) => () => void;
  publish: (base: string, publicHost?: string) => boolean;
};
export type Slot = 'A' | 'B';
type Slots = {
  current: Slot;
  stage: () => {
    client: Client;
    unchanged: () => boolean;
    activate: () => void;
  };
};
export type Rotations = Map<Source, Slots>;

// The browser can select only the other slot. Both file paths and the exact
// destination, including any permission to submit, come from the operator.
export function runtimeIntegrations(
  db: DatabaseSync,
  env: NodeJS.ProcessEnv,
  connect: (
    base: string,
    key: string,
    http: boolean,
    timeout?: () => number,
    publicHost?: string,
  ) => Read,
  directory?: string,
) {
  const timeout = () => preferences(db).timeout * 1000;
  const rotations: Rotations = new Map();
  const descriptions = new Map<Source, Description>();
  const describe = (name: Source) =>
    descriptions.get(name) ?? {
      url: '',
      managed: false,
      allowHttp: false,
      locked: false,
    };
  const approvedHost = env.LIDARR_PUBLIC_HTTPS_HOST ?? '';
  const originalBase = env.LIDARR_URL
    ? (canonicalNamedAddress('Lidarr', env.LIDARR_URL) ??
      env.LIDARR_URL.replace(/\/?$/, '/'))
    : undefined;
  const saved = (name: Source) =>
    directory ? loadManaged(db, directory, name) : undefined;
  const disabled = (name: Source) =>
    !!db
      .prepare('SELECT 1 FROM disconnected_services WHERE source=?')
      .get(name);
  const configured = saved('Lidarr');
  function provision<T extends Client>(
    name: Source,
    scope: string,
    file: string,
    make: (key: string) => T,
    activate: (client: T) => void,
  ) {
    const other = env[name.toUpperCase() + '_KEY_FILE_B'];
    const saved = db
      .prepare('SELECT slot FROM service_health WHERE source=? AND scope=?')
      .get(name, scope);
    const current = saved?.slot === 'B' ? 'B' : 'A';
    if ((current === 'B' && !other) || other === file)
      throw Error('Check alternate credential file configuration for ' + name);
    let activeKey = secret(current === 'B' ? other! : file);
    const active = make(activeKey);
    if (other) {
      const slots: Slots = {
        current,
        stage() {
          const next = slots.current === 'A' ? 'B' : 'A';
          const path = next === 'A' ? file : other;
          const key = secret(path);
          if (key === activeKey) throw Error('Unchanged key');
          const client = make(key);
          return {
            client,
            unchanged: () => secret(path) === key,
            activate() {
              activate(client);
              activeKey = key;
              slots.current = next;
            },
          };
        },
      };
      rotations.set(name, slots);
    }
    return active;
  }
  let integration: Integration | undefined;
  if (configured) {
    const { url: base, key, allowHttp, publicHost = '' } = configured;
    if (env.LIDARR_SUBMISSION_URL && publicHost !== approvedHost)
      throw Error(
        'Lidarr submission requires the same DNS approval as the saved connection.',
      );
    // A UI edit can never create a submission capability. A separately
    // supplied write destination must match the saved URL on startup.
    integration = {
      base,
      ...(publicHost && { publicHost }),
      read: connect(base, key, allowHttp, timeout, publicHost),
      write: env.LIDARR_SUBMISSION_URL
        ? submissionWriter(
            base,
            key,
            allowHttp,
            env.LIDARR_SUBMISSION_URL,
            publicHost,
          )
        : undefined,
    };
    descriptions.set('Lidarr', {
      url: base,
      ...(publicHost && { publicHost }),
      allowHttp,
      managed: true,
      locked: !!integration.write,
    });
  } else if (
    !disabled('Lidarr') &&
    (env.LIDARR_URL || env.LIDARR_KEY_FILE || env.LIDARR_SUBMISSION_URL)
  ) {
    const file = env.LIDARR_KEY_FILE,
      base = originalBase;
    if (!base || !file)
      throw Error('Provide LIDARR_URL and an owner-only LIDARR_KEY_FILE.');
    const http = env.ALLOW_PRIVATE_HTTP === '1',
      approved = env.LIDARR_SUBMISSION_URL;
    const make = (key: string): Integration => ({
      base,
      ...(approvedHost && { publicHost: approvedHost }),
      read: connect(base, key, http, timeout, approvedHost),
      write: approved
        ? submissionWriter(base, key, http, approved, approvedHost)
        : undefined,
    });
    descriptions.set('Lidarr', {
      url: base,
      ...(approvedHost && { publicHost: approvedHost }),
      managed: false,
      allowHttp: http && base.startsWith('http:'),
      locked: !!approved,
    });
    // Long-lived workers retain the wrapper, never a superseded key.
    let active = provision(
      'Lidarr',
      digest(serviceIdentity({ base, publicHost: approvedHost })),
      file,
      make,
      (next) => {
        active = next;
      },
    );
    integration = {
      base,
      ...(approvedHost && { publicHost: approvedHost }),
      read: (route, params) => active.read(route, params),
      write: active.write
        ? (route, payload) => active.write!(route, payload)
        : undefined,
    };
  }
  // A saved replacement is authoritative, even when an old environment
  // path still exists. Never read a retired key or send it to the new URL.
  const providers = ['Plex', 'Jellyfin', 'Navidrome'] as const;
  const operator = { ...env };
  const managed: MediaCandidate[] = [];
  for (const name of providers) {
    const config = saved(name);
    if (!config && !disabled(name)) continue;
    const prefix = name.toUpperCase();
    if (env[name === 'Plex' ? 'PLEX_SECTION_ID' : prefix + '_LIBRARY_ID'])
      throw Error('A pinned library conflicts with a managed connection.');
    delete operator[prefix + '_URL'];
    delete operator[prefix + '_KEY_FILE'];
    if (!config) continue;
    managed.push(
      candidate(
        name,
        config.url,
        config.key,
        '',
        config.allowHttp,
        timeout,
        config.publicHost,
      ),
    );
    descriptions.set(name, {
      url: config.url,
      allowHttp: config.allowHttp,
      ...(config.publicHost && { publicHost: config.publicHost }),
      managed: true,
      locked: false,
    });
  }
  const candidates: MediaCandidate[] = mediaCandidates(
    operator,
    (name, url, file, section, http, publicHost) => {
      const scope = mediaScope(name, url, publicHost);
      descriptions.set(name, {
        url: url.replace(/\/?$/, '/'),
        ...(publicHost && { publicHost }),
        managed: false,
        allowHttp: http && url.startsWith('http:'),
        locked: !!section,
      });
      return provision(
        name,
        scope,
        file,
        (key) => candidate(name, url, key, section, http, timeout, publicHost),
        (next) => {
          candidates[candidates.findIndex((c) => c.name === name)] = next;
        },
      );
    },
  );
  candidates.push(...managed);
  candidates.sort(
    (a, b) => providers.indexOf(a.name) - providers.indexOf(b.name),
  );
  function stage(
    name: Source,
    input: string,
    key: string,
    allowHttp: boolean,
    publicHost = '',
  ): StagedConnection {
    if (!directory || describe(name).locked)
      throw new ApiError(409, 'This service is pinned by the server operator.');
    let client: Client, url: string;
    try {
      url = validateConnection(input, key, allowHttp, name, publicHost);
      client =
        name === 'Lidarr'
          ? {
              base: url,
              ...(publicHost && { publicHost }),
              read: connect(url, key, allowHttp, timeout, publicHost),
            }
          : candidate(name, url, key, '', allowHttp, timeout, publicHost);
    } catch {
      throw new ApiError(
        400,
        'Check the hostname, port and new service key. Public access requires approval for the exact HTTPS domain. HTTP requires private LAN approval.',
      );
    }
    return {
      client,
      scope: 'read' in client ? digest(serviceIdentity(client)) : client.scope,
      persist: () => {
        db.prepare('DELETE FROM disconnected_services WHERE source=?').run(
          name,
        );
        return saveManaged(db, directory, name, {
          url,
          key,
          allowHttp,
          publicHost,
        });
      },
      activate() {
        descriptions.set(name, {
          url,
          ...(publicHost && { publicHost }),
          managed: true,
          allowHttp,
          locked: false,
        });
        rotations.delete(name);
        if ('connect' in client) {
          const index = candidates.findIndex((c) => c.name === name);
          if (index === -1) candidates.push(client);
          else candidates[index] = client;
        }
      },
    };
  }
  function disconnect(name: Source) {
    if (!directory || describe(name).locked || !describe(name).url)
      throw new ApiError(409, 'This connection cannot be disconnected.');
    const cleanup = removeManaged(db, directory, name);
    // Remember the explicit disconnect so an old environment key doesn't
    // silently restore the service after a restart.
    db.prepare('INSERT OR IGNORE INTO disconnected_services VALUES(?)').run(
      name,
    );
    return () => {
      descriptions.delete(name);
      rotations.delete(name);
      const index = candidates.findIndex((c) => c.name === name);
      if (index >= 0) candidates.splice(index, 1);
      cleanup();
    };
  }
  const settings: ConnectionSettings | undefined = directory
    ? {
        directory,
        describe,
        stage,
        disconnect,
        publish: (base, publicHost = '') =>
          base === originalBase && approvedHost === publicHost,
      }
    : undefined;
  return { integration, candidates, rotations, settings };
}
