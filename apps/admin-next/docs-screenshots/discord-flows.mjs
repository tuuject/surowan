/**
 * Local Discord-host interaction recordings, not browser tests or published docs shots.
 * Records one video per flow against the real mock server (started with
 * `E2E_DISCORD=1`, see `discord-qa.mjs`), plus a still of every state it reaches,
 * so a reviewer can watch the flows instead of reading about them.
 *
 *   E2E_DISCORD=1 E2E_SEED_LOCALE=zh-CN pnpm run admin:dev:mock
 *   node apps/admin-next/docs-screenshots/discord-flows.mjs http://127.0.0.1:5273 http://127.0.0.1:PORT <output> [flow ...]
 *
 * Flows (add one by adding an entry to `FLOWS`; each is one video, kept under half a minute):
 *   token     save a new bot token, then clear it
 *   statuses  walk the connection through every state and photograph the page
 *   chats     add a channel, edit its model, switch it to @mention-only, switch its group memory on, remove it
 *
 * Files go to `<output>/flows/<flow>.webm` and `<output>/flows/<flow>.<step>.png`. The script only
 * talks to the two loopback origins and never touches the checkout.
 */
import { strict as assert } from 'node:assert';
import { mkdir, rename, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, expect } from '@playwright/test';
import { resources } from '../src/locales/resources.ts';

const [frontend, backend, outputArg = join(tmpdir(), 'surowan-discord-qa'), ...wanted] = process.argv.slice(2);
const language = process.env.FLOW_LOCALE ?? 'zh-CN';
assert(Object.hasOwn(resources, language), 'FLOW_LOCALE must be zh-CN, en, de-DE or ar');
const text = resources[language].translation;

function loopbackOrigin(value) {
  const url = new URL(value);
  assert(url.protocol === 'http:' && url.hostname === '127.0.0.1', 'Use only the local admin:dev:mock fixture');
  return url.origin;
}

const baseURL = loopbackOrigin(frontend);
const fixtureURL = loopbackOrigin(backend);
const output = join(resolve(outputArg), 'flows');
const SNOWFLAKE = '1122334455667788999';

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

