import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { User } from '../shared/contracts.mts';
import {
  personalEvents,
  type Personal,
  type MemberEvent,
} from '../shared/member-mail.mts';
import { ApiError, body, deny, hashPassword } from './auth.mts';
import { allowed } from './access.mts';
import { digest, token, transaction } from './database.mts';
import { mailbox, type ChannelDNS } from './channel-adapters.mts';
import { savePrivate, removePrivate } from './connection-store.mts';
import { pushKeys, validatePush } from './push.mts';
import {
  cancelPending,
  mailPurpose,
  pushPurpose,
  memberDelivery,
  type Senders,
} from './member-delivery.mts';

type Actor = User & { created: number };
type Authorize = (req: FastifyRequest, level?: 'admin' | 'recent') => Actor;
const path = '/api/v1/member-mail';
const limited = { config: { rateLimit: { max: 6, timeWindow: 60000 } } };
const invalid = () => new ApiError(400, 'Invalid or expired code.');
const disabled = () => new ApiError(409, 'Account email is unavailable.');
const failed = () =>
  new ApiError(503, 'Delivery could not be confirmed. Try again later.');
const stale = () =>
  new ApiError(409, 'Settings changed. Refresh and try again.');

function address(raw: string) {
  const value = raw.trim();
  try {
    mailbox(value);
  } catch {
    throw new ApiError(400, 'Enter a single valid email address.');
  }
  const [local, domain] = value.split('@');
  return local + '@' + domain.toLowerCase();
}

function flag(value: string) {
  if (value !== '0' && value !== '1')
    throw new ApiError(400, 'Choose a valid setting.');
  return Number(value);
}

function eventList(raw: string): MemberEvent[] {
  try {
    const values = JSON.parse(raw);
    if (
      Array.isArray(values) &&
      values.every(
        (v) => typeof v === 'string' && Object.hasOwn(personalEvents, v),
      ) &&
      new Set(values).size === values.length
    )
      return values;
  } catch {
    /* Never include input in an error. */
  }
  throw new ApiError(400, 'Choose valid events.');
}

