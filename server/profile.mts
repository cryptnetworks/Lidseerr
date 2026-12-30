import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { User } from '../shared/contracts.mts';
import {
  avatars,
  languages,
  rows,
  type Profile,
  type Layout,
  type Row,
} from '../shared/profile.mts';
import { ApiError, body, deny } from './auth.mts';
import { editMember } from './member-policy.mts';
import { allowed } from './access.mts';
import { transaction } from './database.mts';
import { checkQuota } from './request-extensions.mts';

export function createProfiles(db: DatabaseSync) {
  db.exec(`CREATE TABLE profiles(userId INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, display TEXT NOT NULL, avatar TEXT NOT NULL, language TEXT NOT NULL,zone TEXT NOT NULL,revision INTEGER NOT NULL) STRICT;
 CREATE TABLE layouts(userId INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,config TEXT NOT NULL,revision INTEGER NOT NULL) STRICT;
 CREATE TABLE transfers(
   id INTEGER PRIMARY KEY,requestId INTEGER NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
   sender INTEGER NOT NULL REFERENCES users(id),recipient INTEGER NOT NULL REFERENCES users(id),
   actor INTEGER NOT NULL REFERENCES users(id),transferred INTEGER NOT NULL,
   CHECK(sender<>recipient)
 ) STRICT;
 CREATE INDEX transfers_by_request ON transfers(requestId,id);
 CREATE INDEX transfers_by_recipient ON transfers(recipient,transferred);
 CREATE INDEX transfers_by_sender ON transfers(sender,requestId);`);
}
export function profile(db: DatabaseSync, id: number) {
  return db
    .prepare(
      'SELECT display,avatar,language,zone,revision FROM profiles WHERE userId=?',
    )
    .get(id) as Profile | undefined;
}
function overview(db: DatabaseSync, id: number) {
  return {
    profile: profile(db, id) ?? {
      revision: 0,
      display: '',
      avatar: 'violet',
      language: 'en',
      zone: '',
    },
    ...db
      .prepare(
        `SELECT count(*) AS requested, count(*) FILTER(WHERE processing='finished') AS available,
 (SELECT count(*) FROM watchlist WHERE userId=@id) AS saved,
 (SELECT count(*) FROM followers WHERE userId=@id) AS following,
 (SELECT count(*) FROM music_issues WHERE userId=@id AND resolved=0) AS open FROM requests WHERE owner=@id`,
      )
      .get({ id }),
  };
}
function layout(db: DatabaseSync, id: number): Layout {
  const row = db
    .prepare('SELECT config,revision FROM layouts WHERE userId=?')
    .get(id);
  return row
    ? { ...JSON.parse(String(row.config)), revision: row.revision }
    : {
        order: Object.keys(rows) as Row[],
        hidden: [],
        searches: [],
        revision: 0,
      };
}
function invalid(): never {
  throw new ApiError(400, 'Check your selections and try again.');
}
function conflict(): never {
  throw new ApiError(409, 'Settings changed. Refresh before editing.');
}
export function registerProfiles(
  app: FastifyInstance,
  db: DatabaseSync,
  auth: (req: FastifyRequest, level?: 'recent') => User & { created: number },
) {
  app.get('/api/v1/profile', async (req) => overview(db, auth(req).id));
  app.post('/api/v1/profile', async (req) =>
    transaction(db, () => {
      const user = auth(req);
      const { display, language, avatar, zone, revision } = body(
        req,
        'display',
        'language',
        'avatar',
        'zone',
        'revision',
      );
      if (
        !Object.hasOwn(avatars, avatar) ||
        !Object.hasOwn(languages, language) ||
        zone.length > 70 ||
        display.length > 48 ||
        /[\p{C}\p{Zl}\p{Zp}<>]/u.test(display) ||
        (zone &&
          !Intl.supportedValuesOf('timeZone').includes(zone) &&
          zone !== 'UTC')
      )
        invalid();
      if (String(profile(db, user.id)?.revision ?? 0) !== revision) conflict();
      db.prepare(
        'INSERT INTO profiles VALUES(?,?,?,?,?,1) ON CONFLICT(userId) DO UPDATE SET display=excluded.display,avatar=excluded.avatar,language=excluded.language,zone=excluded.zone,revision=revision+1',
      ).run(user.id, display.trim(), avatar, language, zone);
      return overview(db, user.id);
    }),
  );
  app.get('/api/v1/layout', async (req) => layout(db, auth(req).id));
  app.post('/api/v1/layout', async (req) =>
    transaction(db, () => {
      const { id } = auth(req);
      const { config, revision } = body(req, 'config', 'revision');
      if (String(layout(db, id).revision) !== revision) conflict();
      let data: Layout;
      try {
        data = JSON.parse(config);
      } catch {
        invalid();
      }
      const keys = Object.keys(rows);
      if (
        !data ||
        ![data.order, data.hidden, data.searches].every(
          (a) => Array.isArray(a) && new Set(a).size === a.length,
        ) ||
        data.order.length !== keys.length ||
        [...data.order, ...data.hidden].some(
          (k) => typeof k !== 'string' || !keys.includes(k),
        ) ||
        data.searches.length > 10 ||
        data.searches.some(
          (s) =>
            typeof s !== 'string' ||
            s.length > 80 ||
            s !== s.trim() ||
            !s ||
            /[\p{C}\p{Zl}\p{Zp}<>]/u.test(s),
        )
      )
        invalid();
      const { order, hidden, searches } = data;
      db.prepare(
        'INSERT INTO layouts VALUES(?,?,1) ON CONFLICT(userId) DO UPDATE SET config=excluded.config,revision=revision+1',
      ).run(id, JSON.stringify({ order, hidden, searches }));
      return layout(db, id);
    }),
  );
  app.post('/api/v1/member/bulk', async (req) =>
    transaction(db, () => {
      const actor = auth(req, 'recent');
      const { members, action } = body(req, 'members', 'action');
      if (!['disable', 'enable', 'listener', 'moderator'].includes(action))
        invalid();
      const targets = members.split(',');
      if (targets.length > 50 || new Set(targets).size !== targets.length)
        invalid();
      for (const input of targets) {
        if (!/^[1-9]\d*:\d+$/.test(input)) invalid();
        const [id, revision] = input.split(':');
        const row = db
          .prepare(
            'SELECT u.role,u.enabled,coalesce(p.revision,0) AS revision FROM users u LEFT JOIN member_policy p ON u.id=p.userId WHERE u.id=?',
          )
          .get(id);
        if (
          !row ||
          row.role === 'admin' ||
          String(row.revision) !== revision ||
          (!row.enabled && action !== 'enable')
        )
          conflict();
        editMember(db, actor, 'access', {
          id,
          role: ['listener', 'moderator'].includes(action)
            ? action
            : String(row.role),
          enabled: action === 'disable' ? '0' : '1',
        });
      }
      return { ok: true };
    }),
  );
  app.post('/api/v1/member/transfer', async (req) =>
    transaction(db, () => {
      const actor = auth(req, 'recent');
      const { from, to } = body(req, 'from', 'to');
      if (
        ![from, to].every(
          (id) => /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id)),
        )
      )
        invalid();
      const target = db
        .prepare('SELECT id,role,username FROM users WHERE enabled=1 AND id=?')
        .get(to) as User | undefined;
      if (
        !target ||
        !allowed(db, target, 'request') ||
        !db.prepare('SELECT 1 FROM users WHERE enabled=0 AND id=?').get(from)
      )
        deny();
      const pending = db
        .prepare(
          "SELECT r.id,c.type FROM requests r JOIN request_context c ON r.id=c.requestId WHERE owner=? AND decision='pending'",
        )
        .all(from);
      if (!pending.length)
        throw new ApiError(409, 'No pending requests to transfer.');
      const now = Date.now();
      for (const row of pending) {
        // The recipient may previously have owned this same request. Count
        // it once and renew its charge at acceptance, preserving both dates.
        checkQuota(db, target, String(row.type), Number(row.id));
        db.prepare(
          'INSERT INTO transfers(requestId,sender,recipient,actor,transferred) VALUES(?,?,?,?,?)',
        ).run(row.id, from, to, actor.id, now);
        db.prepare('UPDATE requests SET owner=? WHERE id=?').run(to, row.id);
        db.prepare('DELETE FROM followers WHERE userId=? AND requestId=?').run(
          to,
          row.id,
        );
        db.prepare(
          "INSERT INTO request_history(requestId,time,action) VALUES(?,?,'transferred')",
        ).run(row.id, now);
        db.prepare(
          "INSERT INTO events VALUES(?,?,?,'request-transfer','success')",
        ).run('request:' + row.id, now, actor.username);
      }
      return { ok: true };
    }),
  );
  app.post('/api/v1/branding', async (req) =>
    transaction(db, () => {
      const actor = auth(req);
      if (
        !allowed(db, actor, 'settings') ||
        Date.now() - actor.created > 300000
      )
        deny();
      const { title, previous } = body(req, 'title', 'previous');
      if (!/^[\p{L}\p{N} ._-]{1,40}$/u.test(title) || !title.trim()) invalid();
      if (
        !db
          .prepare(
            'UPDATE preferences SET title=?,revision=revision+1 WHERE title=?',
          )
          .run(title.trim(), previous).changes
      )
        conflict();
      db.prepare(
        "INSERT INTO events VALUES('setup',?,?,'preferences','success')",
      ).run(Date.now(), actor.username);
      return { ok: true };
    }),
  );
}
