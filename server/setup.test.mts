import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { digest, migrate, token } from './database.mts';
import { application } from './server.mts';
import type { MediaCandidate } from './media.mts';
import type { SetupStatus, Source } from '../shared/contracts.mts';

const host = '127.0.0.1:5056',
  origin = 'http://' + host;
const label = 'private-fixture-value';
const options = { root: '3', quality: '4', metadata: '5', library: '' };
const mediaSelection = (library: string) => ({
  root: '',
  quality: '',
  metadata: '',
  library,
});
const discover = { source: 'Plex', query: '', artist: '' };

async function fixture(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'lidseerr-setup-'));
  const file = join(dir, 'test.sqlite');
  let db = new DatabaseSync(file);
  migrate(db, true);

  const entries: Record<string, unknown> = {
    'system/status': {
      appName: 'Lidarr',
      version: '3.1.6.5079',
      appData: label,
    },
    rootfolder: [{ id: 3, name: 'Music', accessible: true, path: '/' + label }],
    qualityprofile: [{ id: 4, name: 'Lossless', fields: [label] }],
    metadataprofile: [{ id: 5, name: 'Standard', apiKey: label }],
  };
  const lidarr = {
    base: 'http://127.0.0.1:8686/' + label + '/',
    read: async (path: string) => entries[path],
  };
  const state = { inspectFails: false, browseFails: false, checks: 0 };
  function provider(name: MediaCandidate['name']): MediaCandidate {
    return {
      name,
      scope: digest(label + name),
      defaultId: '',
      async inspect() {
        state.checks++;
        if (state.inspectFails) throw Error(label);
        return {
          version: '1.2.3',
          libraries: [
            { id: '1', name: 'Music' },
            { id: '2', name: 'Jazz' },
          ],
        };
      },
      connect(id) {
        return {
          name,
          async browse() {
            if (state.browseFails) throw Error(label);
            return [
              {
                title: 'Artists',
                items: [
                  {
                    kind: 'artist',
                    id,
                    title: name + ' ' + id,
                    art: 'cover' + id,
                  },
                ],
              },
            ];
          },
          async image() {
            return Buffer.from([255, 216, 255, 217]);
          },
        };
      },
    };
  }
  const plex = provider('Plex');
  const candidates = [plex, provider('Jellyfin'), provider('Navidrome')];
  const start = () => application(db, origin, lidarr, '', [], candidates);
  let app = await start();
  async function restart() {
    await app.close();
    db.close();
    db = new DatabaseSync(file);
    migrate(db);
    app = await start();
  }
  t.after(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  function client() {
    let cookie = '',
      csrf = '';
    const call = async (
      route: string,
      payload?: object,
      headers: Record<string, string> = {},
    ) => {
      const res = await app.inject({
        url: '/api/v1/' + route,
        method: payload ? 'POST' : 'GET',
        payload,
        headers: { host, origin, cookie, 'x-csrf-token': csrf, ...headers },
      });
      assert.ok(
        !res.body.includes(label),
        'Leaked a fixture path or credential',
      );
      assert.ok(!res.body.includes(plex.scope), 'Leaked a server scope');
      return res;
    };
    const ok = async (route: string, payload?: object) => {
      const res = await call(route, payload);
      assert.equal(res.statusCode, 200, route);
      return res.json();
    };
    async function enter(
      username: string,
      password: string,
      invitation?: string,
    ) {
      const res = await call(
        invitation || (await ok('session')).setup ? 'signup' : 'login',
        {
          username,
          password,
          ...(invitation ? { code: invitation } : {}),
        },
      );
      assert.equal(res.statusCode, 200);
      cookie = String(res.headers['set-cookie']).split(';')[0];
      const me = await ok('session');
      csrf = me.csrf;
      return me;
    }
    return { call, ok, enter };
  }
  const admin = client();
  assert.deepEqual(await admin.ok('session'), { setup: true });
  const me = await admin.enter('operator', token());
  assert.equal(me.setupPending, true);
  async function selection(source: Source, library = '1') {
    const { check, revision } = await admin.ok('setup/check', { source });
    return {
      source,
      check,
      revision: String(revision),
      ...(source === 'Lidarr' ? options : mediaSelection(library)),
    };
  }
  const status = async (): Promise<SetupStatus> => admin.ok('setup');
  return {
    admin,
    client,
    selection,
    status,
    entries,
    state,
    restart,
    plex,
    lidarr,
    db,
  };
}

