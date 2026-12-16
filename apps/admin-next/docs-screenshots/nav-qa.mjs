/**
 * Local navigation acceptance captures, not browser tests or published docs shots.
 * Photographs the desktop sidebar with every group expanded against the real mock
 * server (`pnpm run admin:dev:mock`), in light and dark, so a regrouping or a
 * renamed entry shows as one image per locale. Pass the mock's two loopback URLs
 * (it prints both). Same file names pair `before/` with `after/`; `compare` puts
 * each pair side by side in `compare/`.
 *
 *   node docs-screenshots/nav-qa.mjs before http://127.0.0.1:5273 http://127.0.0.1:<fixture> [out] [zh-CN,en]
 *   node docs-screenshots/nav-qa.mjs after  http://127.0.0.1:5273 http://127.0.0.1:<fixture> [out] [zh-CN,en]
 *   node docs-screenshots/nav-qa.mjs compare [out]
 */
import { strict as assert } from 'node:assert';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, expect } from '@playwright/test';

const LANGUAGES = ['zh-CN', 'en', 'de-DE', 'ar'];
const DEFAULT_OUTPUT = join(tmpdir(), 'surowan-nav-qa');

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

/** Opens every collapsed group in the sidebar; a group that opens may not move the others out of reach. */
async function expandAll(sidebar) {
  const collapsed = sidebar.locator('nav [aria-expanded="false"]');
  for (let remaining = await collapsed.count(); remaining > 0; remaining = await collapsed.count()) {
    await collapsed.first().click();
    await expect(collapsed).toHaveCount(remaining - 1);
  }
}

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
    for (const language of languages) {
      for (const colorScheme of ['light', 'dark']) {
        // Tall enough that every group fits expanded without the sidebar scrolling.
        const context = await browser.newContext({
          baseURL,
          timezoneId: 'Asia/Shanghai',
          viewport: { width: 1440, height: 2000 },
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
        await page.goto('/');
        await expect(page.locator('[data-route-error]')).toHaveCount(0);
        await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
        await page.waitForLoadState('networkidle');
        await page.evaluate(async () => {
          await document.fonts.ready;
        });
        const sidebar = page.locator('aside').first();
        await expandAll(sidebar);
        // The last click leaves its group hovered; park the pointer over the page instead.
        await page.mouse.move(1400, 1990);
        const path = join(root, ['sidebar-expanded', colorScheme, language, 'png'].join('.'));
        await sidebar.screenshot({ path, animations: 'disabled', caret: 'hide' });
        console.log(path);
        await context.close();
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
