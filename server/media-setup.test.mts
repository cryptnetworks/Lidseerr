import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { mediaCandidates } from './media.mts';

const base = 'https://10.10.10.10/media/';
const folder = 'A1234567-1234-1234-1234-A123456789AB';
const canonical = folder.toLowerCase().replaceAll('-', '');

function setup(
  t: test.TestContext,
  provider: 'PLEX' | 'JELLYFIN' | 'NAVIDROME',
) {
  const dir = mkdtempSync(join(tmpdir(), 'lidseerr-provider-'));
  const key = randomUUID();
  const file = join(dir, 'key');
  writeFileSync(file, key, { mode: 0o600 });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env: NodeJS.ProcessEnv = {
    [provider + '_URL']: base,
    [provider + '_KEY_FILE']: file,
  };
  const replies: Record<string, unknown> = {};
  const calls: Request[] = [];
  t.mock.method(globalThis, 'fetch', async (input: URL, init: RequestInit) => {
    const req = new Request(input, init);
    calls.push(req);
    const data = replies[req.url.slice(base.length)];
    if (data instanceof Response) return data;
    if (!data) return new Response(null, { status: 404 });
    return Response.json(data);
  });
  const candidate = (override: NodeJS.ProcessEnv = {}) =>
    mediaCandidates({ ...env, ...override })[0];
  return { key, file, replies, calls, candidate };
}

test('Plex exposes only music sections and honors an operator-pinned section', async (t) => {
  const { key, file, replies, calls, candidate } = setup(t, 'PLEX');
  replies.identity = {
    MediaContainer: {
      machineIdentifier: 'private-server',
      version: '1.40.2.8395-c67dce28e',
    },
  };
  replies['library/sections'] = {
    MediaContainer: {
      Directory: [
        { key: '1', type: 'movie', title: 'Movies' },
        {
          key: '2',
          type: 'artist',
          title: 'Music',
          Location: [{ path: '/private' }],
        },
        { key: '3', type: 'artist', title: 'Concerts' },
        { key: '3', type: 'artist', title: 'Duplicate' },
        { key: '4', type: 'artist', title: 'Echo ' + key },
        { key: '../4', type: 'artist', title: 'Invalid' },
        { key: '5', type: 'artist', title: '/private/music' },
        { key: '6', type: 'artist', title: 'token=private' },
      ],
    },
  };
  const staged = candidate();
  assert.equal(staged.defaultId, '');
  assert.deepEqual(await staged.inspect(), {
    version: '1.40.2.8395',
    libraries: [
      { id: '2', name: 'Music' },
      { id: '3', name: 'Concerts' },
    ],
  });
  assert.deepEqual(
    calls.map((r) => r.url),
    [base + 'identity', base + 'library/sections'],
  );
  for (const req of calls) {
    assert.equal(req.method, 'GET');
    assert.equal(req.headers.get('x-plex-token'), key);
    assert.equal(req.redirect, 'error');
  }
  const fixed = candidate({ PLEX_SECTION_ID: '2' });
  assert.equal(fixed.defaultId, '2');
  assert.deepEqual((await fixed.inspect()).libraries, [
    { id: '2', name: 'Music' },
  ]);
  assert.throws(() => fixed.connect('3'));
  assert.throws(() => staged.connect('../1'));
  assert.equal(fixed.connect('2').name, 'Plex');
  assert.match(staged.scope, /^[a-f0-9]{64}$/);
  assert(!JSON.stringify(staged).includes(key));
  writeFileSync(file, randomUUID());
  assert.equal(candidate({ PLEX_URL: base.slice(0, -1) }).scope, staged.scope);
  assert.notEqual(candidate({ PLEX_URL: base + 'other/' }).scope, staged.scope);
  assert.notEqual(
    mediaCandidates({ NAVIDROME_URL: base, NAVIDROME_KEY_FILE: file })[0].scope,
    staged.scope,
  );
});