function legacyConnection(db: DatabaseSync, name: 'Plex' | 'Jellyfin') {
  db.prepare(
    'INSERT INTO connections(source,scope,version,library,summary,checked) VALUES(?,?,?,?,?,?)',
  ).run(name, digest(label + name), '1.2.3', '1', 'Music', Date.now());
}

test('a sole pre-upgrade music share is adopted without setup or another save', async (t) => {
  const { admin, db, restart, status } = await fixture(t);
  legacyConnection(db, 'Jellyfin');
  await restart();
  assert.deepEqual((await status()).platform, {
    source: 'Jellyfin',
    conflict: false,
    revision: 1,
  });
  assert.deepEqual(await admin.ok('libraries'), ['Jellyfin', 'Lidarr']);
});

test('multiple pre-upgrade libraries stay dormant until the administrator explicitly selects one', async (t) => {
  const { admin, db, restart, status, selection } = await fixture(t);
  legacyConnection(db, 'Plex');
  legacyConnection(db, 'Jellyfin');
  await restart();
  const initial = await status();
  assert.deepEqual(initial.platform, {
    source: '',
    conflict: true,
    revision: 1,
  });
  assert.deepEqual(await admin.ok('libraries'), ['Lidarr']);
  assert.equal((await admin.call('discover', discover)).statusCode, 400);
  assert.equal(
    (await admin.call('setup/finish', { revision: String(initial.revision) }))
      .statusCode,
    409,
  );
  const choice = await selection('Plex');
  assert.equal((await admin.call('setup/save', choice)).statusCode, 409);
  assert.equal(
    (
      await admin.call('setup/save', {
        ...choice,
        activate: 'Jellyfin',
        share: '1',
      })
    ).statusCode,
    400,
  );
  assert.deepEqual(await status(), initial);
  const saved: SetupStatus = await admin.ok('setup/save', {
    ...choice,
    activate: 'Plex',
    share: '1',
  });
  assert.deepEqual(saved.platform, {
    source: 'Plex',
    conflict: false,
    revision: 2,
  });
  const dormant = saved.services.find((s) => s.name === 'Jellyfin')!;
  assert.equal(dormant.active, false);
  assert.equal(dormant.verified?.selection.library, '1');
  await restart();
  assert.deepEqual(await status(), saved);
  assert.deepEqual(await admin.ok('libraries'), ['Plex', 'Lidarr']);
});

test('one unavailable legacy provider still requires a choice and cannot be silently replaced', async (t) => {
  const { db, restart, plex, status, admin } = await fixture(t);
  legacyConnection(db, 'Plex');
  legacyConnection(db, 'Jellyfin');
  plex.scope = digest('temporary-operator-change');
  await restart();
  assert.equal((await status()).platform?.conflict, true);
  assert.deepEqual(await admin.ok('libraries'), ['Lidarr']);
});

test('retesting an unchanged provider retains its share revision and scheduled scan', async (t) => {
  const { admin, db, selection } = await fixture(t);
  const before: SetupStatus = await admin.ok(
    'setup/save',
    await selection('Plex'),
  );
  db.exec(
    "INSERT INTO library_sync(source,binding,revision,hours) VALUES ('Plex','fixture','1',6)",
  );
  const unchanged: SetupStatus = await admin.ok(
    'setup/save',
    await selection('Plex'),
  );
  assert.deepEqual(unchanged.platform, before.platform);
  assert.deepEqual(unchanged.services, before.services);
  assert.equal(db.prepare('SELECT hours FROM library_sync').get()?.hours, 6);
  const changed: SetupStatus = await admin.ok(
    'setup/save',
    await selection('Plex', '2'),
  );
  assert.notDeepEqual(changed.platform, before.platform);
  assert.equal(db.prepare('SELECT hours FROM library_sync').get(), undefined);
});

test('a failed switch preserves live access and a successful one revokes previous artwork and scans', async (t) => {
  const { admin, db, selection, status, state } = await fixture(t);
  const initial = await admin.ok('setup/save', await selection('Plex'));
  const media = (await admin.ok('discover', discover)).shelves[0].items[0];
  const cover = media.art.slice('/api/v1/'.length);
  db.exec(
    "INSERT INTO library_sync(source,binding,revision,hours) VALUES ('Plex','fixture','1',6)",
  );
  const change = {
    ...(await selection('Jellyfin')),
    activate: 'Jellyfin',
    share: '1',
  };
  state.browseFails = true;
  assert.equal((await admin.call('setup/save', change)).statusCode, 502);
  state.browseFails = false;
  assert.deepEqual(await status(), initial);
  assert.equal((await admin.call(cover)).statusCode, 200);
  assert.equal(db.prepare('SELECT hours FROM library_sync').get()?.hours, 6);
  await admin.ok('setup/save', change);
  assert.equal(db.prepare('SELECT * FROM library_sync').get(), undefined);
  assert.equal((await admin.call(cover)).statusCode, 404);
  assert.equal((await admin.call('discover', discover)).statusCode, 400);
  assert.deepEqual(await admin.ok('libraries'), ['Jellyfin', 'Lidarr']);
});

