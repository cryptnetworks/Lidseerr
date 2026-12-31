// Run against the compiled application and the disposable Lidarr fixture.
// Never start a trace or print browser errors, markup, form data or cookies.
import axe from 'axe-core';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const captures =
  process.env.LIDSEERR_VISUALS === '1'
    ? mkdtempSync(join(tmpdir(), 'lidseerr-parity-'))
    : undefined;
if (captures) console.log('Local screenshots', captures);
import {
  chromium,
  firefox,
  webkit,
  type Browser,
  type Locator,
  type Page,
} from 'playwright';
import { token } from '../server/database.mts';
import type { Music, SetupStatus } from '../shared/contracts.mts';
import { beta, origin } from './beta.mts';

const name = process.argv[2];
if (name !== 'chromium' && name !== 'firefox' && name !== 'webkit')
  throw Error('Choose chromium, firefox or webkit.');
const engine = { chromium, firefox, webkit }[name];
const widths = [320, 390, 768, 1280];
let step = 'launch',
  failures = 0,
  scans = 0,
  pageErrors = 0,
  external = 0;
const diagnostics: string[] = [];
const stage = (label: string) => {
  step = label;
};
function check(ok: boolean, label: string) {
  if (!ok) {
    failures++;
    console.error(JSON.stringify({ step, failed: label }));
  }
}
const button = (scope: Page | Locator, label: string) =>
  scope
    .getByRole('button', { name: label, exact: true })
    .or(scope.getByRole('link', { name: label, exact: true }));
const text = (scope: Page | Locator, label: string) =>
  scope.getByText(label, { exact: true }).waitFor();
async function activate(scope: Page | Locator, label: string) {
  stage(label);
  await button(scope, label).click();
}
async function screen(browser: Browser, width: number, cold = false) {
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
    locale: 'en-US',
  });
  context.setDefaultTimeout(12000);
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) {
      external++;
      return route.abort();
    }
    if (cold && url.pathname === '/api/v1/backdrops') return route.abort();
    return route.continue();
  });
  const page = await context.newPage();
  page.on('pageerror', () => {
    pageErrors++;
  });
  page.on('response', (response) => {
    const path = new URL(response.url()).pathname;
    if (path.startsWith('/api/v1/'))
      check(
        response.headers()['cache-control']?.includes('no-store') === true,
        'private response must not be cached',
      );
    if (response.status() < 400) return;
    const action =
      path.match(
        /^\/api\/v1\/(setup|requests|holds|album|discover|session|signup|login|invite|notifications)\b/,
      )?.[1] ?? 'other';
    diagnostics.push(action + ' ' + response.status());
  });
  return page;
}

// Return structural diagnostics only. Even axe's normal "target" selectors
// and failure summaries can contain attributes or text from the current page.
async function scan(page: Page, label: string, sizes = widths) {
  const original = page.viewportSize()!;
  if (!(await page.evaluate(() => 'axe' in window)))
    await page.evaluate(axe.source);
  for (const width of sizes) {
    stage(label + ' ' + width);
    await page.setViewportSize({ width, height: 900 });
    const info = await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise(requestAnimationFrame);
      const describe = (el?: Element | null) =>
        el
          ? [
              el.localName,
              ...[...el.classList].filter((v) => /^[a-z-]{1,30}$/.test(v)),
            ].join('.')
          : '';
      const results = await (window as unknown as { axe: typeof axe }).axe.run({
        runOnly: {
          type: 'tag',
          values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'],
        },
        elementRef: true,
        resultTypes: ['violations', 'incomplete'],
      });
      const overflow = document.documentElement.scrollWidth - innerWidth;
      return {
        overflow,
        outside:
          overflow > 1
            ? [...document.querySelectorAll('main *')]
                .filter(
                  (el) =>
                    !el.closest('.music-strip') &&
                    el.getBoundingClientRect().right > innerWidth + 1,
                )
                .slice(0, 5)
                .map(describe)
            : [],
        reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
        incomplete: results.incomplete.map((r) => r.id),
        violations: results.violations.map((rule) => ({
          rule: rule.id,
          impact: rule.impact,
          count: rule.nodes.length,
          targets: [
            ...new Set(
              rule.nodes.map(
                (n) =>
                  describe(n.element?.parentElement) +
                  ' > ' +
                  describe(n.element),
              ),
            ),
          ].slice(0, 5),
        })),
      };
    });
    if (captures && [320, 390, 1280].includes(width)) {
      const filename =
        label.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '-' + width + '.png';
      await page.screenshot({
        path: join(captures, filename),
        animations: 'disabled',
        mask: [
          page.locator(
            'input[type=password],input[name=code],.people-code code',
          ),
        ],
      });
    }
    scans++;
    if (info.violations.length || info.overflow > 1 || !info.reduced) {
      failures++;
      console.error(JSON.stringify({ step, ...info }));
    }
    for (const rule of info.incomplete) manual.add(rule);
  }
  await page.setViewportSize(original);
}
const manual = new Set<string>();

