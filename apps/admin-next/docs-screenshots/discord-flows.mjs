/**
 * Local Discord-host interaction recordings, not browser tests or published docs shots.
 * Records one video per flow against the real mock server (started with
 * `E2E_DISCORD=1`, see `discord-qa.mjs`), plus a still of every state it reaches,
 * so a reviewer can watch the flows instead of reading about them.
 *
 *   E2E_DISCORD=1 E2E_SEED_LOCALE=zh-CN pnpm run admin:dev:mock
 *   node apps/admin-next/docs-screenshots/discord-flows.mjs http://127.0.0.1:5273 http://127.0.0.1:PORT <output> [flow ...]
 *
 * Flows (add one by adding an entry to the `flows` object of the module in `discord-flows/` it belongs with:
 * `connection.mjs`, `chats.mjs` or `pages.mjs`; the shared helpers are in `kit.mjs`; each flow is one video,
 * kept under half a minute):
 *   token             save a new bot token, then clear it
 *   mixed-save        change a token and the batch timing together, one PATCH, read both back
 *   statuses          walk the connection through every state and photograph the page
 *   chats             add a channel, edit its model, switch it to @mention-only, switch its group memory on, remove it
 *
 * QA flows, written to try the unhappy paths (they log what they saw as `note ...` lines instead of
 * asserting, so a defect still leaves a recording behind):
 *   token-edge        empty field, bad entry name, huge token, reuse a keychain entry, double-click clear
 *   bucket-timing     letters, 301, max below min, discard, a valid save and a reload, then put it back
 *   chat-validation   bad / duplicate Snowflakes, cancel, double-click save and double-click remove
 *   chat-hours        row menu (no proactive / entry gate), `at_only` on, reopen, off
 *   chat-settings     group memory on and off, model edit, expanded row, MCP dialog
 *   host-tabs         Telegram | Discord tabs, search box, browser Back / Forward
 *   lists-discord     messages, contexts, memories, group memories opened straight at `?host=discord`
 *   lists-discord-more  alarms, recurring alarms, invocations, dictionary the same way
 *   host-filter       the platform filter against the chat box on the messages and invocations lists
 *   memo-discord      create a memo for a Discord channel from the Memories page, then delete it
 *   dictionary-scope  the scope dropdown, including the Telegram chat with a Discord channel's digits
 *   pages-tour        the Discord pages one after another (run it per size / theme / language)
 *
 * `FLOW_LOCALE=en|de-DE|ar`, `FLOW_VIEWPORT=phone` (390x844) and `FLOW_THEME=dark` run the same flows
 * in another language, size or theme; their files carry the choice as a suffix (`pages-tour.en.phone.dark.webm`).
 *
 * Files go to `<output>/flows/<flow>.webm` and `<output>/flows/<flow>.<step>.png`. The script only
 * talks to the two loopback origins and never touches the checkout.
 */
import { mkdir, rename } from 'node:fs/promises';
import { chromium } from '@playwright/test';
import { flows as chatFlows } from './discord-flows/chats.mjs';
import { flows as connectionFlows } from './discord-flows/connection.mjs';
import {
  assert,
  baseURL,
  colorScheme,
  join,
  language,
  notes,
  output,
  signIn,
  state,
  stem,
  viewport,
  wanted,
  watch,
} from './discord-flows/kit.mjs';
import { flows as pageFlows } from './discord-flows/pages.mjs';

const FLOWS = { ...connectionFlows, ...chatFlows, ...pageFlows };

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
    page.on('console', (message) => {
      if (message.type() === 'error') {
        problems.push(`console: ${message.text()}`);
      }
    });
    page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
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
      // The file this page recorded, not whatever a reused video folder happens to list first; a
      // recording that cannot be moved is reported and never ends the remaining flows.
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
  await browser.close();
}
