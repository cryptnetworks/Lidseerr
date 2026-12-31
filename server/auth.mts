import { checkClaim, reservedUsername } from './provision.mts';
import type { setupRegistry } from './setup.mts';
import { argon2, randomBytes, timingSafeEqual } from 'node:crypto';
import { profile } from './profile.mts';
import { overrides, allowed } from './access.mts';
import { preferences } from './preferences.mts';
import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { digest, firstAdminPending, token, transaction } from './database.mts';

import { editMember, listMembers, weeklyLimit } from './member-policy.mts';
import type { Role } from '../shared/contracts.mts';
type Member = { id: number; username: string; role: Role; created: number };
const day = 86400000;
const idle = 1800000;
const life = 7 * day;
let pending = 0;
export class ApiError extends Error {
  statusCode: number;
  constructor(status: number, message: string) {
    super(message);
    this.statusCode = status;
  }
}
export function deny(): never {
  throw new ApiError(403, 'Access denied.');
}
export function body(
  req: FastifyRequest,
  ...keys: string[]
): Record<string, string> {
  const value = req.body as Record<string, unknown>;
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== keys.length ||
    keys.some((k) => !Object.hasOwn(value, k) || typeof value[k] !== 'string')
  )
    throw new ApiError(400, 'Unexpected fields.');
  return value as Record<string, string>;
}
async function derive(
  password: string,
  salt = randomBytes(16).toString('hex'),
) {
  if (pending >= 4) throw new ApiError(429, 'Please try again shortly.');
  pending++;
  try {
    const key = await new Promise<Buffer>((resolve, reject) =>
      argon2(
        'argon2id',
        {
          message: password,
          nonce: Buffer.from(salt, 'hex'),
          parallelism: 1,
          memory: 19456,
          passes: 2,
          tagLength: 32,
        },
        (err, result) => (err ? reject(err) : resolve(result)),
      ),
    );
    return salt + ':' + key.toString('hex');
  } finally {
    pending--;
  }
}
function validate(password: string) {
  if (password.length < 15 || password.length > 256)
    throw new ApiError(400, 'Use a password with 15–256 characters.');
}
export function hashPassword(password: string) {
  validate(password);
  return derive(password);
}
async function verify(password: string, stored?: string) {
  const valid = stored && /^[a-f0-9]{32}:[a-f0-9]{64}$/.test(stored);
  const candidate = await derive(
    password,
    valid ? stored.split(':')[0] : undefined,
  );
  if (!valid || !timingSafeEqual(Buffer.from(stored), Buffer.from(candidate)))
    throw new ApiError(401, 'Incorrect username or password.');
}

export function validateUsername(username: string) {
  if (!/^[a-zA-Z0-9_.-]{3,40}$/.test(username))
    throw new ApiError(
      400,
      'Use 3–40 letters, digits, dots, dashes or underscores.',
    );
}

function addAccount(
  db: DatabaseSync,
  username: string,
  stored: string,
  role: 'listener' | 'admin',
) {
  if (
    db.prepare('SELECT 1 FROM users WHERE username=?').get(username) ||
    reservedUsername(db, username)
  )
    throw new ApiError(409, 'Username already taken.');
  const result = db
    .prepare('INSERT INTO users(username,password,role) VALUES(?,?,?)')
    .run(username, stored, role);
  db.prepare("INSERT INTO events VALUES(?,?,?,'join','success')").run(
    String(result.lastInsertRowid),
    Date.now(),
    username,
  );
  return Number(result.lastInsertRowid);
}

// Both first-account entry points make the same atomic claim. Only the
// browser route issues a session, inside its enclosing transaction.
export function claimAdministrator(
  db: DatabaseSync,
  username: string,
  stored: string,
) {
  if (!db.isTransaction)
    throw Error('A first-account transaction is required.');
  const claimed = db
    .prepare(
      `UPDATE settings SET adminPending=0 WHERE id=1 AND adminPending=1
          AND NOT EXISTS (SELECT 1 FROM users)`,
    )
    .run();
  if (!claimed.changes)
    throw new ApiError(400, 'Setup is already complete. Reload to sign in.');
  return addAccount(db, username, stored, 'admin');
}

