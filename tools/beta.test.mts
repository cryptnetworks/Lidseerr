import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { token } from '../server/database.mts';
import type { Inbox, Music } from '../shared/contracts.mts';
import { beta, origin } from './beta.mts';

async function scenario(t: TestContext) {
  const server = await beta();
  t.after(server.stop);
  function client() {
    let cookie = '',
      csrf = '';
    return async (route: string, payload?: object, expected = 200) => {
      const res = await server.app.inject({
        method: payload ? 'POST' : 'GET',
        url: '/api/v1/' + route,
        remoteAddress: '127.0.0.1',
        headers: {
          host: new URL(origin).host,
          origin,
          cookie,
          'x-csrf-token': csrf,
        },
        payload,
      });
      assert.equal(
        res.statusCode,
        expected,
        route + ' returned ' + res.statusCode,
      );
      assert.ok(!/preview-winter|\/synthetic|Simulated/.test(res.body));
      if (res.headers['set-cookie'])
        cookie = String(res.headers['set-cookie']).split(';')[0];
      const data = res.json();
      if (route === 'session') csrf = data.csrf;
      return data;
    };
  }
  const admin = client();
  await admin('signup', { username: 'operator', password: token() });
  assert.equal((await admin('session')).user.role, 'admin');
  await admin(
    'metadata/save',
    { revision: '1', album: 'MusicBrainz', artist: 'MusicBrainz' },
    403,
  );
  const source = 'Lidarr';
  await server.control('down');
  await admin('setup/check', { source }, 502);
  await server.control('up');
  const inspection = await admin('setup/check', { source });
  const saved = await admin('setup/save', {
    source,
    check: inspection.check,
    revision: String(inspection.revision),
    root: '1',
    quality: '1',
    metadata: '1',
    library: '',
  });
  await admin('setup/finish', { revision: String(saved.revision) });
  await admin('notifications/settings', { grace: '0', enabled: '0' });
  async function invite(username: string, moderator = false) {
    const user = client();
    const password = token();
    const { code } = await admin('invite', {});
    await user('signup', { username, password, code });
    const { user: account } = await user('session');
    assert.equal(account.role, 'listener');
    await client()(
      'signup',
      { username: 'replay', password: token(), code },
      400,
    );
    if (moderator) {
      await admin('member/policy', {
        id: String(account.id),
        role: 'moderator',
        enabled: '1',
        automatic: '0',
        limit: 'inherit',
        revision: '0',
      });
      await user('holds', undefined, 401);
      await user('login', { username, password });
      assert.equal((await user('session')).user.role, 'moderator');
    }
    return user;
  }
  const listener = await invite('listener');
  const response = await listener('discover', {
    source,
    query: 'Winter Sky',
    artist: '',
  });
  const matches = response.shelves.find(
    (s: { title: string }) => s.title === 'Albums',
  ).items as Music[];
  assert.equal(matches.length, 2);
  const item = matches.find((x) => x.localId === '10')!;
  const selection = {
    source,
    id: item.id,
    group: item.mbid,
    artist: item.artistMbid,
  };
  const evidence = await listener('album', selection);
  assert.equal(evidence.state, 'missing');
  assert.equal(evidence.expected, 6);
  const request = { ...selection, follow: '' };
  async function approve(id: string) {
    const decision = { id, decision: 'approved', reason: '' };
    await listener('requests/decide', decision, 403);
    await admin('requests/decide', decision);
    await admin('requests/decide', decision, 409);
    // Exercise the real submission timer. No seeded jobs or manual database edits.
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      const { items } = await admin('requests/delivery');
      if (items[0].processing !== 'queued') return items[0];
      await wait(100);
    }
    assert.fail('No submission worker result');
  }
  return { admin, listener, invite, approve, request, control: server.control };
}

test('beta walkthrough races two listeners through approval, deluxe hold, outage, restart and verified recovery', async (t) => {
  const { admin, listener, invite, approve, request, control } =
    await scenario(t);
  const second = await invite('follower');
  const moderator = await invite('staff', true);
  const results = await Promise.all([
    listener('requests/create', request),
    second('requests/create', request),
  ]);
  assert.deepEqual(results.map((r) => r.active.relation).sort(), [
    'following',
    'owner',
  ]);
  const id = String(results[0].active.id);
  assert.equal(results[0].active.id, results[1].active.id);
  assert.equal((await admin('requests/review')).items.length, 1);
  assert.ok(['submitted', 'review'].includes((await approve(id)).processing));
  for (const route of [
    'requests/review',
    'requests/delivery',
    'holds',
    'access',
  ])
    await listener(route, undefined, 403);
  await listener('requests/recheck', { id }, 403);
  await listener('holds/scan', {}, 403);
  const [card] = (await admin('holds/scan', {})).cards;
  assert.equal(String(card.requestId), id);
  assert.equal(card.finding, 'missing');
  assert.equal(card.mapped, 5);
  assert.equal(card.expected, 6);
  assert.match(card.edition, /deluxe/i);
  const route = 'holds/' + card.key;
  await listener(route, {}, 403);
  const staff = await moderator('holds');
  assert.equal(staff.cards[0].key, card.key);
  assert.equal(staff.lidarr, undefined);
  await moderator(route, {}, 403);
  await moderator('requests/recheck', { id }, 403);
  const mine = async () => (await listener('requests')).items[0];
  assert.equal((await mine()).progress.state, 'hold');
  assert.doesNotMatch(
    JSON.stringify(await mine()),
    /mapped|guidance|downloadId|missing tracks|holdKey/i,
  );
  await control('down');
  await control('restart');
  await admin(route, {}, 503);
  assert.equal((await admin('holds')).cards[0].key, card.key);
  assert.equal((await mine()).progress.stale, true);
  await control('up');
  await control('correct');
  assert.equal((await admin(route, {})).cards[0].finding, 'review');
  await control('partial');
  assert.equal((await admin(route, {})).cards[0].covered, 5);
  assert.equal((await mine()).progress.state, 'hold');
  await control('verify');
  await control('restart');
  const [verified] = (await admin(route, {})).cards;
  assert.equal(verified.key, card.key);
  assert.equal(verified.finding, 'imported');
  assert.equal(verified.covered, 6);
  await admin('requests/recheck', { id });
  for (const member of [listener, second]) {
    const entry = (await member('requests')).items[0];
    assert.equal(entry.processing, 'finished');
    assert.equal(entry.progress.state, 'finished');
    const inbox: Inbox = await member('notifications');
    assert.deepEqual(
      inbox.items.map((i) => i.event),
      ['recovered', 'hold', 'approved'],
    );
  }
  assert.equal((await control('status')).monitors, 1);
  assert.equal((await control('status')).searches, 1);
  assert.equal((await control('status')).attempts, 2);
});

test('a lost AlbumSearch response requires staff review and survives restart without replay', async (t) => {
  const { admin, listener, request, approve, control } = await scenario(t);
  await control('fail');
  const id = String((await listener('requests/create', request)).active.id);
  assert.equal((await approve(id)).processing, 'review');
  assert.equal((await control('status')).stage, 'uncertain');
  await control('restart');
  await admin('requests/recheck', { id });
  assert.equal(
    (await admin('requests/delivery')).items[0].progress.state,
    'review',
  );
  assert.equal((await control('status')).searches, 1);
  assert.equal((await control('status')).attempts, 2);
});
