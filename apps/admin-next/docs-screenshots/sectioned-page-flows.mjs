/**
 * Local sectioned-page interaction recordings, not browser tests or published docs shots. Records one
 * video per flow against the real mock server (`pnpm run admin:dev:mock`), plus a still of every
 * state it reaches, so a reviewer can watch the sticky section list, the scrollspy, the stacked
 * section dropdown and the floating action bar instead of reading about them.
 *
 *   E2E_SEED_LOCALE=zh-CN pnpm run admin:dev:mock
 *   node apps/admin-next/docs-screenshots/sectioned-page-flows.mjs http://127.0.0.1:5273 http://127.0.0.1:PORT <output> [flow ...]
 *
 * Flows (add one by adding an entry to the `flows` object of the module in `sectioned-page-flows/` it
 * belongs with: `harness.mjs`, `layout.mjs` or `pages.mjs`; the shared helpers are in `kit.mjs`; each
 * flow is one video, kept under half a minute):
 *   harness-edit              change a field, break it, discard, save, restore
 *   harness-nav               jump every section, release the jump lock, the bottom, Tab into a section
 *   tab-clearance             Tab through a short Telegram page and log any control the chrome covers
 *   phone-menu                the stacked section dropdown on a phone, its stickiness and the bar at the bottom
 *   image-settings-unmount    jump to the models panel, turn generation off, check the navigation falls back
 *   search-settings           add an engine (cancel, confirm), save, a 500, a 409, discard
 *   independent-pages         Settings and Developer: their own sections and their own writes
 *   dark-tour                 every page once, with the chrome colors noted (run with FLOW_THEME=dark)
 *
 * `FLOW_LOCALE=en`, `FLOW_VIEWPORT=phone` and `FLOW_THEME=dark` run the same flows in another
 * language, size or theme; their files carry the choice as a suffix (`harness-nav.en.phone.dark.webm`).
 *
 * Files go to `<output>/flows/<flow>.webm` and `<output>/flows/<flow>.<step>.png`. The script only
 * talks to the two loopback origins and never touches the checkout.
 */
import { mkdir, rename } from 'node:fs/promises';
import { chromium } from '@playwright/test';
import { flows as harnessFlows } from './sectioned-page-flows/harness.mjs';
import { flows as layoutFlows } from './sectioned-page-flows/layout.mjs';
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
} from './sectioned-page-flows/kit.mjs';
import { flows as pageFlows } from './sectioned-page-flows/pages.mjs';

const FLOWS = { ...harnessFlows, ...layoutFlows, ...pageFlows };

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
