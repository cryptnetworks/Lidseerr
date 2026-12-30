import type { MemberEvent } from '../shared/member-mail.mts';
import type { DatabaseSync } from 'node:sqlite';

export function createMemberMail(db: DatabaseSync) {
  db.exec(`
 CREATE TABLE member_mail_config(
   id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), help TEXT NOT NULL DEFAULT ''
 ) STRICT;
 INSERT INTO member_mail_config(id,revision,enabled) VALUES(1,1,0);
 CREATE TABLE member_mailboxes(
   userId INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
   addressHash TEXT NOT NULL UNIQUE, credential TEXT NOT NULL UNIQUE,
   recovery INTEGER NOT NULL DEFAULT 0 CHECK(recovery IN (0,1))
 ) STRICT;
 CREATE TABLE member_challenges(
   userId INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, purpose TEXT NOT NULL CHECK(purpose IN ('verify','reset')),
   addressHash TEXT NOT NULL, codeHash TEXT UNIQUE NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL,
   PRIMARY KEY(userId,purpose)
 ) STRICT;
 CREATE TABLE member_preferences(
   userId INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
   revision INTEGER NOT NULL, email INTEGER NOT NULL CHECK(email IN (0,1)),
   details INTEGER NOT NULL DEFAULT 0 CHECK(details IN (0,1)), events TEXT NOT NULL CHECK(json_valid(events) AND json_type(events)='array')
 ) STRICT;
 CREATE TABLE member_devices(
   id INTEGER PRIMARY KEY AUTOINCREMENT, userId INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
   name TEXT NOT NULL, endpointHash TEXT NOT NULL UNIQUE, credential TEXT NOT NULL UNIQUE,
   active INTEGER NOT NULL CHECK(active IN (0,1))
 ) STRICT;
 CREATE INDEX devices_owner ON member_devices(userId,active);
 CREATE TABLE member_delivery(
   id INTEGER PRIMARY KEY AUTOINCREMENT, userId INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
   device INTEGER NOT NULL, event TEXT NOT NULL, source INTEGER NOT NULL, episode INTEGER NOT NULL,
   state TEXT NOT NULL CHECK(state IN ('queued','sending','sent','failed','cancelled','uncertain')),
   attempts INTEGER NOT NULL CHECK(attempts BETWEEN 0 AND 3), created INTEGER NOT NULL, due INTEGER NOT NULL,
   UNIQUE(userId,device,event,source,episode)
 ) STRICT;
 CREATE INDEX member_due ON member_delivery(state,due);
 CREATE INDEX member_history ON member_delivery(userId,id);
 CREATE TRIGGER member_auth_changed AFTER UPDATE OF password,enabled,role ON users
 WHEN NEW.password<>OLD.password OR NEW.enabled<>OLD.enabled OR NEW.role<>OLD.role BEGIN
   DELETE FROM member_challenges WHERE userId=OLD.id;
   UPDATE member_mailboxes SET recovery=0 WHERE userId=OLD.id AND (NEW.role<>OLD.role OR NEW.enabled=0);
   UPDATE member_devices SET active=0 WHERE userId=OLD.id AND (NEW.enabled=0 OR NEW.password<>OLD.password);
   UPDATE member_preferences SET email=0,revision=revision+1 WHERE userId=OLD.id AND NEW.enabled=0;
   UPDATE member_delivery SET state=CASE WHEN state='sending' THEN 'uncertain' ELSE 'cancelled' END
     WHERE state IN ('sending','queued') AND userId=OLD.id;
 END;
 CREATE TRIGGER member_smtp_changed AFTER UPDATE ON channels WHEN OLD.provider='Email' BEGIN
   UPDATE member_mail_config SET revision=revision+1,enabled=0;
   DELETE FROM member_challenges;
   UPDATE member_delivery SET state=CASE WHEN state='sending' THEN 'uncertain' ELSE 'cancelled' END
     WHERE state IN ('sending','queued') AND device=0;
 END;
 CREATE TRIGGER member_release_removed AFTER DELETE ON watch_releases BEGIN
   UPDATE member_delivery SET state=CASE WHEN state='sending' THEN 'uncertain' ELSE 'cancelled' END
     WHERE state IN ('sending','queued') AND event='release' AND source=OLD.id;
 END;
 `);
}

// The producing transaction captures recipients who have already opted in.
// A subsequent preference change invalidates outstanding work for that user.
export function queuePersonal(
  db: DatabaseSync,
  userId: number,
  event: MemberEvent,
  source: number,
  episode = 0,
  due = Date.now(),
) {
  db.prepare(
    `INSERT INTO member_delivery(userId,device,event,source,episode,state,attempts,created,due)
  SELECT p.userId,d.device,@event,@source,@episode,'queued',0,@now,@due
  FROM member_preferences p JOIN users u ON u.id=p.userId
  JOIN (
    SELECT id AS device FROM member_devices WHERE userId=@user AND active=1
    UNION ALL SELECT 0 FROM member_mailboxes WHERE userId=@user AND EXISTS(SELECT 1 FROM member_mail_config WHERE enabled=1)
  ) d
  WHERE u.enabled=1 AND p.userId=@user AND (d.device>0 OR p.email=1)
    AND EXISTS(SELECT 1 FROM json_each(p.events) WHERE value=@event)
  ON CONFLICT(userId,device,event,source,episode) DO UPDATE SET due=excluded.due WHERE state='queued' AND attempts=0 AND event='release'`,
  ).run({ user: userId, event, source, episode, now: Date.now(), due });
}
