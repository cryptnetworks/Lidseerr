import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Music, User } from '../shared/contracts.mts';
import type { Block, ListState, Watchlist } from '../shared/lists.mts';
import { allowed } from './access.mts';
import { ApiError, body, deny } from './auth.mts';
import { transaction } from './database.mts';
import {
  assertAllowed,
  identity,
  label,
  memberText,
  rememberTags,
  restrictedEntries,
  tags,
} from './list-policy.mts';
import { registerIssues } from './issues.mts';
export {
  createLists,
  filterShelves,
  assertAllowed,
  isBlocked,
  assertRequestAllowed,
  requestBlocked,
  rememberTags,
} from './list-policy.mts';

const path = '/api/v1/lists';
const selection = ['source', 'id', 'group', 'artist'];
type Permission = 'lists' | 'issues' | 'manageIssues' | 'blocklist';
type Input = Record<string, string>;
type Catalog = {
  resolveAlbum: (input: Input) => Music;
  resolveArtist: (input: Input) => Music;
  scope: () => string | undefined;
};
export type Selected = {
  item: Music;
  name: string;
  title: string;
  artist: string;
  group: string;
};
export type Action = (actor: User, input: Input) => unknown;
export type Route = (
  name: string,
  permission: Permission | 'member' | 'selection',
  fields: string[],
  action: Action,
) => void;

function watchlist(db: DatabaseSync, userId: number): Watchlist {
  const blocked = restrictedEntries(db);
  const saved = db
    .prepare(
      `
    SELECT id,artistMbid,releaseGroup,name,title,created FROM watchlist WHERE userId=?
    ORDER BY created DESC,id DESC
  `,
    )
    .all(userId)
    .map((row) => {
      const artist = String(row.artistMbid),
        group = String(row.releaseGroup);
      const hidden = blocked(artist, group);
      return {
        id: Number(row.id),
        kind: group ? ('album' as const) : ('artist' as const),
        name: hidden ? 'Restricted music' : String(row.name),
        title: hidden ? '' : String(row.title),
        created: Number(row.created),
        restricted: hidden,
      };
    });
  const notices = db
    .prepare(
      `
    SELECT n.id,n.title,w.name,n.released,w.artistMbid,n.releaseGroup
    FROM watch_releases n JOIN watchlist w ON w.id=n.watchId
    WHERE w.userId=? AND n.seen=0 AND n.released<=? ORDER BY n.released DESC,n.id DESC
  `,
    )
    .all(userId, Date.now())
    .filter((row) => !blocked(String(row.artistMbid), String(row.releaseGroup)))
    .slice(0, 50)
    .map((row) => ({
      id: Number(row.id),
      title: String(row.title),
      name: String(row.name),
      released: Number(row.released),
    }));
  return { saved, notices };
}