export function registerMemberMail(
  app: FastifyInstance,
  db: DatabaseSync,
  authorize: Authorize,
  dir: string | undefined,
  origin: string,
  dns?: ChannelDNS,
  options: Senders = {},
) {
  const { config, ready, destination, send, tick } = memberDelivery(
    app,
    db,
    dir,
    origin,
    dns,
    options,
  );
  const audit = (user: User, action: string) =>
    db
      .prepare("INSERT INTO events VALUES(?,?,?,?,'success')")
      .run('user:' + user.id, Date.now(), user.username, action);
  const recent = (req: FastifyRequest) => {
    const user = authorize(req);
    if (Date.now() - user.created > 300000)
      throw new ApiError(
        403,
        'Sign out and sign back in before changing contact details.',
      );
    return user;
  };
  const mailboxFor = (id: number) =>
    db.prepare('SELECT * FROM member_mailboxes WHERE userId=?').get(id);
  function profile(id: number): Personal {
    const saved = mailboxFor(id);
    const pref = db
      .prepare('SELECT * FROM member_preferences WHERE userId=?')
      .get(id);
    const devices = db
      .prepare(
        'SELECT id,name,active FROM member_devices WHERE userId=? ORDER BY id DESC',
      )
      .all(id);
    const history = db
      .prepare(
        `SELECT id,event,CASE WHEN device=0 THEN 'Email' ELSE 'Push' END AS channel,state,created AS time,attempts FROM member_delivery WHERE userId=? ORDER BY id DESC LIMIT 50`,
      )
      .all(id) as Personal['history'];
    return {
      revision: Number(pref?.revision ?? 0),
      available: config().enabled,
      push: ready,
      verified: !!saved,
      recovery: !!saved?.recovery,
      pending: !!db
        .prepare(
          "SELECT 1 FROM member_challenges WHERE userId=? AND purpose='verify' AND expires>?",
        )
        .get(id, Date.now()),
      email: !!pref?.email,
      details: !!pref?.details,
      events: pref ? JSON.parse(String(pref.events)) : [],
      devices: devices.map((d) => ({
        id: Number(d.id),
        name: String(d.name),
        active: !!d.active,
      })),
      history,
    };
  }
  app.get(path, async (req) => profile(authorize(req).id));
  app.get(path + '/available', async () => {
    const { enabled, help } = config();
    return { enabled, help: enabled ? help : '' };
  });
  app.get(path + '/settings', async (req) => {
    authorize(req, 'admin');
    return config();
  });
  app.post(path + '/settings', limited, async (req) =>
    transaction(db, () => {
      const actor = authorize(req, 'recent');
      const { enabled, revision, help } = body(
        req,
        'enabled',
        'revision',
        'help',
      );
      if (revision !== String(config().revision)) throw stale();
      if (flag(enabled) && !config().available) throw disabled();
      if (help) {
        try {
          const url = new URL(help);
          if (
            url.href !== help ||
            help.length > 300 ||
            !/^https:\/\/[a-z0-9.-]+\.[a-z]{2,63}\/[\w./-]*$/.test(help)
          )
            throw Error();
        } catch {
          throw new ApiError(
            400,
            'Use a full HTTPS help page URL without parameters.',
          );
        }
      }
      db.prepare(
        'UPDATE member_mail_config SET enabled=?,help=?,revision=revision+1',
      ).run(Number(enabled), help);
      db.exec(
        'DELETE FROM member_challenges;' + cancelPending + ' AND device=0',
      );
      audit(
        actor,
        enabled === '1' ? 'account-mail-enabled' : 'account-mail-disabled',
      );
      return config();
    }),
  );

  function clearMail(id: number) {
    db.prepare('DELETE FROM member_challenges WHERE userId=?').run(id);
    db.prepare(
      'UPDATE member_preferences SET email=0,revision=revision+1 WHERE userId=?',
    ).run(id);
    db.prepare(cancelPending + ' AND device=0 AND userId=?').run(id);
  }
  async function challenge(
    actor: User,
    purpose: 'verify' | 'reset',
    email: string,
    valid: () => boolean,
  ) {
    if (!config().enabled) throw disabled();
    const now = Date.now();
    if (
      db
        .prepare(
          'SELECT 1 FROM member_challenges WHERE userId=? AND purpose=? AND created>?',
        )
        .get(actor.id, purpose, now - 60000)
    )
      throw new ApiError(429, 'Wait one minute before asking for a new code.');
    const code = token(),
      hash = digest(code);
    db.prepare(
      'INSERT OR REPLACE INTO member_challenges VALUES(?,?,?,?,?,?)',
    ).run(actor.id, purpose, digest(email), hash, now, now + 900000);
    const text =
      purpose === 'verify'
        ? 'Enter this code in your Lidseerr account at ' +
          origin +
          ' within 15 minutes to verify your email.\n\n' +
          code
        : 'Reset your Lidseerr password within 15 minutes using this single-use link. If you did not request this, ignore this message.\n\n' +
          origin +
          '/#recover/' +
          code;
    try {
      await send(
        email,
        text,
        () =>
          valid() &&
          !!db
            .prepare(
              'SELECT 1 FROM member_challenges WHERE userId=? AND codeHash=? AND expires>?',
            )
            .get(actor.id, hash, Date.now()),
      );
    } catch {
      db.prepare('DELETE FROM member_challenges WHERE codeHash=?').run(hash);
      throw failed();
    }
  }
  app.post(path + '/verify', limited, async (req) => {
    const user = recent(req),
      email = address(body(req, 'email').email);
    await challenge(user, 'verify', email, () => recent(req).id === user.id);
    return profile(user.id);
  });
  app.post(path + '/confirm', limited, async (req) => {
    const user = recent(req);
    const { email, code } = body(req, 'email', 'code');
    const to = address(email),
      hash = digest(to);
    if (!dir || !config().enabled) throw disabled();
    let saved: ReturnType<typeof savePrivate> | undefined;
    try {
      transaction(db, () => {
        if (
          !db
            .prepare(
              "DELETE FROM member_challenges WHERE userId=? AND purpose='verify' AND addressHash=? AND codeHash=? AND expires>?",
            )
            .run(user.id, hash, digest(code.trim()), Date.now()).changes
        )
          throw invalid();
        if (
          db
            .prepare(
              'SELECT 1 FROM member_mailboxes WHERE addressHash=? AND userId<>?',
            )
            .get(hash, user.id)
        )
          throw new ApiError(409, 'This mailbox cannot be linked.');
        const previous = mailboxFor(user.id)?.credential as string | undefined;
        saved = savePrivate(dir, mailPurpose(user.id), to, previous);
        clearMail(user.id);
        db.prepare(
          'INSERT OR REPLACE INTO member_mailboxes(userId,addressHash,credential) VALUES(?,?,?)',
        ).run(user.id, hash, saved.credential);
        audit(user, 'mail-verified');
      });
    } catch (error) {
      saved?.rollback();
      throw error;
    }
    saved?.committed();
    return profile(user.id);
  });
  app.post(path + '/remove', limited, async (req) => {
    const user = recent(req);
    body(req);
    const saved = mailboxFor(user.id);
    const cleanup =
      saved && dir
        ? removePrivate(dir, mailPurpose(user.id), String(saved.credential))
        : undefined;
    transaction(db, () => {
      clearMail(user.id);
      db.prepare('DELETE FROM member_mailboxes WHERE userId=?').run(user.id);
      audit(user, 'mail-removed');
    });
    cleanup?.();
    return profile(user.id);
  });
  app.post(path + '/recovery', limited, async (req) =>
    transaction(db, () => {
      const user = recent(req);
      const enabled = flag(body(req, 'enabled').enabled);
      if (user.role === 'admin' || !mailboxFor(user.id)) deny();
      if (enabled && !config().enabled) throw disabled();
      db.prepare('UPDATE member_mailboxes SET recovery=? WHERE userId=?').run(
        enabled,
        user.id,
      );
      db.prepare(
        "DELETE FROM member_challenges WHERE userId=? AND purpose='reset'",
      ).run(user.id);
      audit(user, enabled ? 'recovery-enabled' : 'recovery-disabled');
      return profile(user.id);
    }),
  );

  // Public recovery does not perform a user lookup or an SMTP round trip
  // on the request path. Always send to the verified file, never the input.
  const deliveries = new Set<Promise<void>>();
  async function forgot(raw: string) {
    const hash = digest(address(raw));
    if (!config().enabled) return;
    const eligible = () =>
      db
        .prepare(
          `SELECT u.id,u.username,u.role FROM users u JOIN member_mailboxes m ON m.userId=u.id WHERE m.addressHash=? AND m.recovery=1 AND u.enabled=1 AND u.role<>'admin'`,
        )
        .get(hash) as User | undefined;
    const user = eligible();
    if (user)
      await challenge(
        user,
        'reset',
        destination(user.id),
        () => eligible()?.id === user.id,
      );
  }
  const drain = async () => {
    await Promise.all(deliveries);
  };
  app.addHook('preClose', drain);
  app.post(path + '/forgot', limited, async (req) => {
    const { email } = body(req, 'email');
    if (deliveries.size < 4) {
      const task = new Promise<void>((resolve) => setImmediate(resolve))
        .then(() => forgot(email))
        .catch(() => {})
        .finally(() => deliveries.delete(task));
      deliveries.add(task);
    }
    return { ok: true };
  });
  app.post(path + '/reset', limited, async (req) => {
    const { code, password } = body(req, 'code', 'password');
    const lookup = () =>
      db
        .prepare(
          `SELECT u.id,u.username,u.role FROM member_challenges c JOIN users u ON c.userId=u.id JOIN member_mailboxes m ON m.userId=u.id
   WHERE c.codeHash=? AND c.purpose='reset' AND c.expires>? AND c.addressHash=m.addressHash
     AND m.recovery=1 AND u.enabled=1 AND u.role<>'admin'`,
        )
        .get(digest(code.trim()), Date.now()) as User | undefined;
    if (!config().enabled || !lookup()) throw invalid();
    const stored = await hashPassword(password);
    return transaction(db, () => {
      const user = lookup();
      if (!user || !config().enabled) throw invalid();
      db.prepare('UPDATE users SET password=? WHERE id=?').run(stored, user.id);
      db.prepare('DELETE FROM sessions WHERE userId=?').run(user.id);
      db.prepare('DELETE FROM invitations WHERE issuer=?').run(user.id);
      audit(user, 'password-reset');
      return { ok: true };
    });
  });
  app.post(path + '/invite', limited, async (req) => {
    const actor = recent(req);
    if (!allowed(db, actor, 'accounts')) deny();
    const email = address(body(req, 'email').email);
    if (!config().enabled) throw disabled();
    const code = token(),
      hash = digest(code);
    const id = db
      .prepare('INSERT INTO invitations(hash,expires,issuer) VALUES(?,?,?)')
      .run(hash, Date.now() + 86400000, actor.id).lastInsertRowid;
    try {
      await send(
        email,
        'You have been invited to Lidseerr. Select “Use an invitation” at ' +
          origin +
          ' and enter the following one-time code within 24 hours.\n\n' +
          code,
        () =>
          recent(req).id === actor.id &&
          allowed(db, actor, 'accounts') &&
          !!db
            .prepare('SELECT 1 FROM invitations WHERE id=? AND hash=?')
            .get(id, hash),
      );
      audit(actor, 'invite-delivered');
    } catch {
      db.prepare('DELETE FROM invitations WHERE hash=?').run(hash);
      throw failed();
    }
    return { ok: true };
  });

  app.post(path + '/preferences', async (req) =>
    transaction(db, () => {
      const user = authorize(req);
      const { revision, events, email, details } = body(
        req,
        'revision',
        'events',
        'email',
        'details',
      );
      const previous = profile(user.id);
      if (revision !== String(previous.revision)) throw stale();
      if (flag(email) && (!previous.verified || !previous.available))
        throw disabled();
      if (
        (email === '1' && !previous.email) ||
        (details === '1' && !previous.details)
      )
        recent(req);
      db.prepare(
        `INSERT INTO member_preferences(userId,revision,email,events,details) VALUES(?,1,?,?,?)
    ON CONFLICT(userId) DO UPDATE SET revision=revision+1,email=excluded.email,events=excluded.events,details=excluded.details`,
      ).run(
        user.id,
        Number(email),
        JSON.stringify(eventList(events)),
        flag(details),
      );
      db.prepare(cancelPending + ' AND userId=?').run(user.id);
      audit(user, 'personal-alerts');
      return profile(user.id);
    }),
  );
  app.post(path + '/key', limited, async (req) => {
    recent(req);
    body(req);
    if (!dir || !ready) deny();
    return { publicKey: pushKeys(db, dir, true)!.publicKey };
  });
  app.post(path + '/subscribe', limited, async (req) => {
    const user = recent(req);
    const { name, endpoint, p256dh, auth, publicKey } = body(
      req,
      'name',
      'endpoint',
      'p256dh',
      'auth',
      'publicKey',
    );
    if (
      !dir ||
      !ready ||
      !publicKey ||
      pushKeys(db, dir)?.publicKey !== publicKey
    )
      throw stale();
    const sub = { endpoint, keys: { p256dh, auth } };
    validatePush(sub);
    if (!/^[\p{L}\p{N} _.-]{1,36}$/u.test(name) || !name.trim())
      throw new ApiError(400, 'Enter a short device name.');
    const hash = digest(endpoint);
    const previous = db
      .prepare('SELECT * FROM member_devices WHERE endpointHash=?')
      .get(hash);
    if (previous && previous.userId !== user.id)
      throw new ApiError(409, 'This browser subscription is unavailable.');
    if (!previous && profile(user.id).devices.length >= 5)
      throw new ApiError(409, 'Remove a device before adding another.');
    const saved = savePrivate(
      dir,
      pushPurpose(user.id, hash),
      JSON.stringify(sub),
      previous?.credential as string | undefined,
    );
    try {
      transaction(db, () => {
        if (previous)
          db.prepare(cancelPending + ' AND device=?').run(previous.id);
        db.prepare(
          'INSERT OR REPLACE INTO member_devices(userId,name,endpointHash,credential,active) VALUES(?,?,?,?,1)',
        ).run(user.id, name.trim(), hash, saved.credential);
        audit(user, 'device-added');
      });
    } catch (err) {
      saved.rollback();
      throw err;
    }
    saved.committed();
    return profile(user.id);
  });
  app.post(path + '/unsubscribe', limited, async (req) => {
    const user = authorize(req);
    const { id } = body(req, 'id');
    const row = db
      .prepare('SELECT * FROM member_devices WHERE userId=? AND id=?')
      .get(user.id, id);
    if (!dir || !row || String(row.id) !== id) deny();
    const cleanup = removePrivate(
      dir,
      pushPurpose(user.id, String(row.endpointHash)),
      String(row.credential),
    );
    transaction(db, () => {
      db.prepare(cancelPending + ' AND device=?').run(row.id);
      db.prepare('DELETE FROM member_devices WHERE id=?').run(row.id);
      audit(user, 'device-removed');
    });
    cleanup();
    return profile(user.id);
  });
  app.post(path + '/test', limited, async (req) =>
    transaction(db, () => {
      const user = recent(req);
      const { id } = body(req, 'id');
      const active =
        id === '0'
          ? config().enabled && mailboxFor(user.id)
          : profile(user.id).devices.some(
              (d) => String(d.id) === id && d.active,
            );
      if (!active || !ready) deny();
      const now = Date.now();
      if (
        db
          .prepare(
            "SELECT 1 FROM member_delivery WHERE userId=? AND device=? AND event='test' AND created>?",
          )
          .get(user.id, id, now - 30000)
      )
        throw new ApiError(429, 'Wait 30 seconds before another test.');
      db.prepare(
        "INSERT INTO member_delivery(userId,device,event,source,episode,state,attempts,created,due) VALUES(?,?,'test',?,0,'queued',0,?,?)",
      ).run(user.id, id, now, now, now);
      return profile(user.id);
    }),
  );
  return { tick, drain };
}
