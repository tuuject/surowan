/**
 * Local acceptance captures for the per-Chat bot command language setting.
 * Photographs the Chats settings page and its edit dialog against the real mock
 * server (`pnpm run admin:dev:mock`) in both panel locales, then pairs before
 * and after with `nav-qa.mjs compare`.
 *
 *   node docs-screenshots/chat-language-qa.mjs before http://127.0.0.1:5273 http://127.0.0.1:<fixture> [out]
 *   node docs-screenshots/chat-language-qa.mjs after  http://127.0.0.1:5273 http://127.0.0.1:<fixture> [out]
 *   node docs-screenshots/nav-qa.mjs compare ~/.cache/surowan-qa/bot-command-locales
 *
 * The mock must be started with `E2E_SEED_LOCALE=zh-CN`, which seeds the
 * target chat `-100555000111` (its title is `版本发布组`); the script selects
 * that chat by its stable Telegram ID through `/api/chats`. The default output
 * is `~/.cache/surowan-qa/bot-command-locales`.
 */
import { strict as assert } from 'node:assert';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, expect } from '@playwright/test';

const LANGUAGES = ['zh-CN', 'en'];
const DEFAULT_OUTPUT = join(homedir(), '.cache', 'surowan-qa', 'bot-command-locales');
const TARGET_CHAT_ID = '-100555000111';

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
      const context = await browser.newContext({
        baseURL,
        timezoneId: 'Asia/Shanghai',
        viewport: { width: 1440, height: 1000 },
        colorScheme: 'light',
        locale: language === 'zh-CN' ? 'zh-CN' : 'en-US',
        reducedMotion: 'reduce',
        storageState,
      });
      await context.route('**/*', (route) =>
        new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort(),
      );
      await context.addInitScript((value) => {
        localStorage.setItem('admin-language', value);
        localStorage.setItem('admin-theme', 'light');
      }, language);
      const page = await context.newPage();
      await page.goto('/chats');
      await expect(page.locator('[data-route-error]')).toHaveCount(0);
      await page.waitForLoadState('networkidle');
      await page.evaluate(async () => {
        await document.fonts.ready;
      });
      const version = (await page.getByTestId('app-version').innerText()).replace(/\s+/g, ' ').trim();
      console.log(`VERSION ${phase} ${language} ${version}`);

      const pagePath = join(root, `chats-page.${language}.png`);
      const pageImage = await page.screenshot({ fullPage: true, animations: 'disabled', caret: 'hide' });

      const view = await page.evaluate(async () => {
        const response = await fetch('/api/chats?host=telegram');
        if (!response.ok) {
          throw new Error(`GET /api/chats failed: ${response.status}`);
        }
        return response.json();
      });
      const target = view.items.find((item) => item.id === TARGET_CHAT_ID);
      assert(target !== undefined, `Start the mock with E2E_SEED_LOCALE=zh-CN so Chat ${TARGET_CHAT_ID} is seeded`);
      const row = page.locator(`table tbody tr:has([data-chat-id="${TARGET_CHAT_ID}"])`).first();
      await expect(row).toBeVisible();
      // The edit entry is a link to the Chat options page; the older build it
      // compares against opened a dialog instead.
      await row.locator('[data-testid="chat-edit"]').click();
      if (phase === 'before') {
        await expect(page.getByRole('dialog')).toBeVisible();
      } else {
        await expect(page).toHaveURL(new RegExp(`/chats/${TARGET_CHAT_ID.replace('-', '\\-')}`));
        await expect(page.getByRole('dialog')).toHaveCount(0);
      }
      await page.waitForLoadState('networkidle');
      await page.evaluate(async () => {
        await document.fonts.ready;
      });
      const languageControl = page.locator('#chat-language');
      if (phase === 'before') {
        // The older build keeps the language field inside the edit dialog.
        await expect(page.getByRole('dialog').locator('#chat-language')).toBeVisible();
      } else {
        await expect(languageControl).toBeVisible();
      }
      await writeFile(pagePath, pageImage);
      console.log(pagePath);
      const dialogPath = join(root, `chats-edit.${language}.png`);
      await page.screenshot({ path: dialogPath, fullPage: true, animations: 'disabled', caret: 'hide' });
      console.log(dialogPath);

      // On the feature build, also photograph the selected non-default value.
      if (phase === 'after') {
        await languageControl.selectOption('ja');
        const selectedPath = join(root, `chats-edit-selected.${language}.png`);
        await page.screenshot({ path: selectedPath, fullPage: true, animations: 'disabled', caret: 'hide' });
        console.log(selectedPath);
      }
      await context.close();
    }
  } finally {
    await browser.close();
  }
}

const [phase, frontend, backend, output = DEFAULT_OUTPUT] = process.argv.slice(2);
assert(phase === 'before' || phase === 'after', 'Choose before or after');
await capture(phase, frontend, backend, resolve(output), LANGUAGES);
