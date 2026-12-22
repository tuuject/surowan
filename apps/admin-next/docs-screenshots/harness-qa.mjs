/**
 * Local Harness-page acceptance captures, not browser tests or published docs shots.
 * Photographs each settings group of the Harness page against the real mock
 * server. Pass the mock's two loopback URLs to shoot either revision without
 * writing into the checkout; the same group names pair `before/` with `after/`.
 */
import { strict as assert } from 'node:assert';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect } from '@playwright/test';
import { resources } from '../src/locales/resources.ts';

const GROUPS = ['budget', 'send', 'rateLimits', 'context', 'proactiveReply'];

const [phase, frontend, backend, output = join(tmpdir(), 'surowan-harness-qa'), language = 'zh-CN', toggle] =
  process.argv.slice(2);

function loopbackOrigin(value) {
  const url = new URL(value);
  assert(url.protocol === 'http:' && url.hostname === '127.0.0.1', 'Use only the local admin:dev:mock fixture');
  return url.origin;
}

assert(phase === 'before' || phase === 'after', 'Choose before or after');
assert(Object.hasOwn(resources, language), 'Choose zh-CN or en');
const baseURL = loopbackOrigin(frontend);
const fixtureURL = loopbackOrigin(backend);
const { harness } = resources[language].translation;
// Optional: a boolean field key whose switch is flipped for one extra
// `<group>-toggled` shot, showing the unsaved-change state without saving.
const toggleLabel = toggle === undefined ? undefined : harness.fields[toggle]?.label;
assert(toggle === undefined || toggleLabel !== undefined, `Unknown Harness field: ${toggle}`);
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
        timezoneId: 'UTC',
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
      await page.goto('/harness');
      await expect(page.locator('[data-route-error]')).toHaveCount(0);
      await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
      await page.evaluate(async () => {
        await document.fonts.ready;
      });

      async function shot(scene, section) {
        await section.scrollIntoViewIfNeeded();
        const path = join(root, [scene, device, colorScheme, language, 'png'].join('.'));
        await section.screenshot({ path, animations: 'disabled', caret: 'hide' });
        console.log(path);
      }

      for (const group of GROUPS) {
        // The baseline revision marks sections with `data-form-section`, the migrated one with
        // `data-page-section`; the same script photographs both.
        const section = page.locator(`[data-form-section="${group}"], [data-page-section="${group}"]`);
        await expect(section.getByRole('heading', { name: harness.groups[group].title, exact: true })).toBeVisible();
        await shot(group, section);
      }
      if (toggleLabel !== undefined) {
        const control = page.getByRole('switch', { name: toggleLabel, exact: true });
        const section = page.locator('[data-form-section], [data-page-section]').filter({ has: control });
        await expect(control).not.toBeChecked();
        await control.click();
        await expect(control).toBeChecked();
        const group =
          (await section.getAttribute('data-form-section')) ?? (await section.getAttribute('data-page-section'));
        await shot(`${group}-toggled`, section);
      }
      await context.close();
    }
  }
} finally {
  await browser.close();
}
