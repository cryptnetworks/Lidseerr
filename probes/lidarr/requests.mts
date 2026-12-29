// Invoked by requests.py with a short-lived, isolated loopback server only.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { application, connection } from '../../server/server.mts';
import { submissionWriter } from '../../server/submission-worker.mts';
import { migrate, token } from '../../server/database.mts';
import type { Music } from '../../shared/contracts.mts';

const input = JSON.parse(readFileSync(0, 'utf8'));
assert.ok(Number.isInteger(input.port) && input.port > 0 && input.port < 65536);
const base = 'http://127.0.0.1:' + input.port + '/';
const db = new DatabaseSync(':memory:');
migrate(db, true);
const host = '127.0.0.1:5056',
  origin = 'http://' + host;
const read = connection(base, input.key);
const write = submissionWriter(base, input.key, false, base);
const app = await application(db, origin, { base, read, write });
async function member(username: string, code?: string) {
  let cookie = '',
    csrf = '';
  const call = async (path: string, payload?: object, expected = 200) => {
    const response = await app.inject({
      url: '/api/v1/' + path,
      method: payload ? 'POST' : 'GET',
      payload,
      headers: { host, origin, cookie, 'x-csrf-token': csrf },
    });
    assert.equal(response.statusCode, expected, 'Unexpected status on ' + path);
    if (path === 'signup')
      cookie = String(response.headers['set-cookie']).split(';')[0];
    return response.json();
  };
  await call('signup', {
    username,
    ...(code ? { code } : {}),
    password: token(),
  });
  csrf = (await call('session')).csrf;
  return call;
}
try {
  const admin = await member('operator');
  const user = await member('listener', (await admin('invite', {})).code);
  const source = 'Lidarr';
  const test = await admin('setup/check', { source });
  await admin('setup/save', {
    source,
    check: test.check,
    revision: String(test.revision),
    library: '',
    root: '1',
    quality: '1',
    metadata: '1',
  });
  await admin('requests/quota', { limit: '2' });
  const listing = await user('discover', { source, query: 'Echo', artist: '' });
  const albums: Music[] = listing.shelves.flatMap(
    (s: { items: Music[] }) => s.items,
  );
  for (const [artist, group] of input.cases) {
    const match = albums.find(
      (a) => a.mbid === group && a.artistMbid === artist,
    );
    assert.ok(match);
    const selection = { source, group, artist, id: match.id };
    const before = await user('album', selection);
    assert.equal(before.state, 'missing');
    assert.equal(before.profile, 'allowed');
    const request = await user('requests/create', { ...selection, follow: '' });
    assert.equal(request.active.decision, 'pending');
    const id = String(request.active.id);
    const decision = { id, decision: 'approved', reason: 'Lab verification' };
    await user('requests/decide', decision, 403);
    await admin('requests/decide', decision);
    await admin('requests/decide', decision, 409);
    let state = 'queued';
    for (let attempt = 0; attempt < 240 && state === 'queued'; attempt++) {
      await wait(250);
      state = String(
        db.prepare('SELECT processing FROM requests WHERE id=?').get(id)
          ?.processing,
      );
    }
    console.log(
      'Request',
      id,
      state,
      db
        .prepare(
          'SELECT step,accepted IS NOT NULL AS confirmed FROM submission_steps WHERE requestId=?',
        )
        .all(id),
    );
    assert.equal(state, 'submitted');
    const receipt = db
      .prepare(
        "SELECT commandId FROM submission_steps WHERE requestId=? AND step='command'",
      )
      .get(id);
    const command = (await read('command/' + receipt!.commandId)) as {
      result?: string;
    };
    assert.equal(command.result, 'successful');
  }
  assert.equal((await user('requests')).quota.remaining, 0);
} finally {
  await app.close();
  db.close();
}
