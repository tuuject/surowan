/**
 * Local language acceptance captures, not browser tests or published docs shots.
 * Photographs, against the real mock server (`pnpm run admin:dev:mock`), the
 * header language menu open in each panel language, and the landing page for a
 * browser whose stored `admin-language` is a language the panel no longer offers
 * (`de-DE`, `ar`), so a change to the language list or to the fallback shows as
 * one image per scene. Pass the mock's two loopback URLs (it prints both). Same
 * file names pair `before/` with `after/`; `nav-qa.mjs compare` puts each pair
 * side by side.
 *
 *   node docs-screenshots/language-qa.mjs before http://127.0.0.1:5273 http://127.0.0.1:<fixture> [out]
 *   node docs-screenshots/language-qa.mjs after  http://127.0.0.1:5273 http://127.0.0.1:<fixture> [out]
 *   node docs-screenshots/nav-qa.mjs compare [out]
 */
import { strict as assert } from 'node:assert';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, expect } from '@playwright/test';
import { resources } from '../src/locales/resources.ts';

const DEFAULT_OUTPUT = join(tmpdir(), 'surowan-language-qa');
const RETIRED = ['de-DE', 'ar'];

function loopbackOrigin(value) {
  const url = new URL(value);
  assert(url.protocol === 'http:' && url.hostname === '127.0.0.1', 'Use only the local admin:dev:mock fixture');
  return url.origin;
}

async function signIn(page, fixtureURL) {
  const response = await fetch(new URL('/__e2e/pairing-create?purpose=web&ttl=300', fixtureURL), { method: 'POST' });
  assert(response.ok);
  const { code } = await response.json();
  await page.goto('/');
  await page.getByTestId('auth-switch-to-code').click();
  await page.locator('input[autocomplete="one-time-code"]').fill(code);
  await page.locator('button[type="submit"]').click();
  await expect(page.getByRole('main')).toBeVisible();
}

/** A signed-in page with `admin-language` preset to `stored`; the browser itself reports `en-US`. */
async function openWith(browser, baseURL, storageState, stored) {
  const context = await browser.newContext({
    baseURL,
    timezoneId: 'Asia/Shanghai',
    viewport: { width: 1440, height: 900 },
    colorScheme: 'light',
    locale: 'en-US',
    reducedMotion: 'reduce',
    storageState,
  });
  await context.route('**/*', (route) =>
    new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort(),
  );
  await context.addInitScript((stored) => {
    localStorage.setItem('admin-language', stored);
    localStorage.setItem('admin-theme', 'light');
  }, stored);
  const page = await context.newPage();
  await page.goto('/');
  await expect(page.locator('[data-route-error]')).toHaveCount(0);
  await expect(page.getByRole('main')).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  return { context, page };
}

async function capture(phase, frontend, backend, output) {
  const baseURL = loopbackOrigin(frontend);
  const fixtureURL = loopbackOrigin(backend);
  const root = join(output, phase);
  await mkdir(root, { recursive: true });
  const browser = await chromium.launch();
  try {
    const setup = await browser.newContext({ baseURL });
    await signIn(await setup.newPage(), fixtureURL);
    const storageState = await setup.storageState();
    await setup.close();

    for (const language of Object.keys(resources)) {
      const { context, page } = await openWith(browser, baseURL, storageState, language);
      await page
        .getByRole('button', { name: resources[language].translation.layout.switchLanguage, exact: true })
        .click();
      await expect(page.getByRole('menu')).toBeVisible();
      const path = join(root, ['language-menu', language, 'png'].join('.'));
      await page.screenshot({ path, animations: 'disabled', caret: 'hide' });
      console.log(path);
      await context.close();
    }

    for (const stored of RETIRED) {
      const { context, page } = await openWith(browser, baseURL, storageState, stored);
      const path = join(root, ['stored', stored, 'png'].join('.'));
      await page.screenshot({ path, animations: 'disabled', caret: 'hide' });
      console.log(path);
      await context.close();
    }
  } finally {
    await browser.close();
  }
}

const [phase, frontend, backend, output = DEFAULT_OUTPUT] = process.argv.slice(2);
assert(phase === 'before' || phase === 'after', 'Choose before or after');
await capture(phase, frontend, backend, resolve(output));
