import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  can,
  permissions,
  type Permission,
  type Overrides,
} from '../shared/access.mts';
import type { User, Role } from '../shared/contracts.mts';
import { ApiError, deny, body } from './auth.mts';
import { transaction } from './database.mts';
import { revokeLostAccess } from './member-policy.mts';
export function createAccess(db: DatabaseSync) {
  db.exec(`CREATE TABLE permission_rules(subject TEXT NOT NULL,permission TEXT NOT NULL,enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),PRIMARY KEY(subject,permission)) STRICT;
 CREATE TABLE access_revision(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL) STRICT;
 INSERT INTO access_revision VALUES(1,0);
 CREATE TRIGGER revoke_rules AFTER UPDATE OF role,enabled ON users WHEN NEW.role<>OLD.role OR NEW.enabled=0 BEGIN
 DELETE FROM permission_rules WHERE subject=CAST(NEW.id AS TEXT);
 UPDATE access_revision SET revision=revision+1;
 END;
 CREATE TRIGGER remove_rules AFTER DELETE ON users BEGIN DELETE FROM permission_rules WHERE subject=CAST(OLD.id AS TEXT); END;`);
}
export function overrides(
  db: DatabaseSync,
  user: Pick<User, 'id' | 'role'>,
): Overrides {
  if (user.role === 'admin') return {};
  const values = new Map<Permission, boolean>();
  for (const r of db
    .prepare(
      'SELECT permission,enabled FROM permission_rules WHERE subject IN (?,?) ORDER BY subject=?',
    )
    .all(user.role, String(user.id), String(user.id)))
    values.set(r.permission as Permission, !!r.enabled);
  const result: Overrides = {};
  for (const [name, on] of values)
    (result[on ? 'grants' : 'denials'] ??= []).push(name);
  return result;
}
export function allowed(
  db: DatabaseSync,
  user: Pick<User, 'id' | 'role'>,
  permission: Permission,
) {
  const actual = db
    .prepare('SELECT id,role,enabled FROM users WHERE id=?')
    .get(user.id) as (User & { enabled: number }) | undefined;
  return (
    !!actual?.enabled &&
    actual.role === user.role &&
    can({ role: actual.role, ...overrides(db, actual) }, permission)
  );
}
function snapshot(db: DatabaseSync) {
  return {
    revision: db.prepare('SELECT revision FROM access_revision').get()!
      .revision,
    rules: db
      .prepare('SELECT subject,permission,enabled FROM permission_rules')
      .all(),
  };
}
export function registerAccess(
  app: FastifyInstance,
  db: DatabaseSync,
  requireUser: (req: FastifyRequest, level?: 'recent' | 'admin') => User,
) {
  app.get('/api/v1/permissions', async (req) => {
    requireUser(req, 'admin');
    return snapshot(db);
  });
  app.post('/api/v1/permissions', async (req) =>
    transaction(db, () => {
      const actor = requireUser(req, 'recent');
      const { subject, grants, denials, revision } = body(
        req,
        'subject',
        'grants',
        'denials',
        'revision',
      );
      if (String(snapshot(db).revision) !== revision)
        throw new ApiError(409, 'Access changed. Refresh and try again.');
      const preset = ['moderator', 'listener'].includes(subject);
      if (
        !preset &&
        (!/^[1-9]\d*$/.test(subject) || !Number.isSafeInteger(Number(subject)))
      )
        deny();
      const targets = db
        .prepare(
          "SELECT id,role FROM users WHERE enabled=1 AND role<>'admin' AND " +
            (preset ? 'role=?' : 'id=?'),
        )
        .all(subject) as { id: number; role: Role }[];
      if (!preset && !targets.length) deny();
      const before = targets.map((t) => ({ ...t, ...overrides(db, t) }));
      db.prepare('DELETE FROM permission_rules WHERE subject=?').run(subject);
      const seen = new Set<string>();
      for (const [value, enabled] of [
        [grants, 1],
        [denials, 0],
      ] as const) {
        if (!value) continue;
        for (const name of value.split(',')) {
          if (seen.has(name) || !Object.hasOwn(permissions, name)) deny();
          seen.add(name);
          db.prepare('INSERT INTO permission_rules VALUES(?,?,?)').run(
            subject,
            name,
            enabled,
          );
        }
      }
      db.exec('UPDATE access_revision SET revision=revision+1');
      for (const old of before) {
        const next = { id: old.id, role: old.role, ...overrides(db, old) };
        revokeLostAccess(db, actor, old, next);
        db.prepare('DELETE FROM sessions WHERE userId=?').run(old.id);
      }
      db.prepare(
        "INSERT INTO events VALUES(?,?,?,'permissions','success')",
      ).run('user:' + subject, Date.now(), actor.username);
      return snapshot(db);
    }),
  );
}
