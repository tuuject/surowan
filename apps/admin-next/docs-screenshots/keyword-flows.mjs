/**
 * Local before/after stills of the trigger keyword surfaces, not browser tests or published docs shots.
 * Photographs the same scenes against any running mock server, so one checkout's script can capture both
 * the integration branch and a feature branch and the files pair up by name:
 *
 *   E2E_DISCORD=1 E2E_SEED_LOCALE=zh-CN pnpm run admin:dev:mock
 *   node apps/admin-next/docs-screenshots/keyword-flows.mjs http://127.0.0.1:5273 http://127.0.0.1:PORT <output> [scene ...]
 *
 * Scenes (each is one PNG, `<output>/<scene>.png`):
 *   telegram-page           the Telegram page, full height
 *   discord-page            the Discord page, full height
 *   telegram-chats          the Telegram allowlist with the seeded group's row expanded
 *   telegram-group-dialog   the seeded group's participation dialog as it opens
 *   telegram-group-custom   the same dialog switched to custom active periods
 *   discord-channel-dialog  the seeded `releases` channel's participation dialog (no explicit-only override,
 *                           so the keyword editor shows)
 *
 * Selectors match by pattern instead of by locale key, so a renamed menu item or dialog title on either
 * side does not break the pairing. Chinese only (zh-CN, so `FLOW_LOCALE` does not apply), desktop 1280x800,
 * light theme, UTC, reduced motion. The script only talks to the two loopback origins and never touches
 * the checkout.
 */
import { mkdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium, expect } from '@playwright/test';
import { DOCS_IDS } from '../e2e/server-docs-ids.ts';
import { DISCORD_RELEASES } from '../e2e/server-discord.ts';
import { assert, baseURL, settled, signIn, watch } from './discord-flows/kit.mjs';

const [, , outputArg, ...wanted] = process.argv.slice(2);
assert(outputArg !== undefined, 'Pass the frontend, the backend and an output directory');
const output = resolve(outputArg);
/** The docs seed's group Chat; `E2E_SEED_LOCALE` adds it. */
const GROUP = DOCS_IDS.groupChatHostId.toString();
const PARTICIPATION_ITEM = /活跃|关键词|唤醒|active hours|keyword/i;
const CUSTOM_RADIO = /自定义活跃时段|custom (?:active )?periods/i;
const ADD_PERIOD = /添加时段|add period/i;
/** A panel both revisions render once the host view loaded: a read error shows an alert instead. */
const BUCKET_PANEL = /消息批次|message batches/i;
const ROW_DETAILS = /展开或收起行详情|toggle row details/i;

async function hostPage(page, path) {
  await page.goto(path);
  await settled(page);
  await expect(page.getByRole('heading', { name: BUCKET_PANEL })).toBeVisible();
}

async function shoot(page, scene, target = page, options = {}) {
  await target.screenshot({ path: join(output, `${scene}.png`), animations: 'disabled', caret: 'hide', ...options });
  console.log(`ok ${scene}`);
}

async function openParticipation(page, path, needle) {
  await page.goto(path);
  await settled(page);
  const row = page.locator('tbody tr:visible').filter({ hasText: needle }).first();
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: /更多操作|more actions/i }).click();
  await page.getByRole('menuitem', { name: PARTICIPATION_ITEM }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await page.waitForTimeout(400);
  return dialog;
}

const SCENES = {
  async 'telegram-page'(page) {
    await hostPage(page, '/telegram');
    await shoot(page, 'telegram-page', page, { fullPage: true });
  },
  async 'discord-page'(page) {
    await hostPage(page, '/discord');
    await shoot(page, 'discord-page', page, { fullPage: true });
  },
  async 'telegram-chats'(page) {
    await page.goto('/chats');
    await settled(page);
    const row = page.locator('tbody tr:visible').filter({ hasText: GROUP }).first();
    await expect(row).toBeVisible();
    const expand = row.getByRole('button', { name: ROW_DETAILS });
    await expand.click();
    await expect(expand).toHaveAttribute('aria-expanded', 'true');
    await page.waitForTimeout(300);
    await shoot(page, 'telegram-chats', page, { fullPage: true });
  },
  async 'telegram-group-dialog'(page) {
    const dialog = await openParticipation(page, '/chats', GROUP);
    await shoot(page, 'telegram-group-dialog', dialog);
  },
  async 'telegram-group-custom'(page) {
    const dialog = await openParticipation(page, '/chats', GROUP);
    await dialog.getByRole('radio', { name: CUSTOM_RADIO }).check();
    await expect(dialog.getByRole('button', { name: ADD_PERIOD })).toBeVisible();
    await shoot(page, 'telegram-group-custom', dialog);
  },
  async 'discord-channel-dialog'(page) {
    const dialog = await openParticipation(page, '/chats?host=discord', DISCORD_RELEASES);
    await shoot(page, 'discord-channel-dialog', dialog);
  },
};

const names = wanted.length === 0 ? Object.keys(SCENES) : wanted;
for (const name of names) {
  assert(Object.hasOwn(SCENES, name), `Unknown scene: ${name}`);
}
await mkdir(output, { recursive: true });
// A failed run must not leave an earlier run's PNG to be paired as if this run took it, even when the
// browser or the sign-in fails before the first scene.
await Promise.all(names.map((name) => rm(join(output, `${name}.png`), { force: true })));
const browser = await chromium.launch();
try {
  const setup = await browser.newContext({ baseURL });
  await signIn(await setup.newPage());
  const storageState = await setup.storageState();
  await setup.close();
  for (const name of names) {
    const context = await browser.newContext({
      baseURL,
      timezoneId: 'UTC',
      viewport: { width: 1280, height: 800 },
      colorScheme: 'light',
      locale: 'zh-CN',
      reducedMotion: 'reduce',
      storageState,
    });
    await context.route('**/*', (route) =>
      new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort(),
    );
    await context.addInitScript(() => {
      localStorage.setItem('admin-language', 'zh-CN');
      localStorage.setItem('admin-theme', 'light');
    });
    const page = await context.newPage();
    watch(page);
    try {
      await SCENES[name](page);
    } catch (error) {
      console.log(`FAILED ${name}: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`);
      process.exitCode = 1;
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
}
