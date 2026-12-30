import { queuePersonal } from './member-schema.mts';
import type { DatabaseSync } from 'node:sqlite';
import type { User } from '../shared/contracts.mts';
import {
  categories,
  type Category,
  type Issue,
  type Issues,
  type Thread,
} from '../shared/lists.mts';
import type { Route, Selected } from './lists.mts';
import { allowed } from './access.mts';
import { ApiError, deny } from './auth.mts';
import { memberText } from './list-policy.mts';

type RecordRow = {
  id: number;
  userId: number;
  title: string;
  name: string;
  releaseGroup: string;
  artistMbid: string;
  category: Category;
  message: string;
  resolved: number;
  revision: number;
  staffRevision: number;
  updated: number;
  scope: string;
  holdKey: string | null;
};
function summary(row: RecordRow): Issue {
  return {
    id: row.id,
    title: row.title,
    name: row.name,
    category: row.category,
    resolved: row.resolved === 1,
    updated: row.updated,
  };
}
function category(raw: string) {
  if (!Object.hasOwn(categories, raw))
    throw new ApiError(400, 'Choose an issue type.');
  return raw as Category;
}
function message(raw: string) {
  const value = memberText(raw, 1000);
  if (!value)
    throw new ApiError(
      400,
      'Use 1–1,000 characters without file paths, links or credentials.',
    );
  return value;
}
const missing = () => new ApiError(404, 'Issue unavailable.');
const stale = () =>
  new ApiError(409, 'The issue changed. Refresh before editing.');