async function hook(name, body) {
  const response = await fetch(new URL(`/__e2e/${name}`, fixtureURL), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  assert(response.ok, `${name} answered ${response.status}`);
}

/** A beat between steps, so the recording can be followed. */
const pause = (page, ms = 700) => page.waitForTimeout(ms);

async function still(page, flow, step) {
  await page.screenshot({ path: join(output, `${flow}.${step}.png`), animations: 'disabled', caret: 'hide' });
}

const FLOWS = {
  async token(page) {
    const copy = text.pages.discord;
    await hook('discord-connection', { status: 'connected' });
    await page.goto('/discord');
    await expect(page.getByRole('heading', { name: copy.title })).toBeVisible();
    await still(page, 'token', '1-before');
    // A new key: the value goes to the keychain and only its name stays in the file.
    const token = page.locator('#discord-token');
    await token.fill('MTIzNDU2Nzg5MDEyMzQ1Njc4.Gabcde.not-a-real-token-value');
    await pause(page);
    await still(page, 'token', '2-filled');
    await page.getByRole('button', { name: copy.save, exact: true }).click();
    await expect(page.getByText(copy.saved)).toBeVisible();
    await pause(page, 1200);
    await still(page, 'token', '3-saved');
    await page.getByRole('button', { name: copy.clear, exact: true }).click();
    await expect(page.getByRole('alertdialog')).toBeVisible();
    await pause(page);
    await still(page, 'token', '4-clear-dialog');
    await page.getByRole('button', { name: copy.clearConfirm, exact: true }).click();
    await expect(page.getByText(copy.cleared)).toBeVisible();
    await pause(page, 1200);
    await still(page, 'token', '5-cleared');
    // Clearing twice is fine: the clear button is disabled once there is no token.
    await expect(page.getByRole('button', { name: copy.clear, exact: true })).toBeDisabled();
  },

  async statuses(page) {
    const states = [
      ['disabled', { status: 'disabled' }],
      ['connected', { status: 'connected' }],
      ['network-error', { status: 'network_error' }],
      ['unauthorized', { status: 'config_error', reason: 'unauthorized' }],
      ['token-unreadable', { status: 'config_error', reason: 'token_unreadable' }],
      ['intent-missing', { status: 'config_error', reason: 'intent_missing' }],
      ['gateway-refused', { status: 'config_error', reason: 'gateway_refused' }],
    ];
    for (const [name, body] of states) {
      await hook('discord-connection', body);
      await page.goto('/discord');
      await expect(page.getByRole('heading', { name: text.pages.discord.title })).toBeVisible();
      await pause(page, 500);
      await still(page, 'statuses', name);
      // The same state reaches the warnings page and the overview card.
      if (body.status === 'network_error' || body.status === 'config_error') {
        await page.goto('/warnings');
        await expect(page.getByRole('main')).toBeVisible();
        await pause(page, 500);
        await still(page, 'statuses', `${name}-warning`);
      }
    }
    await hook('discord-connection', { status: 'connected' });
  },

  async chats(page) {
    const chats = text.pages.chats;
    await page.goto('/chats?host=discord');
    await expect(page.getByRole('heading', { name: chats.allowlistTitle })).toBeVisible();
    await still(page, 'chats', '1-list');
    // Add a channel by its Snowflake: a string all the way, never read as a number.
    await page.getByRole('button', { name: chats.addChat, exact: true }).first().click();
    await page.getByLabel(chats.discordChatIdLabel).fill(SNOWFLAKE);
    await pause(page);
    await still(page, 'chats', '2-add-dialog');
    await page.getByRole('button', { name: chats.saveChat, exact: true }).click();
    await expect(page.getByText(SNOWFLAKE).first()).toBeVisible();
    await pause(page, 1200);
    await still(page, 'chats', '3-added');

    const row = page.getByRole('row').filter({ hasText: SNOWFLAKE }).first();
    // `at_only`: only an @mention opens a batch.
    await row.getByRole('button', { name: chats.moreActions }).click();
    await page.getByRole('menuitem', { name: chats.editActiveHours }).click();
    await page.getByRole('radio', { name: chats.modeAtOnly }).check();
    await pause(page);
    await still(page, 'chats', '4-at-only');
    await page.getByRole('button', { name: text.common.save, exact: true }).click();
    await expect(page.getByRole('dialog')).toBeHidden();
    await pause(page, 1200);
    await still(page, 'chats', '5-at-only-saved');

    // Group memory.
    await row.getByRole('button', { name: chats.moreActions }).click();
    await page.getByRole('menuitem', { name: chats.editGroupMemory }).click();
    await page.getByLabel(chats.groupMemoryEnable).check();
    await pause(page);
    await still(page, 'chats', '6-group-memory');
    await page.getByRole('button', { name: text.common.save, exact: true }).click();
    await expect(page.getByRole('dialog')).toBeHidden();
    await pause(page, 1200);

    // Remove it again.
    await row.getByRole('button', { name: chats.moreActions }).click();
    await page.getByRole('menuitem', { name: chats.remove }).click();
    await pause(page);
    await still(page, 'chats', '7-remove-dialog');
    await page.getByRole('button', { name: chats.removeConfirm, exact: true }).click();
    await expect(page.getByText(SNOWFLAKE)).toHaveCount(0);
    await pause(page, 1200);
    await still(page, 'chats', '8-removed');
  },
};

const names = wanted.length === 0 ? Object.keys(FLOWS) : wanted;
for (const name of names) {
  assert(Object.hasOwn(FLOWS, name), `Unknown flow: ${name}`);
}

await mkdir(output, { recursive: true });
const browser = await chromium.launch();
try {
  const setup = await browser.newContext({ baseURL });
  await signIn(await setup.newPage());
  const storageState = await setup.storageState();
  await setup.close();
  for (const name of names) {
    const videoDir = join(output, `.video-${name}`);
    const context = await browser.newContext({
      baseURL,
      timezoneId: 'UTC',
      viewport: { width: 1280, height: 800 },
      colorScheme: 'light',
      locale: language,
      reducedMotion: 'reduce',
      storageState,
      recordVideo: { dir: videoDir, size: { width: 1280, height: 800 } },
    });
    await context.route('**/*', (route) =>
      new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort(),
    );
    await context.addInitScript(
      ({ language }) => {
        localStorage.setItem('admin-language', language);
        localStorage.setItem('admin-theme', 'light');
      },
      { language },
    );
    const page = await context.newPage();
    const problems = [];
    page.on('console', (message) => {
      if (message.type() === 'error') {
        problems.push(`console: ${message.text()}`);
      }
    });
    page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
    try {
      await FLOWS[name](page);
      console.log(`ok ${name}`);
    } catch (error) {
      console.log(`FAILED ${name}: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`);
      await page.screenshot({ path: join(output, `${name}.failure.png`) }).catch(() => undefined);
      process.exitCode = 1;
    } finally {
      await context.close();
      const [video] = await readdir(videoDir);
      if (video !== undefined) {
        await rename(join(videoDir, video), join(output, `${name}.webm`));
      }
      for (const problem of problems) {
        console.log(`  ${name} ${problem}`);
      }
    }
  }
} finally {
  await browser.close();
}