async function coldStarts(browser: Browser) {
  if (name !== 'chromium') return;
  const times: number[] = [];
  for (let i = 0; i < 20; i++) {
    stage('cold sign-in ' + (i + 1));
    const page = await screen(browser, 1280, true);
    try {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Network.enable');
      await cdp.send('Network.emulateNetworkConditions', {
        offline: false,
        latency: 50,
        downloadThroughput: 1250000,
        uploadThroughput: 1250000,
      });
      const start = performance.now();
      await page.goto(origin, { waitUntil: 'commit' });
      await page
        .getByRole('button', { name: 'Sign In', disabled: false, exact: true })
        .waitFor();
      await page.getByLabel('Username', { exact: true }).waitFor();
      times.push(Math.round(performance.now() - start));
    } finally {
      await page.context().close();
    }
  }
  times.sort((a, b) => a - b);
  const p95 = times[Math.ceil(times.length * 0.95) - 1];
  console.log(
    JSON.stringify({
      coldStarts: times.length,
      p95ms: p95,
      maxMs: times.at(-1),
      mbps: 10,
      latencyMs: 50,
      artwork: 'unavailable',
    }),
  );
  check(p95 <= 3000, 'sign-in exceeded 3 s at p95');
}

async function signup(page: Page, username: string) {
  stage('sign up ' + username);
  const user = page.getByLabel('Username', { exact: true });
  const password = page.getByLabel('Password', { exact: true });
  await user.fill(username);
  await user.press('Tab');
  check(
    await password.evaluate((input) => input === document.activeElement),
    'Tab to password',
  );
  const secret = token();
  await password.fill(secret);
  await password.press('Enter');
  return secret;
}

// The disposable server blocks connection tests. Expose the Plex editor
// only in this page so we can check the request before it is rejected.
async function connectionConsent(page: Page) {
  await page.route(
    origin + '/api/v1/setup',
    async (route) => {
      const response = await route.fetch();
      const setup: SetupStatus = await response.json();
      setup.services.find((s) => s.name === 'Plex')!.connection = {
        url: '',
        managed: false,
        locked: false,
        allowHttp: false,
      };
      await route.fulfill({ response, json: setup });
    },
    { times: 1 },
  );
  await signup(page, 'operator');
  await activate(page, 'Continue');
  await activate(page, 'Plex');
  stage('public domain approval');
  const host = page.getByLabel('Hostname or IP Address');
  const secret = page.getByLabel('Plex token', { exact: true });
  const approval = page.getByLabel(/Allow public HTTPS/);
  await host.fill('https://Music.Example.com');
  check(
    (await page.getByLabel('Port', { exact: true }).inputValue()) === '443',
    'HTTPS proxy port',
  );
  check(!(await approval.isChecked()), 'private DNS by default');
  await approval.check();
  await secret.fill(token());
  await page.getByLabel('URL Base', { exact: true }).fill('/library');
  check(
    !(await approval.isChecked()) && !(await secret.inputValue()),
    'edit clears consent and token',
  );
  await approval.check();
  await secret.fill(token());
  const response = page.waitForResponse(origin + '/api/v1/setup/connection');
  await activate(page, 'Test connection');
  const rejected = await response;
  const data = rejected.request().postDataJSON();
  check(
    rejected.status() === 403 &&
      data.publicHost === 'music.example.com' &&
      data.url === 'https://music.example.com/library' &&
      data.allowHttp === '0',
    'public consent matches the tested HTTPS name',
  );
  check(!(await secret.inputValue()), 'test clears token');
  await activate(page, 'Back');
}

