import type { DatabaseSync } from 'node:sqlite';
import type { Source } from '../shared/contracts.mts';
import { digest } from './database.mts';
import {
  candidate,
  mediaCandidates,
  mediaScope,
  type MediaCandidate,
} from './media.mts';
import { secret } from './remote.mts';
import type { Read } from './service.mts';
import type { Write } from './submission.mts';
import { submissionWriter } from './submission-worker.mts';

export type Integration = { base: string; read: Read; write?: Write };
type Client = Integration | MediaCandidate;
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
  connect: (base: string, key: string, http: boolean) => Read,
) {
  const rotations: Rotations = new Map();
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
  if (env.LIDARR_URL || env.LIDARR_KEY_FILE || env.LIDARR_SUBMISSION_URL) {
    const file = env.LIDARR_KEY_FILE,
      base = env.LIDARR_URL?.replace(/\/?$/, '/');
    if (!base || !file)
      throw Error('Provide LIDARR_URL and an owner-only LIDARR_KEY_FILE.');
    const http = env.ALLOW_PRIVATE_HTTP === '1',
      approved = env.LIDARR_SUBMISSION_URL;
    const make = (key: string): Integration => ({
      base,
      read: connect(base, key, http),
      write: approved ? submissionWriter(base, key, http, approved) : undefined,
    });
    // Long-lived workers retain the wrapper, never a superseded key.
    let active = provision('Lidarr', digest(base), file, make, (next) => {
      active = next;
    });
    integration = {
      base,
      read: (route, params) => active.read(route, params),
      write: active.write
        ? (route, payload) => active.write!(route, payload)
        : undefined,
    };
  }
  const candidates: MediaCandidate[] = mediaCandidates(
    env,
    (name, url, file, section, http) => {
      const scope = mediaScope(name, url);
      return provision(
        name,
        scope,
        file,
        (key) => candidate(name, url, key, section, http),
        (next) => {
          candidates[candidates.findIndex((c) => c.name === name)] = next;
        },
      );
    },
  );
  return { integration, candidates, rotations };
}
