import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance } from 'fastify';
import { sendNotification, type PushSubscription } from 'web-push';
import type { User } from '../shared/contracts.mts';
import type { MemberEvent, MailConfig } from '../shared/member-mail.mts';
import { allowed } from './access.mts';
import { digest, transaction } from './database.mts';
import { loadPrivate } from './connection-store.mts';
import {
  sendAccountMail,
  RateLimited,
  type ChannelDNS,
} from './channel-adapters.mts';
import { pushKeys, validatePush } from './push.mts';
import { isBlocked } from './list-policy.mts';

export type Senders = {
  sendMail?: typeof sendAccountMail;
  sendPush?: typeof sendNotification;
  manual?: boolean;
};
type Event = MemberEvent | 'test';
type Job = {
  id: number;
  userId: number;
  device: number;
  event: Event;
  source: number;
  episode: number;
  attempts: number;
};

export const mailPurpose = (id: number) => 'member-mail:' + id;
export const pushPurpose = (id: number, hash: string) =>
  'member-push:' + id + ':' + hash;
export const cancelPending = `UPDATE member_delivery SET state=CASE WHEN state='sending' THEN 'uncertain' ELSE 'cancelled' END WHERE state IN ('queued','sending')`;

const messages: Record<Event | 'generic', [string, string, string]> = {
  generic: [
    'You have a new update in Lidseerr.',
    'Tienes una novedad en Lidseerr.',
    'لديك تحديث في Lidseerr.',
  ],
  test: [
    'Your Lidseerr notifications work.',
    'Las notificaciones de Lidseerr funcionan.',
    'إشعارات Lidseerr تعمل.',
  ],
  approved: [
    'Your request was approved.',
    'Tu solicitud fue aprobada.',
    'تمت الموافقة على طلبك.',
  ],
  declined: [
    'Your request was declined.',
    'Tu solicitud fue rechazada.',
    'تم رفض طلبك.',
  ],
  hold: [
    'An import needs attention.',
    'Una importación necesita atención.',
    'تحتاج عملية استيراد إلى المراجعة.',
  ],
  finished: [
    'An album was imported.',
    'Se importó un álbum.',
    'تم استيراد ألبوم.',
  ],
  recovered: [
    'An import issue was resolved.',
    'Se resolvió un problema de importación.',
    'تم حل مشكلة الاستيراد.',
  ],
  issue: [
    'There is an update on your report.',
    'Hay novedades en tu informe.',
    'تم تحديث بلاغك.',
  ],
  release: [
    'An artist you follow has a new release.',
    'Un artista que sigues tiene un nuevo lanzamiento.',
    'أصدر فنان تتابعه عملاً جديداً.',
  ],
};

function message(db: DatabaseSync, job: Job) {
  const row = db
    .prepare(
      'SELECT details,language FROM member_preferences m LEFT JOIN profiles p USING(userId) WHERE m.userId=?',
    )
    .get(job.userId);
  return messages[row?.details || job.event === 'test' ? job.event : 'generic'][
    row?.language === 'ar' ? 2 : row?.language === 'es' ? 1 : 0
  ];
}

function visible(db: DatabaseSync, job: Job) {
  const actor = db
    .prepare('SELECT id,role FROM users WHERE enabled=1 AND id=?')
    .get(job.userId) as User | undefined;
  if (!actor) return false;
  if (job.event === 'test') return true;
  if (
    !db
      .prepare(
        'SELECT 1 FROM member_preferences m,json_each(m.events) e WHERE m.userId=? AND e.value=? AND (? OR m.email=1)',
      )
      .get(actor.id, job.event, job.device)
  )
    return false;
  if (job.event === 'issue')
    return (
      allowed(db, actor, 'issues') &&
      !!db
        .prepare('SELECT 1 FROM music_issues WHERE id=? AND userId=?')
        .get(job.source, actor.id)
    );
  if (job.event === 'release') {
    const release = db
      .prepare(
        'SELECT r.releaseGroup,w.artistMbid FROM watch_releases r JOIN watchlist w ON w.id=r.watchId WHERE r.id=? AND w.userId=? AND r.seen=0 AND r.released<=?',
      )
      .get(job.source, actor.id, Date.now());
    return (
      !!release &&
      allowed(db, actor, 'lists') &&
      !isBlocked(db, {
        kind: 'album',
        id: '',
        title: '',
        mbid: String(release.releaseGroup),
        artistMbid: String(release.artistMbid),
      })
    );
  }
  return !!db
    .prepare(
      `SELECT 1 FROM notification_inbox i JOIN notification_events n ON n.id=i.eventId JOIN requests r ON r.id=n.requestId
 WHERE i.id=? AND i.userId=? AND n.event=? AND n.id=?
 AND (r.owner=i.userId OR EXISTS(SELECT 1 FROM followers WHERE userId=i.userId AND requestId=r.id))
 AND (n.event<>'hold' OR NOT EXISTS(SELECT 1 FROM notification_events f WHERE f.requestId=r.id AND f.event IN ('finished','recovered')))`,
    )
    .get(job.source, actor.id, job.event, job.episode);
}