async function walk(
  browser: Browser,
  server: Awaited<ReturnType<typeof beta>>,
) {
  const admin = await screen(browser, 1280);
  const sidebar = admin.locator('aside nav');
  stage('first sign-in');
  await admin.goto(origin);
  await button(admin, 'Create administrator').waitFor();
  await scan(admin, 'registration');
  await connectionConsent(admin);
  await server.control('down');
  await activate(admin, 'Test connection');
  await admin
    .getByRole('alert')
    .filter({ hasText: 'Cannot read Lidarr settings' })
    .waitFor();
  await server.control('up');
  await activate(admin, 'Reload setup');
  await activate(admin, 'Test connection');
  await button(admin, 'Save Lidarr').waitFor();
  await scan(admin, 'Lidarr setup');
  await activate(admin, 'Save Lidarr');
  await text(admin, 'Lidarr settings saved.');
  await admin.getByRole('button', { name: /Review$/ }).click();
  await activate(admin, 'Finish and open Users');
  await activate(admin, 'Create invitation');
  const code = await admin.locator('.people-code code').innerText();
  await activate(admin, 'Hide code');
  await admin.locator('.inbox-bell').click();
  await activate(admin, 'Alert settings');
  await admin.getByLabel('Hold delay in minutes').fill('0');
  await activate(admin, 'Save notification settings');
  await text(admin, 'Notification settings saved.');

  const member = await screen(browser, 390);
  await member.goto(origin);
  await activate(member, 'Use an invitation');
  await member.getByLabel('Invitation code', { exact: true }).fill(code);
  const listenerPassword = await signup(member, 'listener');
  await member.locator('.music-card').first().waitFor();
  await scan(member, 'Discover');
  // Exercise explicit provider selection against a browser fixture. The
  // server integration tests separately drive the real client with fake HTTP.
  let searched = 0;
  const searchPath = origin + '/api/v1/metadata/search';
  const matchPath = origin + '/api/v1/metadata/match';
  const mock = { headers: { 'cache-control': 'no-store' } };
  await member.route(searchPath, async (route) => {
    if (route.request().method() === 'GET')
      return route.fulfill({ ...mock, json: { enabled: true } });
    searched++;
    check(
      route.request().postDataJSON().query === 'Winter Sky',
      'explicit MusicBrainz query',
    );
    return route.fulfill({
      ...mock,
      json: { shelves: [{ title: 'Albums', items: [catalogAlbum] }] },
    });
  });
  await member.route(matchPath, async (route) => {
    const { group, artist } = route.request().postDataJSON();
    check(
      !!catalogAlbum &&
        group === catalogAlbum.mbid &&
        artist === catalogAlbum.artistMbid,
      'release group and artist',
    );
    return route.fulfill({ ...mock, json: catalogAlbum });
  });
  const title = member.getByRole('searchbox', { name: 'Search music' });
  await title.fill('Winter Sky');
  const catalog = member.waitForResponse(origin + '/api/v1/discover');
  await title.press('Enter');
  const catalogAlbum: Music = (await (await catalog).json()).shelves[0]
    .items[0];
  await member.locator('.music-card.album').first().waitFor();
  await scan(member, 'Request music');
  check(!searched, 'no implicit MusicBrainz search');
  await activate(member, 'Search MusicBrainz');
  await text(member, 'MusicBrainz results for “Winter Sky”');
  await member.locator('.music-card.album').first().click();
  const matched = member.getByRole('dialog', { name: 'Winter Sky' });
  await button(matched, 'Request album').waitFor();
  check(searched === 1, 'one MusicBrainz query');
  await activate(matched, 'Close album');
  await member.locator('dialog').waitFor({ state: 'detached' });
  await member.unroute(searchPath);
  await member.unroute(matchPath);
  await activate(member, 'Back');
  const search = title;
  await search.fill('No Matching Album');
  await search.press('Enter');
  await text(member, 'No matches');
  await scan(member, 'empty results', [320]);
  await search.fill('Winter Sky');
  await search.press('Enter');
  const first = member.locator('.music-card.album').filter({ hasText: '2020' });
  const other = member.locator('.music-card.album').filter({ hasText: '2022' });
  stage('shelf keyboard');
  await first.press('ArrowRight');
  check(
    await other.evaluate((el) => el === document.activeElement),
    'right arrow advances focus',
  );
  await member.keyboard.press('ArrowLeft');
  check(
    await first.evaluate(
      (el) =>
        el.matches(':focus-visible') &&
        getComputedStyle(el).outlineStyle !== 'none',
    ),
    'left arrow restores visible focus',
  );
  await member.keyboard.press('Enter');
  const dialog = member.getByRole('dialog', { name: 'Winter Sky' });
  await button(dialog, 'Request album').waitFor();
  check(
    await dialog.evaluate((el) => el.contains(document.activeElement)),
    'focus moved into dialog',
  );
  await scan(member, 'album dialog');
  stage('Escape restores album focus');
  await member.keyboard.press('Escape');
  // The browser hides a native dialog before dispatching close. Wait for
  // React to finish unmounting it before activating the same album again.
  await member.locator('dialog').waitFor({ state: 'detached' });
  check(
    await first.evaluate((el) => el === document.activeElement),
    'focus returned to album',
  );
  await member.keyboard.press('Enter');
  stage('reopen album');
  await dialog.waitFor();
  await activate(dialog, 'Request album');
  await dialog
    .getByRole('status')
    .filter({ hasText: 'Pending review' })
    .waitFor();
  await member.keyboard.press('Escape');
  await member.locator('dialog').waitFor({ state: 'detached' });
  const mobile = member.locator('nav.mobile');
  await activate(mobile, 'Requests');
  await member
    .locator('.request-card')
    .filter({ hasText: 'Pending review' })
    .waitFor();
  check(
    !(await button(member, 'Review queue').count()),
    'listener cannot review',
  );
  await scan(member, 'personal requests', [320, 1280]);
  await member.locator('.request-filter-menu summary').click();
  await scan(member, 'request filters', [320]);
  await member.locator('.request-filter-menu summary').click();
  await activate(sidebar, 'Users');
  await admin.getByText('Create a listener account', { exact: true }).click();
  const moderatorPassword = token();
  await admin.getByLabel('Login name').fill('reviewer');
  await admin.getByLabel('Initial password').fill(moderatorPassword);
  await activate(admin, 'Create listener');
  await activate(admin, 'Edit access for reviewer');
  await admin.getByLabel('Access preset').selectOption('moderator');
  await activate(admin, 'Review changes');
  await activate(admin, 'Save access');
  await text(admin, 'Access saved for reviewer.');
  const moderator = await screen(browser, 390);
  await moderator.goto(origin);
  await moderator.getByLabel('Username', { exact: true }).fill('reviewer');
  await moderator
    .getByLabel('Password', { exact: true })
    .fill(moderatorPassword);
  await activate(moderator, 'Sign In');
  await activate(moderator, '1 pending approval');
  await button(moderator, 'Approve').waitFor();
  await scan(moderator, 'review queue', [320, 390, 1280]);
  await activate(moderator, 'Approve');
  await activate(moderator, 'Confirm approval');
  await text(moderator, 'Request approved.');
  await moderator.context().close();
  await server.waitForHold();
  await activate(sidebar, 'Import Assistance');
  await activate(admin, 'Scan queue');
  const hold = admin.locator('.hold-card');
  await text(hold, 'Missing tracks');
  await text(hold, '5 / 6');
  await scan(admin, 'deluxe hold');
  await activate(member, 'Refresh');
  await text(member.locator('.tracking'), 'Import under review');
  await scan(member, 'listener hold');
  stage('restart');
  await server.control('restart');
  await admin.reload();
  await activate(sidebar, 'Import Assistance');
  await text(hold, 'Missing tracks');
  await server.control('down');
  await activate(hold, 'Recheck import');
  const alert = admin
    .getByRole('alert')
    .filter({ hasText: 'Previous progress was retained' });
  await alert.waitFor();
  await scan(admin, 'outage', [320, 1280]);
  await server.control('up');
  await activate(alert, 'Refresh');
  await server.control('correct');
  await activate(hold, 'Recheck import');
  await text(hold, 'Ready for review');
  await server.control('partial');
  await activate(hold, 'Recheck import');
  await text(hold, '5 / 6');
  await server.control('verify');
  await activate(hold, 'Recheck import');
  await text(hold, 'Verified import');
  await text(hold, '6 / 6');
  await activate(member, 'Refresh');
  await text(member.locator('.tracking'), 'Finished');
  await text(member.locator('.tracking'), 'In Lidarr · 6 of 6 tracks');
  await scan(member, 'verified request');
  await member.locator('.inbox-bell').click();
  await text(member, 'Verified import');
  const result = await server.control('status');
  check(
    result.searches === 1 && result.monitors === 1 && result.attempts === 2,
    'single scoped submission',
  );

  // Use a second tab in the same browser profile to sign the operator out.
  // The original tab must remove the card before a listener signs in.
  const second = await admin.context().newPage();
  await second.goto(origin);
  await activate(second, 'Account menu');
  await activate(second, 'Sign out');
  stage('cross-tab sign-out');
  await button(admin, 'Sign In').waitFor();
  await button(second, 'Sign In').waitFor();
  check(!(await hold.count()), 'stale staff evidence after logout');
  await admin.getByLabel('Username', { exact: true }).fill('listener');
  await admin.getByLabel('Password', { exact: true }).fill(listenerPassword);
  await activate(admin, 'Sign In');
  stage('listener after administrator');
  await button(sidebar, 'Requests').waitFor();
  await button(second.locator('aside nav'), 'Requests').waitFor();
  await second.goto(origin + '/ready');
  await second.goBack();
  await admin.reload();
  for (const page of [admin, second]) {
    await button(page.locator('aside nav'), 'Requests').waitFor();
    check(
      !(await button(page, 'Import Assistance').count()) &&
        !(await page.locator('.hold-card').count()),
      'staff controls after account switch',
    );
  }
  console.log(
    JSON.stringify({ sharedProfile: 'logout, switch, Back, reload' }),
  );
}

