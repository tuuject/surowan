/**
 * Local Costs-page acceptance captures, not browser tests or published docs shots.
 * Photographs the page against the real mock server (`pnpm run admin:dev:mock`):
 * each chart range, the list's purged and deleted record links with the
 * tooltip open, and the desktop sidebar. Pass the mock's two loopback URLs; a
 * `before` run against a baseline checkout only takes the sidebar, since the
 * page itself does not exist there. Same scene names pair `before/` with `after/`.
 *
 *   node docs-screenshots/costs-qa.mjs after http://127.0.0.1:5173 http://127.0.0.1:<fixture> [out] [zh-CN]
 */
import { strict as assert } from 'node:assert';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect } from '@playwright/test';

const [phase, frontend, backend, output = join(tmpdir(), 'surowan-costs-qa'), language = 'zh-CN'] =
  process.argv.slice(2);
const LANGUAGES = ['zh-CN', 'en', 'de-DE', 'ar'];

function loopbackOrigin(value) {
  const url = new URL(value);
  assert(url.protocol === 'http:' && url.hostname === '127.0.0.1', 'Use only the local admin:dev:mock fixture');
  return url.origin;
}

assert(phase === 'before' || phase === 'after', 'Choose before or after');
assert(LANGUAGES.includes(language), `Choose one of ${LANGUAGES.join(', ')}`);
const baseURL = loopbackOrigin(frontend);
const fixtureURL = loopbackOrigin(backend);
const clock = new Date();

async function signIn(page) {
  const response = await fetch(new URL('/__e2e/pairing-create?purpose=web&ttl=300', fixtureURL), { method: 'POST' });
  assert(response.ok);
  const { code } = await response.json();
  await page.goto('/');
  await page.getByTestId('auth-switch-to-code').click();
  await page.locator('input[autocomplete="one-time-code"]').fill(code);
  await page.locator('button[type="submit"]').click();
  await expect(page.getByRole('main')).toBeVisible();
}

/** Waits for the route, the theme and the fonts, and for every summary/list request to answer. */
async function open(page, path, colorScheme) {
  const settled = path.startsWith('/costs')
    ? page.waitForResponse((response) => new URL(response.url()).pathname === '/api/costs/summary')
    : Promise.resolve();
  await page.goto(path);
  await expect(page.locator('[data-route-error]')).toHaveCount(0);
  await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
  await settled;
  await page.waitForLoadState('networkidle');
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
}

const root = join(output, phase);
await mkdir(root, { recursive: true });
const browser = await chromium.launch();
try {
  const setup = await browser.newContext({ baseURL });
  await signIn(await setup.newPage());
  const storageState = await setup.storageState();
  await setup.close();
  const viewports = { desktop: { width: 1440, height: 1000 }, phone: { width: 390, height: 844 } };
  for (const [device, viewport] of Object.entries(viewports)) {
    for (const colorScheme of ['light', 'dark']) {
      const context = await browser.newContext({
        baseURL,
        timezoneId: 'Asia/Shanghai',
        viewport,
        colorScheme,
        locale: language,
        reducedMotion: 'reduce',
        storageState,
      });
      await context.route('**/*', (route) =>
        new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort(),
      );
      await context.addInitScript(
        ({ language, colorScheme }) => {
          localStorage.setItem('admin-language', language);
          localStorage.setItem('admin-theme', colorScheme);
        },
        { language, colorScheme },
      );
      const page = await context.newPage();
      await page.clock.setFixedTime(clock);
      const shot = async (scene, target = page, options = {}) => {
        const path = join(root, [scene, device, colorScheme, language, 'png'].join('.'));
        await target.screenshot({ path, animations: 'disabled', caret: 'hide', ...options });
        console.log(path);
      };

      if (device === 'desktop') {
        await open(page, '/', colorScheme);
        await shot('sidebar', page.locator('aside').first());
      }
      if (phase === 'before') {
        await context.close();
        continue;
      }
      for (const range of ['7d', '24h', '30d']) {
        await open(page, range === '7d' ? '/costs' : `/costs?range=${range}`, colorScheme);
        await shot(`page-${range}`, page, { fullPage: true });
      }
      await open(page, '/costs?range=7d', colorScheme);
      const overview = page.locator('section').first();
      await shot('overview', overview);
      // The tooltip of the second-to-last day: its spend, calls and purposes.
      const plot = overview.locator('[role="img"]');
      const box = await plot.boundingBox();
      assert(box !== null);
      await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.6);
      await expect(overview.locator('.recharts-tooltip-wrapper')).toBeVisible();
      await shot('chart-tooltip', overview);
      await page.mouse.move(0, 0);
      // The oldest agent charges outlived their invocations; image attempts outlived their generations.
      for (const role of ['agent', 'image_generation']) {
        await open(page, `/costs?role=${role}`, colorScheme);
        const list = page.locator('section').nth(1);
        const total = await page.evaluate(
          async (role) => (await (await fetch(`/api/costs?role=${role}&limit=1`)).json()).total,
          role,
        );
        const lastPage = Math.max(1, Math.ceil(total / 25));
        if (lastPage > 1) {
          // Page buttons are named per language ("第 8 页"); their text is the bare number.
          await list
            .locator('nav li button')
            .filter({ hasText: new RegExp(`^${lastPage}$`) })
            .click();
          await page.waitForLoadState('networkidle');
        }
        const gone = list.locator('table [aria-disabled="true"]').last();
        await expect(gone).toBeVisible();
        await gone.scrollIntoViewIfNeeded();
        await gone.hover();
        await expect(page.getByRole('tooltip')).toBeVisible();
        await shot(`gone-${role}`, page);
      }
      await context.close();
    }
  }
} finally {
  await browser.close();
}
