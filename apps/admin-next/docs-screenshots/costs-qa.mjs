/**
 * Local Costs-page acceptance captures, not browser tests or published docs shots.
 * Photographs the page against the real mock server (`pnpm run admin:dev:mock`):
 * each chart range, the overview metrics and breakdowns, the list's filters and
 * rows, the chart tooltip, the list's purged and deleted record links with the
 * tooltip open, a filter that matches nothing, and the desktop sidebar. The
 * billing-filter scenes run only after (the baseline has no billing filter).
 * Pass
 * the mock's two loopback URLs (it prints both). Same scene names pair
 * `before/` with `after/`.
 *
 *   node docs-screenshots/costs-qa.mjs after http://127.0.0.1:5273 http://127.0.0.1:<fixture> [out] [zh-CN]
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

/** The first response to one API path whose query carries `params` (null values match anything), parsed. */
async function answer(page, pathname, params) {
  const response = await page.waitForResponse((candidate) => {
    const url = new URL(candidate.url());
    return (
      url.pathname === pathname &&
      Object.entries(params).every(([key, value]) => value === null || url.searchParams.get(key) === value)
    );
  });
  assert(response.ok(), `${pathname} answered HTTP ${response.status()}`);
  return response.json();
}

/**
 * Waits for the route, the theme and the fonts. A Costs route also waits for
 * the page's own summary and list responses and returns them, so the steps
 * below aim at what is on screen. The waits run in one `Promise.all` with the
 * navigation: a step that throws first leaves no rejection unhandled.
 */
async function open(page, path, colorScheme) {
  const route = new URL(path, baseURL).searchParams;
  const costs = path.startsWith('/costs')
    ? Promise.all([
        answer(page, '/api/costs/summary', { range: route.get('range') ?? '7d' }),
        answer(page, '/api/costs', {
          role: route.get('role'),
          billing: route.get('billing'),
          model: route.get('model'),
        }),
      ])
    : null;
  const [responses] = await Promise.all([
    costs,
    (async () => {
      await page.goto(path);
      await expect(page.locator('[data-route-error]')).toHaveCount(0);
      await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
    })(),
  ]);
  await page.waitForLoadState('networkidle');
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  return responses === null ? null : { summary: responses[0], list: responses[1] };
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
      for (const range of ['7d', '24h', '14d', '30d']) {
        await open(page, range === '7d' ? '/costs' : `/costs?range=${range}`, colorScheme);
        await shot(`page-${range}`, page, { fullPage: true });
      }
      const { summary } = await open(page, '/costs?range=7d', colorScheme);
      const overview = page.locator('section').first();
      const entries = page.locator('section[aria-labelledby="costs-entries-title"]');
      await shot('overview', overview);
      await shot('breakdown', overview.locator(':scope > div').last());
      // The list with its filters and token/cache columns.
      await shot('entries', entries);
      if (phase === 'after') {
        for (const billing of ['paid', 'free']) {
          const { list } = await open(page, `/costs?billing=${billing}`, colorScheme);
          assert(list.total > 0 && list.items.length > 0, `billing=${billing} returned no rows`);
          for (const item of list.items) {
            if (billing === 'paid') {
              assert(item.cost > 0, `billing=paid returned a row with cost ${item.cost}`);
            } else {
              assert(item.cost === 0, `billing=free returned a row with cost ${item.cost}`);
            }
          }
          await shot(`billing-${billing}`, entries);
        }
      }
      // The tooltip of the second-to-last day (its spend, charges and purposes): the
      // pointer goes to the middle of that day's band inside the plot area, which the
      // grid spans right of the Y axis, and the heading must name that day.
      const target = summary.series.length - 2;
      const grid = overview.locator('.recharts-cartesian-grid');
      await grid.scrollIntoViewIfNeeded();
      const plot = await grid.boundingBox();
      assert(plot !== null && target >= 0);
      const heading = await page.evaluate(
        ({ start, timeZone, language }) =>
          new Intl.DateTimeFormat(language, { weekday: 'short', month: 'short', day: 'numeric', timeZone }).format(
            new Date(start),
          ),
        { start: summary.series[target].start, timeZone: summary.timezone, language },
      );
      await page.mouse.move(plot.x + (plot.width * (target + 0.5)) / summary.series.length, plot.y + plot.height * 0.6);
      const tooltip = overview.locator('.recharts-tooltip-wrapper');
      await expect(tooltip).toBeVisible();
      await expect(tooltip).toContainText(heading);
      await shot('chart-tooltip', overview);
      await page.mouse.move(0, 0);
      // The oldest agent charges outlived their invocations; image attempts outlived their generations.
      for (const role of ['agent', 'image_generation']) {
        const { list: firstPage } = await open(page, `/costs?role=${role}`, colorScheme);
        const list = entries;
        // The page size is whatever the list itself asked for.
        const lastPage = Math.max(1, Math.ceil(firstPage.total / firstPage.limit));
        const pagination = list.locator('nav');
        const next = pagination.locator('> button').last();
        for (let index = 1; index < lastPage; index += 1) {
          const [response] = await Promise.all([
            page.waitForResponse((candidate) => {
              const url = new URL(candidate.url());
              return (
                url.pathname === '/api/costs' && url.searchParams.get('offset') === String(index * firstPage.limit)
              );
            }),
            next.click(),
          ]);
          assert(response.ok(), `cost page offset ${index * firstPage.limit} failed`);
          await expect(pagination.locator('[aria-current="page"]')).toHaveText(String(index + 1));
          await expect(pagination).not.toHaveAttribute('aria-busy', 'true');
        }
        const gone = list.locator('table [aria-disabled="true"]').last();
        await expect(gone).toBeVisible();
        await gone.scrollIntoViewIfNeeded();
        await gone.hover();
        await expect(page.getByRole('tooltip')).toBeVisible();
        await shot(`gone-${role}`, page);
      }
      // Filters that match nothing say so, rather than claiming nothing was ever charged.
      await page.mouse.move(0, 0);
      const { list: unmatched } = await open(page, '/costs?model=no-such-model', colorScheme);
      assert.equal(unmatched.total, 0);
      await shot('empty-filtered', entries);
      await context.close();
    }
  }
} finally {
  await browser.close();
}
