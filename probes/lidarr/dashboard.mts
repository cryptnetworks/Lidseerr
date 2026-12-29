// Optional second view of the verified editions.py delivery stages.
// No screenshots, traces, request bodies or browser exception text in CI.
import { chromium, type Page } from 'playwright';

export async function dashboard(
  stage: string,
  origin: string,
  passwords: Record<string, string>,
) {
  if (
    process.env.LIDSEERR_BETA_BROWSER !== '1' ||
    origin !== 'http://127.0.0.1:5056' ||
    !['hold', 'corrected', 'partial', 'finished', 'restart'].includes(stage)
  )
    throw Error('Unexpected delivery dashboard target.');
  const done = stage === 'finished' || stage === 'restart';
  const widths = [1280, 390];
  let step = 'launch',
    unexpected = false;
  function require(condition: boolean) {
    if (!condition) throw Error();
  }
  async function layout(page: Page, width: number) {
    await page.setViewportSize({ width, height: 900 });
    require(
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise(requestAnimationFrame);
        return document.documentElement.scrollWidth <= innerWidth + 1;
      }),
    );
  }
  try {
    const browser = await chromium.launch({ headless: true });
    try {
      for (const role of ['operator', 'listener']) {
        step = role + ' sign-in';
        const context = await browser.newContext({
          viewport: { width: 1280, height: 900 },
          reducedMotion: 'reduce',
          serviceWorkers: 'block',
        });
        context.setDefaultTimeout(8000);
        await context.route('**/*', (route) => {
          const request = route.request();
          const url = new URL(request.url());
          if (
            url.origin === origin &&
            (request.method() === 'GET' ||
              (request.method() === 'POST' &&
                ['/api/v1/login', '/api/v1/discover'].includes(url.pathname)))
          )
            return route.continue();
          unexpected = true;
          return route.abort();
        });
        const page = await context.newPage();
        page.on('pageerror', () => {
          unexpected = true;
        });
        await page.goto(origin);
        await page.getByLabel('Username', { exact: true }).fill(role);
        await page
          .getByLabel('Password', { exact: true })
          .fill(passwords[role]);
        await page
          .getByRole('button', { name: 'Sign In', exact: true })
          .click();
        const nav = page.locator('aside nav');
        if (role === 'operator') {
          step = 'administrator dashboard';
          await nav.getByRole('button', { name: 'Import Assistance' }).click();
          if (done)
            await page.getByRole('button', { name: /^Verified · 1$/ }).click();
          const card = page.locator('.hold-card');
          await card.getByText('Request #42', { exact: true }).waitFor();
          for (const width of widths) {
            step = 'administrator layout ' + width;
            await layout(page, width);
            const field = async (label: string, value: string) => {
              step = 'administrator ' + label + ' ' + width;
              const match = card
                .locator('.hold-evidence > div')
                .filter({
                  has: page.locator('dt', { hasText: label }),
                })
                .locator('dd');
              require(
                (await match.isVisible()) &&
                  (await match.textContent())?.trim().toLowerCase() === value,
              );
            };
            await field('Detected edition', 'deluxe');
            if (stage === 'hold') {
              await field('Monitored edition', 'standard');
              await field('Mapped tracks', '5 / 6');
              await card.getByText('Missing tracks', { exact: true }).waitFor();
            }
            if (stage === 'corrected') {
              await field('Mapped tracks', '6 / 6');
              await card
                .getByText('Ready for review', { exact: true })
                .waitFor();
            }
            if (stage === 'partial') await field('Imported tracks', '5 / 6');
            if (done) {
              await field('Monitored edition', 'deluxe');
              await field('Imported tracks', '6 / 6');
            }
            step = 'administrator state ' + width;
            require(
              (await card
                .getByText('Verified import', { exact: true })
                .isVisible()) === done,
            );
            require(
              (await card
                .getByRole('button', { name: 'Recheck import' })
                .isVisible()) === !done,
            );
          }
        } else {
          step = 'listener permissions';
          await nav.getByRole('button', { name: 'My Requests' }).click();
          const denied = await context.request.get(origin + '/api/v1/holds', {
            maxRedirects: 0,
          });
          require(denied.status() === 403);
          require(
            !(await nav
              .getByRole('button', { name: 'Import Assistance' })
              .count()),
          );
          const card = page.locator('.request-card');
          await card.getByRole('heading', { name: 'Silent Test' }).waitFor();
          for (const width of widths) {
            step = 'listener layout ' + width;
            await layout(page, width);
            step = 'listener state ' + width;
            const status = card.locator('.tracking');
            require(
              await status
                .getByText(done ? 'Finished' : 'Import under review', {
                  exact: true,
                })
                .isVisible(),
            );
            require(
              !(await card
                .locator('.request-target,.request-actions,.hold-evidence')
                .count()),
            );
            require(
              !/Mapped tracks|Detected edition|Missing tracks|Recheck import|Review import/.test(
                await card.innerText(),
              ),
            );
            if (done)
              require(
                await status
                  .getByText('In Lidarr · 6 of 6 tracks', { exact: true })
                  .isVisible(),
              );
          }
        }
        await context.close();
      }
      step = 'browser isolation';
      require(!unexpected);
      console.log(
        'Chromium dashboard verified',
        stage,
        '1280 and 390, administrator and listener',
      );
    } finally {
      await browser.close();
    }
  } catch {
    throw Error('Delivery dashboard failed at ' + stage + ' / ' + step);
  }
}
