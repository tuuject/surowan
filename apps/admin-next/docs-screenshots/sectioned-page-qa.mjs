/**
 * Local SectionedPage acceptance captures, not browser tests or published docs shots.
 * Photographs every settings page that was moved onto the `components/sectioned-page`
 * skeleton against the real mock server (`pnpm run admin:dev:mock`), so a before/after
 * pair shows the two-column layout, the scrollspy, the sticky section menu on a phone and
 * the floating action bar. Pass the mock's two loopback URLs (it prints both). Same file
 * names pair `before/` with `after/`; `compare` puts each pair side by side in `compare/`.
 *
 *   node docs-screenshots/sectioned-page-qa.mjs before http://127.0.0.1:5273 http://127.0.0.1:<fixture> [out]
 *   node docs-screenshots/sectioned-page-qa.mjs after  http://127.0.0.1:5273 http://127.0.0.1:<fixture> [out]
 *   node docs-screenshots/sectioned-page-qa.mjs compare [out]
 *
 * Output: `<out>/<phase>/page-<page>.<device>.<theme>.zh-CN.png` for every page, plus
 * `<out>/<phase>/state-<scene>.<device>.<theme>.zh-CN.png` for the interaction scenes.
 * The default output is `~/.cache/surowan-qa/admin-sectioned-page`.
 */
import { strict as assert } from 'node:assert';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, expect } from '@playwright/test';
import { resources } from '../src/locales/resources.ts';

const LOCALE = 'zh-CN';
const DEFAULT_OUTPUT = join(homedir(), '.cache', 'surowan-qa', 'admin-sectioned-page');
const DEVICES = { desktop: { width: 1440, height: 1000 }, phone: { width: 390, height: 844 } };
const THEMES = ['light', 'dark'];

/** Page routes, the h1 each one shows, and what must have loaded before the shot. */
const PAGES = [
  { name: 'harness', title: (t) => t.layout.nav.harness, ready: (t) => t.harness.groups.budget.title },
  {
    name: 'telegram',
    title: (t) => t.pages.telegram.title,
    ready: (t) => t.pages.telegram.bucketTitle,
    // The keychain query is independent of the page query: until it answers, the secret-source selector is hidden.
    readyLabel: (t) => t.common.secret.sourceLabel,
  },
  {
    name: 'discord',
    title: (t) => t.pages.discord.title,
    ready: (t) => t.pages.telegram.botMessagesTitle,
    readyLabel: (t) => t.common.secret.sourceLabel,
  },
  {
    name: 'decision-gate',
    title: (t) => t.layout.nav.decisionGate,
    ready: (t) => t.decisionGate.behaviourTitle,
    readyLabel: (t) => t.common.secret.sourceLabel,
  },
  { name: 'image-settings', title: (t) => t.image.settings.title, ready: (t) => t.image.settings.enablePanelTitle },
  {
    name: 'settings',
    title: (t) => t.layout.nav.settings,
    ready: (t) => t.models.settings.adminCredentials,
    // The config-file button renders only once the config-status query has answered.
    readyButton: (t) => t.models.settings.applyConfigFile,
  },
  {
    name: 'developer',
    title: (t) => t.layout.nav.developer,
    ready: (t) => t.models.developer.debugTitle,
    // The models.dev section mounts only after the developer query has answered.
    readyHeading: (t) => t.models.developer.modelsDevTitle,
  },
  { name: 'search-settings', title: (t) => t.search.title, ready: (t) => t.search.switchTitle },
  // The control: a single-section page that must not grow a section list.
  { name: 'preferences', title: (t) => t.layout.nav.preferences, ready: (t) => t.pages.preferences.displayTitle },
];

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

async function openContext(browser, baseURL, storageState, viewport, theme) {
  const context = await browser.newContext({
    baseURL,
    timezoneId: 'Asia/Shanghai',
    viewport,
    colorScheme: theme,
    locale: LOCALE,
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
    { language: LOCALE, colorScheme: theme },
  );
  return context;
}

async function settle(page, title, ready) {
  await expect(page.locator('[data-route-error]')).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1, name: title, exact: true })).toBeVisible();
  // The h1 renders before the settings data arrives; wait for a heading inside a loaded section.
  await expect(page.getByRole('heading', { name: ready, exact: true }).first()).toBeVisible();
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
}

/** settle, plus whatever else a page's own queries gate: a labelled control, a button or another section. */
async function settlePage(page, entry, catalog) {
  await settle(page, entry.title(catalog), entry.ready(catalog));
  if (entry.readyLabel !== undefined) {
    await expect(page.getByLabel(entry.readyLabel(catalog), { exact: true }).first()).toBeVisible();
  }
  if (entry.readyButton !== undefined) {
    await expect(page.getByRole('button', { name: entry.readyButton(catalog), exact: true }).first()).toBeEnabled();
  }
  if (entry.readyHeading !== undefined) {
    await expect(page.getByRole('heading', { name: entry.readyHeading(catalog), exact: true }).first()).toBeVisible();
  }
}

async function shot(page, root, scene, device, theme, fullPage) {
  const path = join(root, [scene, device, theme, LOCALE, 'png'].join('.'));
  await page.screenshot({ path, fullPage, animations: 'disabled', caret: 'hide' });
  console.log(path);
}