test('Jellyfin enumerates music folders, normalizes UUIDs and rejects empty parent IDs', async (t) => {
  const { calls, key, replies, candidate } = setup(t, 'JELLYFIN');
  replies['System/Info/Public'] = {
    ProductName: 'Jellyfin Server',
    Version: '10.11.4',
    Id: 'private-server',
  };
  replies['Library/MediaFolders'] = {
    Items: [
      {
        Id: canonical,
        Name: 'Jazz',
        CollectionType: 'music',
        Path: '/private',
      },
      { Id: 'b'.repeat(32), Name: 'Books', CollectionType: 'books' },
      { Id: '0'.repeat(32), Name: 'All', CollectionType: 'music' },
      { Id: 'c'.repeat(32), Name: 'Rock', CollectionType: 'Music' },
    ],
  };
  const fixed = candidate({ JELLYFIN_LIBRARY_ID: folder });
  assert.equal(fixed.defaultId, canonical);
  assert.deepEqual(await fixed.inspect(), {
    version: '10.11.4',
    libraries: [{ id: canonical, name: 'Jazz' }],
  });
  assert.equal(fixed.connect(fixed.defaultId).name, 'Jellyfin');
  assert.throws(() => fixed.connect('c'.repeat(32)));
  assert.throws(() => candidate({ JELLYFIN_LIBRARY_ID: '0'.repeat(32) }));
  assert.equal((await candidate().inspect()).libraries.length, 2);
  for (const req of calls) {
    assert(!req.url.includes(key));
    assert(req.headers.get('authorization')?.includes('Token="' + key + '"'));
    assert.equal(req.method, 'GET');
  }
  replies['System/Info/Public'] = {
    ProductName: 'Other Server',
    Version: '10.11.4',
    Id: 'private-server',
  };
  await assert.rejects(fixed.inspect(), /Could not inspect Jellyfin/);
});

test('Navidrome offers a single explicit account scope, with its key in the form body only', async (t) => {
  const { key, replies, calls, candidate } = setup(t, 'NAVIDROME');
  const data = {
    type: 'navidrome',
    serverVersion: '0.65.0 (b2debbb3)',
    version: '1.16.1',
    status: 'ok',
    musicFolders: {
      musicFolder: [
        { id: 1, name: 'Private' },
        { id: 2, name: 'Public' },
      ],
    },
  };
  replies['rest/getMusicFolders'] = { 'subsonic-response': data };
  const staged = candidate();
  assert.equal(staged.defaultId, '');
  assert.deepEqual(await staged.inspect(), {
    version: '0.65.0',
    libraries: [
      { id: 'account', name: 'All music available to this Navidrome account' },
    ],
  });
  assert.equal(calls[0].url, base + 'rest/getMusicFolders');
  assert.equal(calls[0].method, 'POST');
  assert.equal((await calls[0].formData()).get('apiKey'), key);
  assert.throws(() => staged.connect('1'));
  assert.throws(() => candidate({ NAVIDROME_LIBRARY_ID: '1' }));
  assert.equal(
    candidate({ NAVIDROME_LIBRARY_ID: 'account' }).defaultId,
    'account',
  );
  data.musicFolders.musicFolder = [];
  assert.deepEqual((await staged.inspect()).libraries, []);
  data.type = 'other';
  await assert.rejects(staged.inspect(), /Could not inspect Navidrome/);
  data.type = 'navidrome';
  data.status = 'failed';
  await assert.rejects(staged.inspect(), /Could not inspect Navidrome/);
});

test('redirects, rejected keys, malformed identities, timeouts and oversized responses fail closed', async (t) => {
  const { key, calls, replies, candidate } = setup(t, 'PLEX');
  const staged = candidate();
  for (const failure of [
    new Response(key, { status: 401 }),
    new Response(null, {
      status: 302,
      headers: { location: base + 'elsewhere' },
    }),
    new Response(key),
    { MediaContainer: { version: '1.0.0' } },
    { MediaContainer: { machineIdentifier: 'private', version: key } },
    new Response('x'.repeat(4000001)),
  ]) {
    replies.identity = failure;
    await assert.rejects(staged.inspect(), {
      message: 'Could not inspect Plex music libraries.',
    });
  }
  assert(
    calls.every((r) => r.url === base + 'identity' && r.redirect === 'error'),
  );
  const deadlines: number[] = [];
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    deadlines.push(ms);
    return AbortSignal.abort();
  });
  t.mock.method(globalThis, 'fetch', async (_url: URL, init: RequestInit) => {
    init.signal?.throwIfAborted();
    throw Error(key);
  });
  await assert.rejects(staged.inspect(), {
    message: 'Could not inspect Plex music libraries.',
  });
  assert.deepEqual(deadlines, [12000]);
});