test('only one media server is active after verified switching and reopening', async (t) => {
  const { admin, status, selection, restart } = await fixture(t);
  const initial = await status();
  assert.equal(initial.complete, false);
  assert.ok(initial.services.every((s) => s.configured && !s.verified));
  assert.deepEqual(await admin.ok('libraries'), ['Lidarr']);
  assert.deepEqual(await admin.ok('connection', {}), {
    version: '3.1.6.5079',
    folders: 1,
    quality: 1,
    metadata: 1,
  });
  for (const source of ['Lidarr', 'Plex', 'Jellyfin', 'Navidrome'] as const) {
    const data = await selection(source);
    const switching = source === 'Jellyfin' || source === 'Navidrome';
    if (switching) {
      assert.equal((await admin.call('setup/save', data)).statusCode, 409);
      assert.equal(
        (await admin.call('setup/save', { ...data, activate: source }))
          .statusCode,
        409,
      );
    }
    const updated: SetupStatus = await admin.ok(
      'setup/save',
      switching ? { ...data, activate: source, share: data.library } : data,
    );
    if (source !== 'Lidarr') {
      assert.equal(updated.platform?.source, source);
      assert.deepEqual(
        updated.services
          .filter((s) => s.active && s.name !== 'Lidarr')
          .map((s) => s.name),
        [source],
      );
    }
    const service = updated.services.find((s) => s.name === source)!;
    assert.equal(service.active, true);
    assert.deepEqual(
      service.verified?.selection,
      source === 'Lidarr' ? options : mediaSelection('1'),
    );
    assert.ok(service.verified!.checked > 0);
    assert.equal(updated.revision, Number(data.revision) + 1);
    assert.equal((await admin.call('setup/save', data)).statusCode, 409);
  }
  const final = await admin.ok('setup/finish', {
    revision: String((await status()).revision),
  });
  assert.equal(final.complete, true);
  assert.equal((await admin.ok('session')).setupPending, false);
  const sources = ['Navidrome', 'Lidarr'];
  assert.deepEqual(await admin.ok('libraries'), sources);
  await restart();
  assert.deepEqual(await status(), final);
  assert.equal((await admin.ok('session')).setupPending, false);
  assert.deepEqual(await admin.ok('libraries'), sources);
  const events: { action: string }[] = await admin.ok('events');
  assert.deepEqual(
    events
      .filter((e) => /configure-|finish-setup/.test(e.action))
      .map((e) => e.action)
      .sort(),
    [
      'configure-Jellyfin',
      'configure-Lidarr',
      'configure-Navidrome',
      'configure-Plex',
      'finish-setup',
    ],
  );
});

test('unauthenticated, listener and moderator requests cannot inspect or change setup', async (t) => {
  const { admin, client, state, status } = await fixture(t);
  const guest = client(),
    initial = await status();
  const blocked = async (expected: number) => {
    assert.equal((await guest.call('setup')).statusCode, expected);
    for (const op of ['check', 'save', 'finish'])
      assert.equal(
        (await guest.call('setup/' + op, { source: 'Plex' })).statusCode,
        expected,
      );
  };
  await blocked(401);
  const password = token();
  const listener = await guest.enter(
    'guest',
    password,
    (await admin.ok('invite', {})).code,
  );
  assert.equal(listener.setupPending, undefined);
  await blocked(403);
  const grant = {
    id: String(listener.user.id),
    role: 'moderator',
    enabled: '1',
  };
  await admin.ok('member', grant);
  await guest.enter('guest', password);
  await blocked(403);
  assert.equal(state.checks, 0);
  assert.deepEqual(await status(), initial);
});