async function capture(phase, frontend, backend, output) {
  const baseURL = loopbackOrigin(frontend);
  const fixtureURL = loopbackOrigin(backend);
  const catalog = resources[LOCALE].translation;
  const root = join(output, phase);
  await mkdir(root, { recursive: true });
  const browser = await chromium.launch();
  try {
    const setup = await browser.newContext({ baseURL });
    await signIn(await setup.newPage(), fixtureURL);
    const storageState = await setup.storageState();
    await setup.close();

    for (const [device, viewport] of Object.entries(DEVICES)) {
      for (const theme of THEMES) {
        const context = await openContext(browser, baseURL, storageState, viewport, theme);
        const page = await context.newPage();
        for (const entry of PAGES) {
          await page.goto(`/${entry.name}`);
          await settlePage(page, entry, catalog);
          await shot(page, root, `page-${entry.name}`, device, theme, true);
        }
        await context.close();
      }
    }

    // Interaction scenes, one desktop-light page each: the marks and the bar, a jump, and the
    // phone's section dropdown.
    const context = await openContext(browser, baseURL, storageState, DEVICES.desktop, 'light');
    const page = await context.newPage();
    const { harness } = catalog;
    const label = harness.fields.max_concurrency.label;

    await page.goto('/harness');
    await settle(page, catalog.layout.nav.harness, harness.groups.budget.title);
    // An unsaved change: the section's mark and the floating bar.
    await page.getByLabel(label, { exact: true }).fill('5');
    await expect(page.getByText(harness.pending_other.replace('{{count}}', '1'), { exact: true })).toBeVisible();
    await shot(page, root, 'state-harness-dirty', 'desktop', 'light', false);

    // An invalid value: the section's error mark replaces the changed dot.
    await page.getByLabel(label, { exact: true }).fill('x');
    await expect(page.getByText(harness.invalid, { exact: true })).toBeVisible();
    await shot(page, root, 'state-harness-invalid', 'desktop', 'light', false);

    // A jump from the wide section list to the last section: the heading must actually land in view and take
    // focus, not merely be marked current.
    const sections = page.locator('main').getByRole('navigation').getByRole('button');
    const lastHeading = page.getByRole('heading', { name: harness.groups.proactiveReply.title, exact: true });
    await sections.last().click();
    await expect(sections.last()).toHaveAttribute('aria-current', 'location');
    await expect(lastHeading).toBeInViewport();
    await expect(lastHeading).toBeFocused();
    await shot(page, root, 'state-harness-jump-last', 'desktop', 'light', false);
    await context.close();

    // The phone layout's sticky section dropdown, open.
    const phone = await openContext(browser, baseURL, storageState, DEVICES.phone, 'light');
    const phonePage = await phone.newPage();
    await phonePage.goto('/harness');
    await settle(phonePage, catalog.layout.nav.harness, harness.groups.budget.title);
    await phonePage.locator('main').locator('button[role="combobox"]').click();
    await expect(phonePage.getByRole('listbox')).toBeVisible();
    await shot(phonePage, root, 'state-harness-menu-open', 'phone', 'light', false);
    await phone.close();
  } finally {
    await browser.close();
  }
}

async function compare(output) {
  const beforeDir = join(output, 'before');
  const afterDir = join(output, 'after');
  const compareDir = join(output, 'compare');
  await mkdir(compareDir, { recursive: true });
  const before = new Set(await readdir(beforeDir));
  const names = (await readdir(afterDir)).filter((name) => name.endsWith('.png') && before.has(name)).sort();
  const escapeHtml = (value) =>
    value.replace(
      /[&<>"']/g,
      (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character],
    );
  const browser = await chromium.launch();
  try {
    for (const name of names) {
      const cell = (label, dir) =>
        `<figure><figcaption>${escapeHtml(label)}</figcaption><img src="${escapeHtml(pathToFileURL(join(dir, name)).href)}"></figure>`;
      const html = `<!doctype html><meta charset="utf-8"><style>
        body{margin:0;padding:16px;background:#888;font:600 14px system-ui;color:#fff}
        h1{margin:0 0 12px;font-size:14px}
        .row{display:flex;gap:16px;align-items:flex-start}
        figure{margin:0}figcaption{margin-bottom:6px}
        img{display:block;max-width:none;border:1px solid #000}
      </style><h1>${escapeHtml(name)}</h1><div class="row">${cell('before', beforeDir)}${cell('after', afterDir)}</div>`;
      const htmlPath = join(compareDir, `${name}.html`);
      await writeFile(htmlPath, html);
      const page = await browser.newPage({ viewport: { width: 800, height: 800 } });
      await page.goto(pathToFileURL(htmlPath).href);
      await page.waitForLoadState('load');
      const path = join(compareDir, name);
      await page.screenshot({ path, fullPage: true });
      await page.close();
      console.log(path);
    }
  } finally {
    await browser.close();
  }
}

const [phase, ...rest] = process.argv.slice(2);
if (phase === 'compare') {
  const [output = DEFAULT_OUTPUT] = rest;
  await compare(resolve(output));
} else {
  assert(phase === 'before' || phase === 'after', 'Choose before, after or compare');
  const [frontend, backend, output = DEFAULT_OUTPUT] = rest;
  await capture(phase, frontend, backend, resolve(output));
}
