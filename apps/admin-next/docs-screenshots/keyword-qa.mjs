/**
 * Local QA recordings of the Admin Panel's trigger-keyword surfaces, not browser tests or published
 * docs shots. Records one video per flow against the running mock server, plus stills of the states
 * it reaches and `note ...` observations, so a reviewer can watch the flows without reading the code.
 *
 *   E2E_DISCORD=1 E2E_SEED_LOCALE=zh-CN pnpm run admin:dev:mock
 *   node apps/admin-next/docs-screenshots/keyword-qa.mjs http://127.0.0.1:5273 http://127.0.0.1:PORT <output> [flow ...]
 *
 * Every flow starts from the mock's seed state (empty global and per-Chat keywords, seeded group
 * modes) and the whole run restores that state at the end, including when a flow fails. Files go to
 * `<output>/flows/<flow>.webm` and `<output>/flows/<flow>.<step>.png`; the script only talks to the
 * two loopback origins and never touches the checkout.
 *
 * Flows (one video each, kept under half a minute, desktop 1280x800 light zh-CN unless noted):
 *   tg-chat-keywords   Telegram group ("版本发布组") participation dialog: add with Enter and the Add button,
 *                      try empty / spaces / exact duplicate / case-insensitive duplicate, remove a chip,
 *                      leave a pending draft and save (asserting the PUT body carries only trigger_keywords),
 *                      reopen and save unchanged (no PUT, dialog closes), expand the row for the keyword
 *                      summary, compare saved/active through the API, and check add-button layout
 *   tg-ask-only        with group keywords present, edit the chips and leave a draft, switch to "/ask only"
 *                      and see the editor hidden with the inactive hint, save and reopen with edits kept in
 *                      the API, switch back to unrestricted, clear the keywords and save
 *   tg-global-keywords Telegram page "Trigger keywords" panel: add two, discard, type a draft only and
 *                      discard it (enabled and cleared), save Wake with a pending draft, check a case-insensitive
 *                      duplicate keeps Save disabled and Discard enabled, hold a draft while another editor
 *                      saves a newer list (409 alert, draft kept, Discard syncs to the server list), check the
 *                      group dialog's inherited global tags, then clear and save
 *   tg-file-written    Telegram mixed save with a fail-next-config-apply hook: a held read-back locks the form
 *                      until release and a later save uses the recovered revision; a failed read-back
 *                      shows recovery-needed, preserves the draft through a failed Reload, then Reload applies it
 *   discord-keywords   Discord page global panel: verify the description no longer mentions captions,
 *                      add/remove/save/reload/clear; seeded Discord channel dialog starts in @mention-only,
 *                      switch to unrestricted to add/remove/save, reopen, switch to @mention-only to hide
 *                      the editor, save, then clear and restore the seeded mode
 *   edge-cases         300-character keyword without spaces at 1280 and 390 (chips wrap, remove button stays
 *                      in the viewport), 15 keywords wrapping, phone 390x844 /telegram, /discord and
 *                      participation dialog (no horizontal overflow, Add visible and clickable), cancel
 *                      discarding a dialog draft, double-clicking Save
 */
import { mkdir, rename } from 'node:fs/promises';
import { chromium } from '@playwright/test';
import { flows as chatFlows } from './keyword-qa/chats.mjs';
import { flows as discordFlows } from './keyword-qa/discord.mjs';
import { flows as edgeFlows } from './keyword-qa/edge-cases.mjs';
import { flows as fileWrittenFlows } from './keyword-qa/file-written.mjs';
import {
  apiState,
  assert,
  baseURL,
  captureBaseline,
  colorScheme,
  join,
  language,
  notes,
  output,
  prepareFlow,
  restoreBaseline,
  signIn,
  state,
  stem,
  viewport,
  wanted,
  watch,
} from './keyword-qa/kit.mjs';
import { flows as telegramFlows } from './keyword-qa/telegram.mjs';

const FLOWS = { ...chatFlows, ...telegramFlows, ...discordFlows, ...edgeFlows, ...fileWrittenFlows };

const names = wanted.length === 0 ? Object.keys(FLOWS) : wanted;
for (const name of names) {
  assert(Object.hasOwn(FLOWS, name), `Unknown flow: ${name}`);
}

await mkdir(output, { recursive: true });
const browser = await chromium.launch();
try {
  const setup = await browser.newContext({ baseURL });
  const setupPage = await setup.newPage();
  await signIn(setupPage);
  const storageState = await setup.storageState();
  const baseline = await captureBaseline(setupPage);
  console.log(`baseline ${JSON.stringify(baseline)}`);
  try {
    for (const name of names) {
      await prepareFlow(name, setupPage);
      const videoDir = join(output, `.video-${stem(name)}`);
      const context = await browser.newContext({
        baseURL,
        timezoneId: 'UTC',
        viewport,
        colorScheme,
        locale: language,
        reducedMotion: 'reduce',
        storageState,
        recordVideo: { dir: videoDir, size: viewport },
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
      watch(page);
      const problems = [];
      state.writes = [];
      notes.length = 0;
      state.currentFlow = name;
      state.startedAt = Date.now();
      page.on('console', (message) => {
        if (message.type() === 'error') {
          problems.push(`console: ${message.text()}`);
        }
      });
      page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
      page.on('response', (response) => {
        const url = new URL(response.url());
        if (url.pathname.startsWith('/api/') && response.status() >= 400) {
          problems.push(`response: ${response.status()} ${response.request().method()} ${url.pathname}${url.search}`);
        }
      });
      page.on('request', (request) => {
        if (request.method() !== 'GET') {
          state.writes.push(`${request.method()} ${new URL(request.url()).pathname}${new URL(request.url()).search}`);
        }
      });
      try {
        await FLOWS[name](page);
        console.log(`ok ${stem(name)}`);
      } catch (error) {
        console.log(`FAILED ${stem(name)}: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`);
        await page.screenshot({ path: join(output, `${stem(name)}.failure.png`) }).catch(() => undefined);
        process.exitCode = 1;
      } finally {
        const recording = page.video();
        await context.close();
        try {
          const recorded = await recording?.path();
          if (recorded !== undefined) {
            await rename(recorded, join(output, `${stem(name)}.webm`));
          }
        } catch (error) {
          console.log(`  ${stem(name)} recording not saved: ${error instanceof Error ? error.message : String(error)}`);
        }
        for (const note of notes) {
          console.log(`  note ${note}`);
        }
        for (const problem of problems) {
          console.log(`  ${stem(name)} ${problem}`);
        }
      }
    }
  } finally {
    try {
      const restored = await restoreBaseline(setupPage);
      const finalState = await apiState(setupPage);
      console.log(`cleanup restored ${JSON.stringify(restored)}`);
      console.log(`final state ${JSON.stringify(finalState)}`);
    } catch (error) {
      console.log(`cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    }
    await setup.close();
  }
} finally {
  await browser.close();
}