test('setup mutations require CSRF, recent administrator authentication and a matching check owner', async (t) => {
  const { admin, client, selection, status, db } = await fixture(t);
  const initial = await status();
  const data = await selection('Plex');
  const finish = { revision: data.revision };
  for (const [route, payload] of [
    ['check', { source: 'Plex' }],
    ['save', data],
    ['finish', finish],
  ] as const) {
    assert.equal(
      (await admin.call('setup/' + route, payload, { 'x-csrf-token': '' }))
        .statusCode,
      403,
    );
  }
  const peer = client(),
    password = token();
  const me = await peer.enter(
    'otheradmin',
    password,
    (await admin.ok('invite', {})).code,
  );
  await admin.ok('member', {
    role: 'admin',
    enabled: '1',
    id: String(me.user.id),
  });
  await peer.enter('otheradmin', password);
  assert.equal((await peer.call('setup/save', data)).statusCode, 409);
  db.prepare('UPDATE sessions SET created=?').run(Date.now() - 310000);
  assert.equal((await admin.call('setup/save', data)).statusCode, 403);
  assert.equal((await admin.call('setup/finish', finish)).statusCode, 403);
  assert.deepEqual(await status(), initial);
});

test('stale checks, changed choices and failed reinspection leave prior settings intact', async (t) => {
  const { admin, selection, status, entries, state } = await fixture(t);
  const data = await selection('Plex');
  const stale = await selection('Lidarr');
  const saved = await admin.ok('setup/save', data);
  assert.equal((await admin.call('setup/save', stale)).statusCode, 409);
  assert.equal(
    (await admin.call('setup/finish', { revision: data.revision })).statusCode,
    409,
  );
  const lidarr = await selection('Lidarr');
  assert.equal(
    (await admin.call('setup/save', { ...lidarr, quality: '999' })).statusCode,
    400,
  );
  entries.qualityprofile = [{ id: 4, name: 'Changed' }];
  assert.equal((await admin.call('setup/save', lidarr)).statusCode, 409);
  const next = await selection('Plex', '2');
  assert.equal(
    (await admin.call('setup/save', { ...next, library: '9' })).statusCode,
    400,
  );
  state.inspectFails = true;
  assert.equal((await admin.call('setup/save', next)).statusCode, 502);
  state.inspectFails = false;
  state.browseFails = true;
  assert.equal(
    (await admin.call('setup/save', await selection('Plex', '2'))).statusCode,
    502,
  );
  assert.deepEqual(await status(), saved);
  state.browseFails = false;
  assert.equal(
    (await admin.ok('discover', discover)).shelves[0].items[0].title,
    'Plex 1',
  );
});

test('switching a music library invalidates cached Discover shelves, artists and cover references', async (t) => {
  const { admin, selection } = await fixture(t);
  await admin.ok('setup/save', await selection('Plex'));
  const first = (await admin.ok('discover', discover)).shelves[0].items[0];
  const cover = first.art.slice('/api/v1/'.length);
  assert.equal((await admin.call(cover)).statusCode, 200);
  await admin.ok('discover', { ...discover, artist: first.id });
  await admin.ok('setup/save', await selection('Plex', '2'));
  assert.equal((await admin.call(cover)).statusCode, 404);
  assert.equal(
    (await admin.call('discover', { ...discover, artist: first.id }))
      .statusCode,
    404,
  );
  const next = (await admin.ok('discover', discover)).shelves[0].items[0];
  assert.equal(next.title, 'Plex 2');
  assert.deepEqual((await admin.ok('libraries')).sort(), ['Lidarr', 'Plex']);
});

test('replacing a configured destination invalidates verification and prevents reuse of its saved IDs', async (t) => {
  const { admin, selection, status, restart, lidarr, plex } = await fixture(t);
  await admin.ok('setup/save', await selection('Lidarr'));
  await admin.ok('setup/save', await selection('Plex'));
  lidarr.base += 'new/';
  plex.scope = digest('different server');
  await restart();
  const services = (await status()).services;
  assert.equal(services.find((s) => s.name === 'Lidarr')?.verified, undefined);
  const changed = services.find((s) => s.name === 'Plex')!;
  assert.equal(changed.configured, true);
  assert.equal(changed.active, false);
  assert.equal(changed.verified, undefined);
  assert.deepEqual(await admin.ok('libraries'), ['Lidarr']);
  assert.equal((await admin.call('discover', discover)).statusCode, 400);
});

test(
  'a delayed save cannot overwrite a newer revision or activate an uncommitted library',
  { timeout: 5000 },
  async (t) => {
    const { admin, selection, status, plex } = await fixture(t);
    const first = await selection('Plex'),
      second = await selection('Jellyfin');
    const gate = new EventEmitter(),
      started = once(gate, 'started');
    const inspect = plex.inspect;
    plex.inspect = async () => {
      gate.emit('started');
      await once(gate, 'resume');
      return inspect();
    };
    const delayed = admin.call('setup/save', first);
    await started;
    try {
      assert.equal(
        (await admin.call('setup/check', { source: 'Plex' })).statusCode,
        409,
      );
      await admin.ok('setup/save', second);
    } finally {
      gate.emit('resume');
    }
    assert.equal((await delayed).statusCode, 409);
    const current = await status();
    assert.equal(
      current.services.find((s) => s.name === 'Plex')?.active,
      false,
    );
    assert.deepEqual((await admin.ok('libraries')).sort(), [
      'Jellyfin',
      'Lidarr',
    ]);
  },
);