async function checkCover(container: Locator, label: string) {
  stage(label);
  const photo = container.locator('.cover img').first();
  await photo.scrollIntoViewIfNeeded();
  const fits = await photo.evaluate(async (image) => {
    if (!(image instanceof HTMLImageElement)) return false;
    await image.decode();
    const area = image.parentElement!.getBoundingClientRect();
    const rect = image.getBoundingClientRect();
    return (
      image.naturalWidth > image.naturalHeight &&
      area.width > 0 &&
      getComputedStyle(image).objectFit === 'cover' &&
      rect.x <= area.x + 1 &&
      rect.y <= area.y + 1 &&
      rect.right >= area.right - 1 &&
      rect.bottom >= area.bottom - 1
    );
  });
  check(fits, label);
}
async function parity(browser: Browser) {
  const page = await screen(browser, 1280);
  const nav = page.locator('aside nav');
  stage('selected server registration');
  await page.goto(origin);
  await signup(page, 'parity');
  await activate(page, 'Test connection');
  await activate(page, 'Save Lidarr');
  await text(page, 'Lidarr settings saved.');
  await page.getByRole('button', { name: /Review$/ }).click();
  await activate(page, 'Finish and open Users');
  await page
    .getByText('Permissions and role defaults', { exact: true })
    .click();
  await scan(page, 'people and permissions', [320, 1280]);
  await activate(page, 'Import Users');
  await activate(page, 'Load Plex users');
  await page.getByText('Alice', { exact: true }).first().waitFor();
  await scan(page, 'import users', [320, 1280]);
  await activate(page, 'Close import');
  await activate(page, 'Create invitation');
  const invite = await page.locator('.people-code code').innerText();
  await activate(page, 'Hide code');
  await activate(nav, 'Discover');
  const card = page
    .locator('.music-card.album')
    .filter({ hasText: 'Library Session' })
    .first();
  await card.getByRole('img', { name: 'In Plex' }).waitFor();
  check(
    !(await page.getByLabel('Music library', { exact: true }).count()),
    'one catalog without provider switching',
  );
  await page
    .locator('.music-card.album')
    .filter({ hasText: 'Morning Light' })
    .getByRole('img', { name: 'In Plex' })
    .waitFor();
  await checkCover(
    page.locator('.music-card.album'),
    'album art fills its frame',
  );
  await scan(page, 'unified discover', [390, 1280]);
  await page.setViewportSize({ width: 390, height: 900 });
  await activate(page.locator('nav.mobile'), 'More');
  await scan(page, 'mobile menu', [390]);
  await activate(page.locator('nav.mobile'), 'More');
  await page.setViewportSize({ width: 1280, height: 900 });
  await activate(page, 'Account menu');
  await scan(page, 'profile menu', [1280]);
  await page.keyboard.press('Escape');
  await card.click();
  await page.getByText(/In Plex. This copy/).waitFor();
  await activate(page, 'Close album');
  await page.locator('dialog').waitFor({ state: 'detached' });
  for (const name of ['Albums', 'Artists', 'Discover']) {
    await activate(nav, name);
    if (name === 'Artists')
      await checkCover(
        page.locator('.music-card.artist'),
        'artist portrait fills its frame',
      );
    await page
      .locator(name === 'Artists' ? '.music-card.artist' : '.music-card.album')
      .first()
      .waitFor();
  }
  const search = page.getByRole('searchbox', { name: 'Search music' });
  await search.fill('Winter Sky');
  await search.press('Enter');
  await page.locator('.music-card.album').filter({ hasText: '2020' }).click();
  await button(page, 'Request album').waitFor();
  await activate(page, 'Save to watchlist');
  await button(page, 'Remove from watchlist').waitFor();
  await scan(page, 'album and watchlist', [320, 1280]);
  const url = page.url();
  check(url.includes('#discover/'), 'stable album link');
  const other = await page.context().newPage();
  await other.goto(url);
  await button(other, 'Request album').waitFor();
  await scan(other, 'album page', [320, 1280]);
  await other.close();
  await activate(page, 'Close album');
  await page.locator('dialog').waitFor({ state: 'detached' });
  await activate(page, 'Back');
  stage('listener requests missing music from Plex');
  const listener = await screen(browser, 390);
  await listener.goto(origin);
  await activate(listener, 'Use an invitation');
  await listener.getByLabel('Invitation code', { exact: true }).fill(invite);
  await signup(listener, 'musicfan');
  await listener.locator('.music-card.album').first().waitFor();
  const query = listener.getByRole('searchbox', { name: 'Search music' });
  await query.fill('Winter Sky');
  await query.press('Enter');
  await listener
    .locator('.music-card.album')
    .filter({ hasText: '2020' })
    .click();
  const detail = listener.getByRole('dialog', { name: 'Winter Sky' });
  await activate(detail, 'Request album');
  await detail
    .getByRole('status')
    .filter({ hasText: 'Pending review' })
    .waitFor();
  await checkCover(detail, 'dialog artwork fills its frame');
  await scan(listener, 'Plex request', [390, 1280]);
  await activate(detail, 'Close album');
  await listener.locator('dialog').waitFor({ state: 'detached' });
  await listener
    .locator('.music-card.album')
    .filter({ hasText: '2020' })
    .getByRole('img', { name: 'Pending review' })
    .waitFor();
  await scan(listener, 'request badge', [390, 1280]);
  await activate(listener, 'Back');
  await listener.getByRole('img', { name: 'In Plex' }).first().waitFor();
  await checkCover(
    listener.locator('.request-recents'),
    'recent request cover fills its frame',
  );
  await activate(listener.locator('nav.mobile'), 'Requests');
  await checkCover(
    listener.locator('.request-emblem'),
    'request thumbnail fills its frame',
  );
  await scan(listener, 'request with artwork', [390, 1280]);
  await listener.context().close();
  await page.locator('.customize summary').click();
  await activate(page, 'Move down Recent requests');
  await activate(page, 'Save layout');
  await text(page, 'Discover updated.');
  await scan(page, 'custom shelves', [320, 1280]);
  await activate(page, 'Account menu');
  await activate(page.locator('.profile-menu'), 'Watchlist');
  await text(page, 'Winter Sky');
  await scan(page, 'saved music', [320, 1280]);
  await activate(page.locator('aside'), 'Service health');
  await page.locator('.readiness').waitFor();
  await scan(page, 'service health', [320, 1280]);
  await activate(nav, 'Settings');
  for (const label of [
    'General',
    'Users',
    'Plex',
    'Services',
    'Metadata Providers',
    'Network',
    'Notifications',
    'Jobs & Cache',
    'Logs',
    'About',
  ]) {
    const tab = page
      .locator('.settings-tabs')
      .getByRole('link', { name: label, exact: true });
    stage('settings ' + label);
    await tab.click();
    await page.locator('main .loading').first().waitFor({ state: 'hidden' });
    if (label === 'Plex') {
      await page
        .locator('.platform-tools')
        .getByRole('link', { name: 'Manage Users' })
        .waitFor();
    }
    await scan(page, 'settings ' + label, [320, 1280]);
  }
  await activate(page, 'Account menu');
  await activate(page.locator('.profile-menu'), 'My profile');
  await page.getByLabel('Display name').fill('Music fan');
  await page.getByLabel('Language', { exact: true }).selectOption('es');
  await activate(page, 'Save profile');
  await button(nav, 'Descubrir').waitFor();
  await scan(page, 'Spanish profile', [320, 1280]);
  await page.getByLabel('Idioma', { exact: true }).selectOption('ar');
  await activate(page, 'Guardar perfil');
  await button(nav, 'استكشف').waitFor();
  await scan(page, 'RTL profile', [320, 1280]);
  await activate(nav, 'استكشف');
  await page.locator('.music-card.album').first().waitFor();
  await scan(page, 'RTL discover', [320, 1280]);
  await page.context().close();
}
async function main() {
  const browser = await engine.launch({ headless: true });
  try {
    console.log(
      JSON.stringify({
        engine: name,
        version: browser.version(),
        axe: axe.version,
      }),
    );
    stage('start fixture');
    const sample = await beta(true, true);
    try {
      await parity(browser);
    } finally {
      await sample.stop();
    }
    const server = await beta(true);
    try {
      await walk(browser, server);
      await coldStarts(browser);
      check(!pageErrors, 'uncaught browser errors');
      check(!external, 'unexpected external request');
    } finally {
      await server.stop();
    }
  } finally {
    await browser.close();
  }
}
try {
  await main();
} catch (error) {
  failures++;
  const line =
    error instanceof Error
      ? error.stack?.match(/beta-browser\.mts:\d+:\d+/)?.[0]
      : undefined;
  console.error(
    JSON.stringify({
      step,
      line,
      reason:
        error instanceof Error && error.name === 'TimeoutError'
          ? 'timeout'
          : 'execution failed',
      responses: diagnostics.slice(-8),
    }),
  );
}
console.log(
  JSON.stringify({
    scans,
    manual: [...manual],
    pageErrors,
    external,
    failures,
  }),
);
if (failures) process.exitCode = 1;
