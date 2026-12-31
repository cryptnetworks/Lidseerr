// Fail closed when a new runtime license needs review or a distributed notice disappears.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';

const text = (path: string) => readFileSync(path, 'utf8');
const normalize = (s: string) => s.trim().replace(/\s+/g, ' ');
const licenses = JSON.parse(
  execFileSync('pnpm', ['licenses', 'list', '--prod', '--json'], {
    encoding: 'utf8',
  }),
);
const reviewed = new Set([
  'MIT',
  'OFL-1.1',
  'BSD-3-Clause',
  'ISC',
  'Apache-2.0',
  'MIT-0',
  'MPL-2.0',
]);
assert(
  Array.isArray(licenses.MIT) && licenses.MIT.length,
  'Expected runtime package inventory',
);
for (const kind of Object.keys(licenses)) {
  assert(reviewed.has(kind), 'Review new runtime license ' + kind);
}
const notices = text('public/THIRD_PARTY_NOTICES.md');
assert.equal(
  text('dist/THIRD_PARTY_NOTICES.md'),
  notices,
  'Rebuild and ship third-party notices',
);
for (const dependency of [
  '@heroicons/react',
  '@fontsource-variable/inter',
  'react',
  'react-dom',
]) {
  assert(
    normalize(notices).includes(
      normalize(text('node_modules/' + dependency + '/LICENSE')),
    ),
    'Missing license for ' + dependency,
  );
}
const seerr = notices.match(/# Seerr\n[^\n]*\(([a-f0-9]{40})\)\./);
assert(seerr, 'Missing pinned Seerr attribution');
const mit = text('LICENSE').replace(/^Copyright.*$/m, 'Copyright (c) 2020 sct');
assert(
  normalize(notices).includes(normalize(mit)),
  'Missing Seerr MIT license',
);
const inventory = text('docs/frontend-reuse.md').split(/\n\s*\n/);
const prefix = '/' + seerr[1] + '/src/components/';
for (const path of [
  'web/app.tsx',
  'web/Discover.tsx',
  'web/style.css',
  'web/seerr.css',
  'web/Cover.tsx',
  'web/DiscoverRows.tsx',
  'web/Requests.tsx',
  'web/request-discovery.tsx',
  'web/request-parity.css',
  'web/Setup.tsx',
  'web/Settings.tsx',
  'web/settings.css',
  'web/platform.css',
  'web/ImportUsers.tsx',
  'web/import-users.css',
  ...globSync('web/components/**/*.{tsx,ts,mts,js,jsx,mjs}'),
]) {
  assert(
    inventory.some(
      (section) =>
        section.includes(path) &&
        ['tree', 'blob'].some((kind) =>
          section.includes(
            'https://github.com/seerr-team/seerr/' + kind + prefix,
          ),
        ),
    ),
    'Missing pinned frontend provenance for ' + path,
  );
}
console.log(
  'Verified runtime licenses, client provenance and distributed notices.',
);