export function registerLists(
  app: FastifyInstance,
  db: DatabaseSync,
  authorize: (req: FastifyRequest, level: 'user') => User,
  catalog: Catalog,
) {
  function requireAccess(
    req: FastifyRequest,
    permission: Parameters<Route>[1],
  ) {
    const actor = authorize(req, 'user');
    const permissions: Permission[] =
      permission === 'selection'
        ? ['lists', 'issues', 'blocklist']
        : permission === 'member'
          ? ['issues', 'manageIssues']
          : [permission];
    if (!permissions.some((p) => allowed(db, actor, p))) deny();
    return actor;
  }
  const route: Route = (name, permission, fields, action) => {
    app.post(
      path + '/' + name,
      {
        config: {
          rateLimit: {
            max: 60,
            timeWindow: 60000,
            keyGenerator: (req) =>
              'lists-' + name + '-' + authorize(req, 'user').id,
          },
        },
      },
      async (req) => {
        const actor = requireAccess(req, permission);
        const input = body(req, ...fields);
        return transaction(db, () => action(actor, input));
      },
    );
  };
  function selected({ source, id, group, artist }: Input): Selected {
    if (source !== 'Lidarr' || !artist || !id)
      throw new ApiError(400, 'Choose a current artist or album from Lidarr.');
    const item = (group ? catalog.resolveAlbum : catalog.resolveArtist)({
      source,
      id,
      group,
      artist,
    });
    const target = identity(item);
    if (
      item.id !== id ||
      item.kind !== (group ? 'album' : 'artist') ||
      target.artist !== artist ||
      target.group !== group
    )
      throw new ApiError(409, 'Music details changed. Choose this item again.');
    assertAllowed(db, item);
    const name = label(group ? item.artist : item.title);
    const title = group ? label(item.title) : '';
    if (!name || (group && !title))
      throw new ApiError(409, 'Choose an item with complete music details.');
    return { artist, group, name, title, item };
  }
  function state(actor: User, record: Selected): ListState {
    const row =
      allowed(db, actor, 'lists') &&
      db
        .prepare(
          'SELECT id FROM watchlist WHERE userId=? AND artistMbid=? AND releaseGroup=?',
        )
        .get(actor.id, record.artist, record.group);
    return {
      saved: row ? Number(row.id) : undefined,
      tags: allowed(db, actor, 'blocklist') ? tags(record.item) : [],
    };
  }
  app.get(path, async (req) => watchlist(db, requireAccess(req, 'lists').id));
  route('inspect', 'selection', selection, (actor, input) =>
    state(actor, selected(input)),
  );
  route('save', 'lists', selection, (actor, input) => {
    const value = selected(input);
    if (!state(actor, value).saved) {
      const count = db
        .prepare('SELECT count(*) AS n FROM watchlist WHERE userId=?')
        .get(actor.id);
      if (Number(count?.n) >= 500)
        throw new ApiError(409, 'Remove a saved item before adding another.');
      rememberTags(db, value.item);
      db.prepare(
        'INSERT INTO watchlist(userId,artistMbid,releaseGroup,name,title,created) VALUES(?,?,?,?,?,?)',
      ).run(
        actor.id,
        value.artist,
        value.group,
        value.name,
        value.title,
        Date.now(),
      );
    }
    return state(actor, value);
  });
  route('remove', 'lists', ['id'], (actor, input) => {
    const result = db
      .prepare('DELETE FROM watchlist WHERE id=? AND userId=?')
      .run(input.id, actor.id);
    if (!result.changes) throw new ApiError(404, 'Saved item unavailable.');
    return watchlist(db, actor.id);
  });
  route('read', 'lists', ['id'], (actor, input) => {
    const result = db
      .prepare(
        `UPDATE watch_releases SET seen=1 WHERE id=? AND released<=? AND seen=0 AND watchId IN
      (SELECT id FROM watchlist WHERE userId=?)`,
      )
      .run(input.id, Date.now(), actor.id);
    if (!result.changes) throw new ApiError(404, 'Notice unavailable.');
    return watchlist(db, actor.id);
  });

  function blocks() {
    return db
      .prepare(
        'SELECT id,kind,label,reason,created,expires FROM music_blocks ORDER BY id DESC',
      )
      .all() as Block[];
  }
  app.get(path + '/blocks', async (req) => {
    requireAccess(req, 'blocklist');
    return { blocks: blocks(), now: Date.now() };
  });
  function block(
    actor: User,
    { kind, tag, reason, days }: Input,
    record?: Selected,
  ) {
    const value = label(tag, 64).toLowerCase();
    if (
      (kind === 'tag' &&
        (!value || (record && !tags(record.item).includes(value)))) ||
      (kind !== 'tag' &&
        (!record ||
          tag ||
          !(kind === 'artist' || (kind === 'group' && record.group))))
    )
      throw new ApiError(400, 'Choose an artist, album or tag to block.');
    const target =
      kind === 'tag'
        ? value
        : kind === 'artist'
          ? record!.artist
          : record!.group;
    const display =
      kind === 'tag'
        ? value
        : kind === 'artist'
          ? record!.name
          : record!.title + ' · ' + record!.name;
    const why = memberText(reason, 240);
    if (!why || !/^(0|[1-9]\d{0,3})$/.test(days) || Number(days) > 3650)
      throw new ApiError(
        400,
        'Provide a reason without paths, links or credentials and a duration up to 3,650 days.',
      );
    if (record) rememberTags(db, record.item);
    const now = Date.now();
    db.prepare(
      'DELETE FROM music_blocks WHERE kind=? AND target=? AND expires<=?',
    ).run(kind, target, now);
    const row = db
      .prepare(
        'INSERT INTO music_blocks(kind,target,label,reason,created,expires) VALUES(?,?,?,?,?,?) ON CONFLICT DO NOTHING',
      )
      .run(
        kind,
        target,
        display,
        why,
        now,
        days === '0' ? null : now + Number(days) * 86400000,
      );
    if (!row.changes)
      throw new ApiError(409, 'This restriction is already active.');
    db.prepare("INSERT INTO events VALUES(?,?,?,'block-create','success')").run(
      'block:' + row.lastInsertRowid,
      now,
      actor.username,
    );
    return { id: Number(row.lastInsertRowid) };
  }
  route(
    'block',
    'blocklist',
    [...selection, 'kind', 'tag', 'reason', 'days'],
    (actor, input) => block(actor, input, selected(input)),
  );
  route('tag', 'blocklist', ['tag', 'reason', 'days'], (actor, input) =>
    block(actor, { ...input, kind: 'tag' }),
  );
  route('unblock', 'blocklist', ['id'], (actor, input) => {
    const result = db
      .prepare('DELETE FROM music_blocks WHERE id=? RETURNING id')
      .get(input.id);
    if (!result) throw new ApiError(404, 'Restriction unavailable.');
    db.prepare("INSERT INTO events VALUES(?,?,?,'block-remove','success')").run(
      'block:' + result.id,
      Date.now(),
      actor.username,
    );
    return { blocks: blocks(), now: Date.now() };
  });

  registerIssues(db, route, selection, selected, catalog.scope);
}