export function memberDelivery(
  app: FastifyInstance,
  db: DatabaseSync,
  dir: string | undefined,
  origin: string,
  dns: ChannelDNS | undefined,
  options: Senders,
) {
  const ready = !!dir && origin.startsWith('https://');
  const smtp = () =>
    db
      .prepare(
        "SELECT credential FROM channels WHERE provider='Email' AND enabled=1",
      )
      .get()?.credential as string | undefined;
  const config = (): MailConfig => {
    const row = db.prepare('SELECT * FROM member_mail_config').get()!;
    const available = ready && !!smtp();
    return {
      available,
      enabled: available && !!row.enabled,
      revision: Number(row.revision),
      help: String(row.help),
    };
  };
  const destination = (id: number) => {
    const saved = db
      .prepare(
        'SELECT credential,addressHash FROM member_mailboxes WHERE userId=?',
      )
      .get(id);
    if (!saved || !ready) throw Error('No verified recipient.');
    const address = loadPrivate(
      dir!,
      mailPurpose(id),
      String(saved.credential),
    );
    if (digest(address) !== saved.addressHash)
      throw Error('Recipient changed.');
    return address;
  };
  async function send(to: string, text: string, check: () => boolean) {
    const before = config();
    const credential = smtp();
    const valid = () => {
      const current = config();
      return (
        before.enabled &&
        current.enabled &&
        before.revision === current.revision &&
        credential === smtp() &&
        check()
      );
    };
    if (!dir || !credential || !valid()) throw Error('Mail unavailable.');
    const settings = JSON.parse(loadPrivate(dir, 'channel:Email', credential));
    await (options.sendMail ?? sendAccountMail)(settings, to, text, dns, valid);
    if (!valid()) throw Error('Mail configuration changed.');
  }
  async function tick() {
    if (!ready) return;
    if (Date.now() >= nextCleanup) {
      nextCleanup = Date.now() + 3600000;
      db.prepare(
        "DELETE FROM member_delivery WHERE (CASE WHEN state='cancelled' THEN created ELSE due END)<? AND state NOT IN ('queued','sending')",
      ).run(Date.now() - 30 * 86400000);
      db.prepare('DELETE FROM member_challenges WHERE expires<=?').run(
        Date.now(),
      );
    }
    const job = transaction(db, () => {
      const row = db
        .prepare(
          `SELECT * FROM member_delivery WHERE state='queued' AND due<=? ORDER BY due,id LIMIT 1`,
        )
        .get(Date.now()) as Job | undefined;
      if (!row) return;
      if (!visible(db, row)) {
        db.prepare(
          "UPDATE member_delivery SET state='cancelled' WHERE id=?",
        ).run(row.id);
        return;
      }
      db.prepare(
        "UPDATE member_delivery SET state='sending',attempts=attempts+1 WHERE id=?",
      ).run(row.id);
      return row;
    });
    if (!job) return;
    let state = 'sent',
      delay = 0;
    const current = () =>
      !!db
        .prepare("SELECT 1 FROM member_delivery WHERE id=? AND state='sending'")
        .get(job.id) && visible(db, job);
    const device = job.device
      ? db
          .prepare(
            'SELECT endpointHash,credential FROM member_devices WHERE id=? AND userId=? AND active=1',
          )
          .get(job.device, job.userId)
      : undefined;
    try {
      const text = message(db, job);
      if (!job.device) await send(destination(job.userId), text, current);
      else if (!device) state = 'cancelled';
      else {
        const sub: PushSubscription = JSON.parse(
          loadPrivate(
            dir!,
            pushPurpose(job.userId, String(device.endpointHash)),
            String(device.credential),
          ),
        );
        const key = pushKeys(db, dir!);
        validatePush(sub);
        if (digest(sub.endpoint) !== device.endpointHash || !key)
          throw Error('Push device changed.');
        await (options.sendPush ?? sendNotification)(sub, text, {
          vapidDetails: { ...key, subject: origin },
          TTL: 300,
          timeout: 8000,
        });
      }
    } catch (err) {
      // Only an explicit refusal from the push service is safe to replay.
      state = 'uncertain';
      if (device) {
        const failure = err as {
          statusCode?: number;
          headers?: Record<string, string>;
        };
        const status = Number(failure?.statusCode);
        if (status === 404 || status === 410) {
          db.prepare(
            'UPDATE member_devices SET active=0 WHERE credential=?',
          ).run(device.credential);
          state = 'failed';
        } else if (status === 429) {
          const seconds =
            new RateLimited(failure.headers?.['retry-after'])
              .retryAfterSeconds ?? 0;
          state = job.attempts < 2 && seconds <= 86400 ? 'queued' : 'failed';
          delay = Math.max(5000 * 2 ** job.attempts, seconds * 1000);
        } else if (status >= 400 && status < 500 && status !== 408)
          state = 'failed';
      }
    }
    if (!current()) state = state === 'queued' ? 'cancelled' : 'uncertain';
    db.prepare(
      "UPDATE member_delivery SET state=?,due=? WHERE id=? AND state='sending'",
    ).run(state, Date.now() + delay, job.id);
    return state;
  }

  let timer: ReturnType<typeof setInterval> | undefined;
  let running: Promise<unknown> | undefined;
  let nextCleanup = 0;
  db.exec("UPDATE member_delivery SET state='uncertain' WHERE state='sending'");
  if (ready && !options.manual)
    app.addHook('onReady', async () => {
      timer = setInterval(() => {
        if (running) return;
        running = tick()
          .catch(() => console.error('{"event":"personal_worker_unavailable"}'))
          .finally(() => {
            running = undefined;
          });
      }, 5000);
      timer.unref();
    });
  app.addHook('preClose', async () => {
    clearInterval(timer);
    await running;
  });
  return { send, config, ready, destination, tick };
}