const pageSize = 20;
export function registerIssues(
  db: DatabaseSync,
  route: Route,
  selection: string[],
  selected: (input: Record<string, string>) => Selected,
  scope: () => string | undefined,
) {
  const manages = (actor: User) => allowed(db, actor, 'manageIssues');
  const audit = (actor: User, id: number, action: string) =>
    db
      .prepare("INSERT INTO events VALUES(?,?,?,?,'success')")
      .run('issue:' + id, Date.now(), actor.username, 'issue-' + action);
  function lookup(actor: User, id: string) {
    const row = db.prepare('SELECT * FROM music_issues WHERE id=?').get(id) as
      RecordRow | undefined;
    if (!row || (!manages(actor) && row.userId !== actor.id)) throw missing();
    return row;
  }
  // Link only against scoped import evidence. Never send the JSON card,
  // paths, request owner or downloader identifiers to a reporter.
  function candidates(row: RecordRow) {
    if (!row.scope || scope() !== row.scope) return [];
    const linked = db
      .prepare(
        `
      SELECT h.key,json_extract(h.data,'$.checked') AS checked,p.requestId
      FROM holds h
      LEFT JOIN request_progress p ON p.holdKey=h.key
      LEFT JOIN requests r ON r.id=p.requestId
      LEFT JOIN album_snapshots s ON r.snapshotId=s.id
      LEFT JOIN request_context c ON r.id=c.requestId
      WHERE h.scope=? AND json_valid(h.data) AND (
        (p.requestId IS NULL AND lower(json_extract(h.data,'$.target.group'))=?)
        OR (s.releaseGroup=? AND s.artistMbid=? AND c.scope=h.scope)
      ) ORDER BY h.rowid DESC LIMIT 50
    `,
      )
      .all(row.scope, row.releaseGroup, row.releaseGroup, row.artistMbid);
    return linked
      .filter(
        (r) =>
          typeof r.key === 'string' &&
          /^[a-z0-9_-]{1,80}$/i.test(r.key) &&
          Number.isSafeInteger(r.checked) &&
          Number(r.checked) > 0,
      )
      .map((r) => ({
        key: String(r.key),
        checked: Number(r.checked),
        requestId: r.requestId ? Number(r.requestId) : undefined,
      }));
  }
  function thread(actor: User, id: string): Thread {
    const row = lookup(actor, id);
    const staff = manages(actor);
    const comments = db
      .prepare(
        `
      SELECT id,userId,staff,private,message,created,revision FROM issue_comments
      WHERE issueId=? AND (private=0 OR ?=1) ORDER BY id
    `,
      )
      .all(row.id, Number(staff))
      .map((c) => ({
        id: Number(c.id),
        mine: c.userId === actor.id,
        staff: c.staff === 1,
        private: c.private === 1,
        created: Number(c.created),
        message: String(c.message),
        revision: Number(c.revision),
      }));
    const holds = staff ? candidates(row) : [];
    return {
      ...summary(row),
      mine: actor.id === row.userId,
      message: row.message,
      comments,
      revision: row.revision,
      staff: staff
        ? {
            revision: row.staffRevision,
            holds,
            linked: holds.some((h) => h.key === row.holdKey)
              ? row.holdKey
              : null,
          }
        : undefined,
    };
  }
  function unique(
    owner: number,
    artist: string,
    group: string,
    type: Category,
    except = 0,
  ) {
    if (
      db
        .prepare(
          'SELECT 1 FROM music_issues WHERE userId=? AND artistMbid=? AND releaseGroup=? AND category=? AND resolved=0 AND id<>?',
        )
        .get(owner, artist, group, type, except)
    )
      throw new ApiError(
        409,
        'An open report already exists. Add a comment in Issues.',
      );
  }
  function editable(row: RecordRow, revision: string) {
    if (row.resolved || revision !== String(row.revision)) throw stale();
  }
  function changed(id: number, privateChange = false) {
    db.prepare(
      privateChange
        ? 'UPDATE music_issues SET staffRevision=staffRevision+1 WHERE id=?'
        : 'UPDATE music_issues SET revision=revision+1, updated=? WHERE id=?',
    ).run(...(privateChange ? [id] : [Date.now(), id]));
  }
  route(
    'report',
    'issues',
    [...selection, 'category', 'message'],
    (actor, input) => {
      const { artist, group, name, title } = selected(input);
      const type = category(input.category);
      const current = scope();
      if (!group || !current)
        throw new ApiError(409, 'Choose a current Lidarr album.');
      unique(actor.id, artist, group, type);
      const now = Date.now();
      const result = db
        .prepare(
          `INSERT INTO music_issues(userId,artistMbid,releaseGroup,name,title,category,message,created,updated,scope)
      VALUES(?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          actor.id,
          artist,
          group,
          name,
          title,
          type,
          message(input.message),
          now,
          now,
          current,
        );
      const id = Number(result.lastInsertRowid);
      audit(actor, id, 'create');
      return { id };
    },
  );
  route(
    'issues',
    'member',
    ['state', 'category', 'query', 'page'],
    (actor, input): Issues => {
      if (
        !['all', 'open', 'resolved'].includes(input.state) ||
        !/^\d{1,6}$/.test(input.page) ||
        input.query.length > 100
      )
        throw new ApiError(400, 'Choose valid issue filters.');
      if (input.category) category(input.category);
      const where = `FROM music_issues WHERE (? OR userId=?) AND (?='' OR category=?)
      AND instr(lower(title||' '||name||' #'||id),lower(?))>0`;
      const params = [
        Number(manages(actor)),
        actor.id,
        input.category,
        input.category,
        input.query.trim(),
      ];
      const totals = db
        .prepare(
          'SELECT count(*) AS total,coalesce(sum(resolved),0) AS closed ' +
            where,
        )
        .get(...params)!;
      const resolved = Number(totals.closed),
        open = Number(totals.total) - resolved;
      const total =
        input.state === 'open'
          ? open
          : input.state === 'resolved'
            ? resolved
            : open + resolved;
      const pages = Math.max(1, Math.ceil(total / pageSize));
      const rows = db
        .prepare(
          'SELECT * ' +
            where +
            ' AND (? OR resolved=?) ORDER BY updated DESC,id DESC LIMIT ? OFFSET ?',
        )
        .all(
          ...params,
          Number(input.state === 'all'),
          Number(input.state === 'resolved'),
          pageSize,
          Math.min(pages - 1, Number(input.page)) * pageSize,
        ) as RecordRow[];
      return { items: rows.map(summary), open, resolved, pages };
    },
  );
  route('thread', 'member', ['id'], (actor, input) => thread(actor, input.id));
  route(
    'edit',
    'issues',
    ['id', 'revision', 'category', 'message'],
    (actor, input) => {
      const row = lookup(actor, input.id);
      if (row.userId !== actor.id) deny();
      editable(row, input.revision);
      const type = category(input.category);
      unique(actor.id, row.artistMbid, row.releaseGroup, type, row.id);
      db.prepare('UPDATE music_issues SET category=?,message=? WHERE id=?').run(
        type,
        message(input.message),
        row.id,
      );
      changed(row.id);
      audit(actor, row.id, 'edit');
      return thread(actor, input.id);
    },
  );
  route(
    'comment',
    'member',
    ['id', 'revision', 'message', 'private'],
    (actor, input) => {
      const row = lookup(actor, input.id);
      editable(row, input.revision);
      const staff = manages(actor);
      if (input.private !== '0' && (input.private !== '1' || !staff)) deny();
      const hidden = Number(input.private);
      db.prepare(
        'INSERT INTO issue_comments(issueId,userId,staff,private,message,created) VALUES(?,?,?,?,?,?)',
      ).run(
        row.id,
        actor.id,
        Number(staff),
        hidden,
        message(input.message),
        Date.now(),
      );
      changed(row.id, !!hidden);
      if (!hidden && staff && actor.id !== row.userId)
        queuePersonal(db, row.userId, 'issue', row.id, row.revision + 1);
      audit(actor, row.id, 'comment');
      return thread(actor, input.id);
    },
  );
  route(
    'edit-comment',
    'member',
    ['id', 'comment', 'revision', 'message'],
    (actor, input) => {
      const row = lookup(actor, input.id);
      if (row.resolved) throw stale();
      const comment = db
        .prepare(
          `SELECT * FROM issue_comments WHERE issueId=? AND id=? AND userId=?`,
        )
        .get(row.id, input.comment, actor.id);
      if (!comment || (comment.staff && !manages(actor))) throw missing();
      if (String(comment.revision) !== input.revision) throw stale();
      db.prepare(
        'UPDATE issue_comments SET message=?,revision=revision+1 WHERE id=?',
      ).run(message(input.message), comment.id);
      changed(row.id, !!comment.private);
      audit(actor, row.id, 'edit');
      return thread(actor, input.id);
    },
  );
  route(
    'resolve',
    'manageIssues',
    ['id', 'revision', 'resolved'],
    (actor, input) => {
      const row = lookup(actor, input.id);
      if (
        input.revision !== String(row.revision) ||
        input.resolved !== String(1 - row.resolved)
      )
        throw stale();
      if (row.resolved)
        unique(
          row.userId,
          row.artistMbid,
          row.releaseGroup,
          row.category,
          row.id,
        );
      db.prepare('UPDATE music_issues SET resolved=? WHERE id=?').run(
        Number(input.resolved),
        row.id,
      );
      changed(row.id);
      if (actor.id !== row.userId)
        queuePersonal(db, row.userId, 'issue', row.id, row.revision + 1);
      audit(actor, row.id, row.resolved ? 'reopen' : 'resolve');
      return thread(actor, input.id);
    },
  );
  route('link', 'manageIssues', ['id', 'revision', 'key'], (actor, input) => {
    const row = lookup(actor, input.id);
    if (input.revision !== String(row.staffRevision)) throw stale();
    if (input.key && !candidates(row).some((h) => h.key === input.key))
      throw new ApiError(409, 'Choose a current hold for this album.');
    db.prepare('UPDATE music_issues SET holdKey=? WHERE id=?').run(
      input.key || null,
      row.id,
    );
    changed(row.id, true);
    audit(actor, row.id, 'link');
    return thread(actor, input.id);
  });
}