export function accounts(
  app: FastifyInstance,
  db: DatabaseSync,
  secure: boolean,
  setup?: ReturnType<typeof setupRegistry>,
) {
  const name = secure ? '__Host-lidseerr' : 'lidseerr-dev';
  const options = {
    path: '/',
    httpOnly: true,
    sameSite: 'lax' as const,
    secure,
  };
  const authLimit = {
    config: { rateLimit: { max: 12, timeWindow: '1 minute' } },
  };
  const loginLimit = app.createRateLimit({
    max: 6,
    timeWindow: '1 minute',
    // The login route validates this field before calling the in-memory limiter.
    keyGenerator: (req) =>
      'login:' + (req.body as { username: string }).username.toLowerCase(),
  });
  function event(user: string, action: string, key: string) {
    db.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(
      key,
      Date.now(),
      user,
      action,
      'success',
    );
  }
  function session(req: FastifyRequest) {
    const raw = req.cookies[name] ?? '';
    const now = Date.now();
    const found = db
      .prepare(
        `SELECT u.id,u.username,u.role,s.created FROM sessions s JOIN users u ON u.id=s.userId
 WHERE s.hash=? AND u.enabled=1 AND s.active>? AND s.created>?`,
      )
      .get(digest(raw), now - idle, now - life) as Member | undefined;
    return found;
  }
  function requireUser(
    req: FastifyRequest,
    level: 'user' | 'staff' | 'admin' | 'recent' = 'user',
  ) {
    const user = session(req);
    if (!user) throw new ApiError(401, 'Sign in again.');
    if (
      req.method !== 'GET' &&
      req.headers['x-csrf-token'] !== digest('csrf:' + req.cookies[name])
    )
      deny();
    if (level !== 'user' && user.role === 'listener') deny();
    if ((level === 'admin' || level === 'recent') && user.role !== 'admin')
      deny();
    if (level === 'recent' && Date.now() - user.created > 300000)
      throw new ApiError(403, 'Sign out and sign back in to manage access.');
    if (req.method !== 'GET' || req.headers['x-lidseerr-poll'] !== '1')
      db.prepare('UPDATE sessions SET active=? WHERE hash=?').run(
        Date.now(),
        digest(req.cookies[name]!),
      );
    return user;
  }
  function start(req: FastifyRequest, reply: FastifyReply, id: number) {
    const raw = token(),
      now = Date.now();
    db.prepare(
      'DELETE FROM sessions WHERE hash=? OR active<=? OR created<=?',
    ).run(digest(req.cookies[name] ?? ''), now - idle, now - life);
    db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(
      digest(raw),
      id,
      now,
      now,
    );
    reply.setCookie(name, raw, { ...options, maxAge: life / 1000 });
    return { ok: true };
  }
  // application() restricts HTTP to the exact configured IPv4 loopback
  // origin and checks Host and Origin before any account mutation.
  function directLocal(req: FastifyRequest) {
    return (
      !secure &&
      req.raw.socket.remoteAddress === '127.0.0.1' &&
      !Object.keys(req.headers).some((header) =>
        /^(?:forwarded$|x-forwarded(?:-|$)|x-real-ip$|via$|cf-connecting-ip$|true-client-ip$)/.test(
          header,
        ),
      )
    );
  }
  app.get('/api/v1/session', async (req) => {
    const user = session(req);
    const title = preferences(db).title;
    const branding = title && title !== 'Lidseerr' ? { title } : {};
    if (!user) {
      if (!firstAdminPending(db)) return { ...branding, setup: false };
      return directLocal(req)
        ? { ...branding, setup: true }
        : { ...branding, setup: false, localSetupRequired: true };
    }
    return {
      ...branding,
      profile: profile(db, user.id),
      user: {
        id: user.id,
        username: user.username,
        role: user.role,
        ...overrides(db, user),
      },
      csrf: digest('csrf:' + req.cookies[name]),
      ...(user.role === 'admin'
        ? {
            setupPending:
              db.prepare('SELECT setupComplete FROM settings WHERE id=1').get()
                ?.setupComplete !== 1,
          }
        : {}),
    };
  });
  app.post('/api/v1/signup', authLimit, async (req, reply) => {
    const firstAdmin = firstAdminPending(db);
    if (firstAdmin && !directLocal(req)) deny();
    const { code, username, password } = body(
      req,
      'username',
      'password',
      ...(firstAdmin ? [] : ['code']),
    );
    validateUsername(username);
    validate(password);
    const hash = firstAdmin ? null : digest(code.trim());
    const invalid = () => new ApiError(400, 'Invalid or expired code.');
    if (
      !firstAdmin &&
      !db
        .prepare(
          'SELECT 1 FROM invitations WHERE issuer IS NOT NULL AND hash=? AND expires>?',
        )
        .get(hash, Date.now())
    )
      throw invalid();
    const claim = hash
      ? await checkClaim(db, setup, hash, username)
      : undefined;
    const stored = await derive(password);
    return transaction(db, () => {
      if (firstAdmin)
        return start(req, reply, claimAdministrator(db, username, stored));
      const link = claim?.();
      if (
        !db
          .prepare(
            'DELETE FROM invitations WHERE issuer IS NOT NULL AND hash=? AND expires>?',
          )
          .run(hash, Date.now()).changes
      )
        throw invalid();
      const id = addAccount(db, username, stored, 'listener');
      link?.(id);
      return start(req, reply, id);
    });
  });
  app.post('/api/v1/login', authLimit, async (req, reply) => {
    const { username, password } = body(req, 'username', 'password');
    if (!/^[a-zA-Z0-9_.-]{3,40}$/.test(username) || password.length > 256)
      throw new ApiError(401, 'Incorrect username or password.');
    const limit = await loginLimit(req);
    if (!limit.isAllowed && limit.isExceeded)
      throw new ApiError(429, 'Too many attempts. Try again in a minute.');
    const account = db
      .prepare(
        `SELECT u.id,u.password,u.role,coalesce(p.revision,0) AS revision
          FROM users u LEFT JOIN member_policy p ON p.userId=u.id
          WHERE u.enabled=1 AND u.username=?`,
      )
      .get(username);
    await verify(password, account?.password as string | undefined);
    return transaction(db, () => {
      if (
        !account ||
        !db
          .prepare(
            `SELECT 1 FROM users u LEFT JOIN member_policy p ON p.userId=u.id
            WHERE u.id=? AND u.enabled=1 AND u.password=? AND u.role=? AND coalesce(p.revision,0)=?`,
          )
          .get(account.id, account.password, account.role, account.revision)
      )
        deny();
      return start(req, reply, Number(account.id));
    });
  });
  app.post('/api/v1/logout', async (req, reply) => {
    requireUser(req);
    db.prepare('DELETE FROM sessions WHERE hash=?').run(
      digest(req.cookies[name]!),
    );
    reply.clearCookie(name, options);
    return { ok: true };
  });
  app.post('/api/v1/password', authLimit, async (req, reply) => {
    const user = requireUser(req);
    const { current, password } = body(req, 'current', 'password');
    validate(password);
    const stored = db
      .prepare('SELECT password FROM users WHERE id=?')
      .get(user.id)!.password as string;
    await verify(current, stored);
    const updated = await derive(password);
    return transaction(db, () => {
      if (requireUser(req).id !== user.id) deny();
      db.prepare('UPDATE users SET password=? WHERE id=?').run(
        updated,
        user.id,
      );
      db.prepare('DELETE FROM sessions WHERE userId=?').run(user.id);
      event(user.username, 'password-change', String(user.id));
      return start(req, reply, user.id);
    });
  });
  app.get('/api/v1/access', async (req) => {
    requireUser(req, 'admin');
    return {
      limit: weeklyLimit(db),
      members: listMembers(db),
      invites: db
        .prepare(
          'SELECT i.id,i.expires,p.username,p.source FROM invitations i LEFT JOIN provision_claims p ON p.invitation=i.id WHERE i.issuer IS NOT NULL AND i.expires>?',
        )
        .all(Date.now())
        .map(({ id, expires, username, source }) =>
          username ? { id, expires, username, source } : { id, expires },
        ),
    };
  });
  app.post('/api/v1/member/create', authLimit, async (req) => {
    const actor = requireUser(req, 'recent');
    const { username, password } = body(req, 'username', 'password');
    validateUsername(username);
    validate(password);
    const stored = await derive(password);
    return transaction(db, () => {
      if (requireUser(req, 'recent').id !== actor.id) deny();
      const id = addAccount(db, username, stored, 'listener');
      event(actor.username, 'member-created', 'user:' + id);
      return { ok: true };
    });
  });
  app.post('/api/v1/invite', async (req) => {
    const active = session(req);
    if (active && !allowed(db, active, 'accounts')) deny();
    if (active && Date.now() - active.created > 300000)
      throw new ApiError(403, 'Sign out and sign back in to manage access.');
    const user = requireUser(req);
    body(req);
    const code = token();
    transaction(db, () => {
      db.prepare('DELETE FROM invitations WHERE expires<=?').run(Date.now());
      const id = db
        .prepare('INSERT INTO invitations(hash,expires,issuer) VALUES(?,?,?)')
        .run(digest(code), Date.now() + day, user.id).lastInsertRowid;
      event(user.username, 'invite', String(id));
    });
    return { code };
  });
  app.post('/api/v1/revoke', async (req) => {
    const user = requireUser(req, 'recent'),
      { id } = body(req, 'id');
    if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) deny();
    transaction(db, () => {
      if (
        !db
          .prepare('DELETE FROM invitations WHERE issuer IS NOT NULL AND id=?')
          .run(id).changes
      )
        throw new ApiError(404, 'Invitation unavailable.');
      event(user.username, 'revoke', id);
    });
    return { ok: true };
  });
  for (const mode of ['access', 'policy'] as const) {
    const route =
      mode === 'access' ? '/api/v1/member' : '/api/v1/member/policy';
    app.post(route, async (req) =>
      transaction(db, () => {
        const actor = requireUser(req, 'recent');
        const fields =
          mode === 'access' ? [] : ['automatic', 'limit', 'revision'];
        editMember(
          db,
          actor,
          mode,
          body(req, 'id', 'role', 'enabled', ...fields),
        );
        return { ok: true };
      }),
    );
  }
  return requireUser;
}