test('unchanged Lidarr saves retain the connection revision used for pending and queued approvals', async (t) => {
  const { admin, selection, status, entries, db } = await fixture(t);
  // A new profile ID with the same display name is a real policy change.
  entries.qualityprofile = [
    { id: 4, name: 'Lossless' },
    { id: 6, name: 'Lossless' },
  ];
  entries.metadataprofile = [
    { id: 5, name: 'Standard' },
    { id: 7, name: 'Standard' },
  ];
  await admin.ok('setup/save', await selection('Lidarr'));
  // Make an accidental Date.now() refresh visible even on a fast machine.
  db.exec(`
    UPDATE connections SET checked=checked-10000 WHERE source='Lidarr';
    INSERT INTO album_snapshots(id,releaseGroup,artistMbid,artist,title,observed)
      VALUES(1,'013e2ae3-f47d-4d8b-8af1-393d71907d66','c40572bd-f07d-4c76-821a-c1c4160a412b','Artist','Album',1);
    INSERT INTO requests(id,releaseGroup,snapshotId,owner,created)
      SELECT 1,releaseGroup,id,1,1 FROM album_snapshots WHERE id=1;
    INSERT INTO request_context(requestId,scope,revision,type)
      SELECT 1,scope,checked,'Album' FROM connections WHERE source='Lidarr';
  `);
  const revision = db
    .prepare('SELECT revision FROM request_context WHERE requestId=1')
    .get()!.revision;
  const checked = () =>
    db.prepare("SELECT checked FROM connections WHERE source='Lidarr'").get()!
      .checked;
  const original = entries['system/status'];
  const upgraded = { appName: 'Lidarr', version: '3.1.6.5080' };
  for (const state of ['pending', 'queued']) {
    if (state === 'queued')
      await admin.ok('requests/decide', {
        id: '1',
        decision: 'approved',
        reason: '',
      });
    await admin.ok('setup/save', await selection('Lidarr'));
    assert.equal(checked(), revision, state);
    const current = await status();
    for (const choice of [{ quality: '6' }, { metadata: '7' }, {}]) {
      entries['system/status'] = Object.keys(choice).length
        ? original
        : upgraded;
      const change = { ...(await selection('Lidarr')), ...choice };
      assert.equal(
        (await admin.call('setup/save', change)).statusCode,
        409,
        state,
      );
      assert.deepEqual(await status(), current);
    }
    entries['system/status'] = original;
  }
  db.exec(`
    UPDATE requests SET processing='finished' WHERE id=1;
    UPDATE jobs SET state='complete' WHERE requestId=1 AND kind='submit';
  `);
  entries['system/status'] = upgraded;
  const updated: SetupStatus = await admin.ok('setup/save', {
    ...(await selection('Lidarr')),
    quality: '6',
    metadata: '7',
  });
  const saved = updated.services.find((s) => s.name === 'Lidarr')!.verified!;
  assert.equal(saved.version, upgraded.version);
  assert.deepEqual(saved.selection, {
    ...options,
    quality: '6',
    metadata: '7',
  });
  assert.notEqual(checked(), revision);
});

test('multiple shares require exact fresh consent and current music library IDs', async (t) => {
  const { admin, selection, restart, status } = await fixture(t);
  const input = await selection('Plex', '1,2');
  for (const data of [
    input,
    { ...input, share: '1' },
    { ...input, library: '1,1', share: '1,1' },
    { ...input, library: '2,3', share: '2,3' },
  ])
    assert.equal((await admin.call('setup/save', data)).statusCode, 400);
  await admin.ok('setup/save', { ...input, share: '1,2' });
  await restart();
  const saved = (await status()).services.find((s) => s.name === 'Plex')!;
  assert.equal(saved.verified?.selection.library, '1,2');
  assert.equal(saved.verified?.summary, 'Music · Jazz');
  const nav = await selection('Navidrome', '1,2');
  assert.equal(
    (await admin.call('setup/save', { ...nav, share: '1,2' })).statusCode,
    400,
  );
});
