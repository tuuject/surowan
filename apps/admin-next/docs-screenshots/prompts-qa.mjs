/**
 * Local Prompts-page acceptance captures, not browser tests or published docs shots.
 * Photographs `/prompts` against the real mock server (`pnpm run admin:dev:mock`):
 * the global scope and the first Chat scope as full pages, light and dark, plus the
 * global scope at phone width. Pass the mock's two loopback URLs (it prints both).
 * Same scene names pair `before/` with `after/`; `compare` puts each pair side by
 * side in `compare/`. Scenes listed in `AFTER_ONLY` need UI the baseline lacks and
 * run only in the `after` phase.
 *
 *   node docs-screenshots/prompts-qa.mjs before http://127.0.0.1:5273 http://127.0.0.1:<fixture> [out] [zh-CN,en]
 *   node docs-screenshots/prompts-qa.mjs after  http://127.0.0.1:5273 http://127.0.0.1:<fixture> [out] [zh-CN,en]
 *   node docs-screenshots/prompts-qa.mjs compare [out]
 */
import { strict as assert } from 'node:assert';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, expect } from '@playwright/test';

const LANGUAGES = ['zh-CN', 'en', 'de-DE', 'ar'];
const DEFAULT_OUTPUT = join(tmpdir(), 'surowan-prompts-qa');
const DESKTOP = { width: 1456, height: 804 };
const PHONE = { width: 390, height: 844 };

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

/** Waits until the prompt editor and the version table have settled. */
async function settle(page) {
  await expect(page.locator('[data-route-error]')).toHaveCount(0);
  await expect(page.locator('.cm-content').first()).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
}

/** Selects the first Chat in the scope rail (the rail's first button is the global scope). */
async function openFirstChat(page) {
  const rail = page.getByRole('navigation').filter({ has: page.locator('button[aria-pressed]') });
  const scopes = rail.locator('button[aria-pressed]');
  await expect(scopes.nth(1)).toBeVisible();
  await scopes.nth(1).click();
  await expect(scopes.nth(1)).toHaveAttribute('aria-pressed', 'true');
}

function editorPanel(page) {
  return page.getByRole('region').filter({ has: page.locator('.cm-content') });
}

async function openVariableMenu(page) {
  await editorPanel(page).locator('button[aria-haspopup="menu"]').click();
  await expect(page.getByRole('menuitem', { name: /agent\.nickname/ })).toBeVisible();
}

/**
 * Each scene reaches one state from a fresh `/prompts` load. `fullPage` scenes
 * photograph the whole document so the sticky top bar never paints over a section.
 */
const SCENES = [
  { name: 'page-global', viewport: DESKTOP, fullPage: true, run: async () => {} },
  { name: 'page-chat', viewport: DESKTOP, fullPage: true, run: openFirstChat },
  { name: 'phone-global', viewport: PHONE, fullPage: true, run: async () => {} },
  { name: 'menu-global', viewport: DESKTOP, fullPage: false, run: openVariableMenu },
  {
    name: 'inserted-global',
    viewport: DESKTOP,
    fullPage: true,
    run: async (page) => {
      // The caret sits at the start of the seeded text, so an append fallback
      // (the editor forgetting its caret while the menu is open) fails the check.
      const editor = page.locator('.cm-content').first();
      const original = await editor.innerText();
      await editor.click();
      await page.keyboard.press('Control+Home');
      await openVariableMenu(page);
      await page.getByRole('menuitem', { name: /agent\.nickname/ }).click();
      await expect(editor).toBeFocused();
      await expect.poll(() => editor.innerText()).toBe(`{{ agent.nickname }}${original}`);
    },
  },
];
const AFTER_ONLY = new Set(['menu-global', 'inserted-global']);

async function capture(phase, frontend, backend, output, languages) {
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
    for (const scene of SCENES) {
      if (phase === 'before' && AFTER_ONLY.has(scene.name)) {
        continue;
      }
      for (const language of languages) {
        for (const colorScheme of ['light', 'dark']) {
          const context = await browser.newContext({
            baseURL,
            timezoneId: 'Asia/Shanghai',
            viewport: scene.viewport,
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
          await page.goto('/prompts');
          await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
          await settle(page);
          await scene.run(page);
          await settle(page);
          // Park the pointer away from any control so no hover state leaks into the shot.
          await page.mouse.move(scene.viewport.width - 2, scene.viewport.height - 2);
          const path = join(root, [scene.name, colorScheme, language, 'png'].join('.'));
          await page.screenshot({ path, fullPage: scene.fullPage, animations: 'disabled', caret: 'hide' });
          console.log(path);
          await context.close();
        }
      }
    }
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
  const browser = await chromium.launch();
  try {
    for (const name of names) {
      const cell = (label, dir) =>
        `<figure><figcaption>${label}</figcaption><img src="${pathToFileURL(join(dir, name)).href}"></figure>`;
      const html = `<!doctype html><meta charset="utf-8"><style>
        body{margin:0;padding:16px;background:#888;font:600 14px system-ui;color:#fff}
        h1{margin:0 0 12px;font-size:14px}
        .row{display:flex;gap:16px;align-items:flex-start}
        figure{margin:0}figcaption{margin-bottom:6px}
        img{display:block;max-width:none;border:1px solid #000}
      </style><h1>${name}</h1><div class="row">${cell('before', beforeDir)}${cell('after', afterDir)}</div>`;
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
  const [frontend, backend, output = DEFAULT_OUTPUT, languageList = 'zh-CN,en'] = rest;
  const languages = languageList.split(',');
  for (const language of languages) {
    assert(LANGUAGES.includes(language), `Choose from ${LANGUAGES.join(', ')}`);
  }
  await capture(phase, frontend, backend, resolve(output), languages);
}
