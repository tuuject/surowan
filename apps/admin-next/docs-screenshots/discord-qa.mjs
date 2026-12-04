/**
 * Local Discord-host acceptance captures, not browser tests or published docs shots.
 * Photographs the pages that name a chat (and the Discord pages) against the real
 * mock server, so two revisions of the panel can be compared without writing into
 * the checkout. Files are named `<scenario>.<device>.<theme>.<locale>.png`, so the
 * same name pairs `before/` with `after/`.
 *
 *   E2E_SEED_LOCALE=zh-CN pnpm run admin:dev:mock               # the revision before
 *   E2E_DISCORD=1 E2E_SEED_LOCALE=zh-CN pnpm run admin:dev:mock # the revision after, with Discord rows
 *   node apps/admin-next/docs-screenshots/discord-qa.mjs before http://127.0.0.1:5273 http://127.0.0.1:PORT <output>
 *   node apps/admin-next/docs-screenshots/discord-qa.mjs after  http://127.0.0.1:5273 http://127.0.0.1:PORT <output>
 *   node apps/admin-next/docs-screenshots/discord-qa.mjs compare <output>
 *
 * `before` shoots only the scenarios the earlier revision has; `after` shoots all
 * of them. `compare` pairs the two folders into one side-by-side image per name
 * (a scenario with no `before` is marked as new). The script only talks to the two
 * loopback origins.
 */
import { strict as assert } from 'node:assert';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, expect } from '@playwright/test';
import { resources } from '../src/locales/resources.ts';

/**
 * One scenario = a name, a route and what to wait for. `since: 'after'` marks a
 * page that does not exist in the revision before the Discord work.
 */
const SCENARIOS = [
  { id: 'overview', path: '/' },
  { id: 'telegram', path: '/telegram' },
  { id: 'chats', path: '/chats' },
  { id: 'invocations', path: '/invocations' },
  { id: 'messages', path: '/messages' },
  { id: 'contexts', path: '/contexts' },
  { id: 'memories', path: '/memories' },
  { id: 'group-memories', path: '/group-memories' },
  { id: 'alarms', path: '/alarms' },
  { id: 'recurring-alarms', path: '/recurring-alarms' },
  { id: 'dictionary', path: '/dictionary' },
  { id: 'prompts', path: '/prompts' },
  { id: 'warnings', path: '/warnings' },
  { id: 'discord', path: '/discord', since: 'after' },
  { id: 'chats-discord', path: '/chats?host=discord', since: 'after' },
  { id: 'invocations-discord', path: '/invocations?host=discord', since: 'after' },
  { id: 'messages-discord', path: '/messages?host=discord', since: 'after' },
  { id: 'contexts-discord', path: '/contexts?host=discord', since: 'after' },
  { id: 'memories-discord', path: '/memories?host=discord', since: 'after' },
  { id: 'group-memories-discord', path: '/group-memories?host=discord', since: 'after' },
  { id: 'alarms-discord', path: '/alarms?host=discord', since: 'after' },
  { id: 'dictionary-discord', path: '/dictionary?host=discord&chat=1122334455667788990', since: 'after' },
];

const VIEWPORTS = { desktop: { width: 1440, height: 1000 }, phone: { width: 390, height: 844 } };
const THEMES = ['light', 'dark'];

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

/** Both revisions answer these hooks, so the connection cards start from the same state. */
async function fixConnections(fixtureURL, phase) {
  const hooks = [['telegram-connection', { status: 'connected', bot: { id: '42', username: 'surowan_bot' } }]];
  if (phase === 'after') {
    hooks.push([
      'discord-connection',
      { status: 'connected', bot: { id: '1234567890123456789', username: 'surowan' } },
    ]);
  }
  for (const [name, body] of hooks) {
    const response = await fetch(new URL(`/__e2e/${name}`, fixtureURL), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert(response.ok, `Hook ${name} failed: ${response.status}`);
  }
}

async function capture(phase, frontend, backend, output, language) {
  const baseURL = loopbackOrigin(frontend);
  const fixtureURL = loopbackOrigin(backend);
  const root = join(output, phase);
  await mkdir(root, { recursive: true });
  await fixConnections(fixtureURL, phase);
  const scenarios = SCENARIOS.filter((scenario) => phase === 'after' || scenario.since === undefined);
  const clock = new Date();
  const browser = await chromium.launch();
  try {
    const setup = await browser.newContext({ baseURL });
    await signIn(await setup.newPage(), fixtureURL);
    const storageState = await setup.storageState();
    await setup.close();
    for (const [device, viewport] of Object.entries(VIEWPORTS)) {
      for (const colorScheme of THEMES) {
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
        for (const scenario of scenarios) {
          await page.goto(scenario.path);
          await expect(page.locator('[data-route-error]')).toHaveCount(0);
          await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
          await expect(page.getByRole('main')).toBeVisible();
          await page.waitForLoadState('networkidle');
          await page.evaluate(async () => {
            await document.fonts.ready;
          });
          const path = join(root, [scenario.id, device, colorScheme, language, 'png'].join('.'));
          await page.screenshot({ path, animations: 'disabled', caret: 'hide' });
          console.log(path);
        }
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }
}

/** One local HTML page with both images side by side, photographed into a single file. */
async function compare(output) {
  const beforeDir = join(output, 'before');
  const afterDir = join(output, 'after');
  const compareDir = join(output, 'compare');
  await mkdir(compareDir, { recursive: true });
  const before = new Set(await readdir(beforeDir));
  const names = (await readdir(afterDir)).filter((name) => name.endsWith('.png')).sort();
  const browser = await chromium.launch();
  try {
    for (const name of names) {
      const hasBefore = before.has(name);
      const cell = (label, dir, present) =>
        `<figure><figcaption>${label}</figcaption>${
          present
            ? `<img src="${pathToFileURL(join(dir, name)).href}">`
            : '<div class="none">no before (new page)</div>'
        }</figure>`;
      const html = `<!doctype html><meta charset="utf-8"><style>
        body{margin:0;padding:16px;background:#888;font:600 14px system-ui;color:#fff}
        h1{margin:0 0 12px;font-size:14px}
        .row{display:flex;gap:16px;align-items:flex-start}
        figure{margin:0}figcaption{margin-bottom:6px}
        img{display:block;max-width:none;border:1px solid #000}
        .none{width:360px;padding:40px 16px;border:2px dashed #fff;text-align:center}
      </style><h1>${name}</h1><div class="row">${cell('before', beforeDir, hasBefore)}${cell('after', afterDir, true)}</div>`;
      const htmlPath = join(compareDir, `${name}.html`);
      await writeFile(htmlPath, html);
      const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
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
  const [output = join(tmpdir(), 'surowan-discord-qa')] = rest;
  await compare(resolve(output));
} else {
  assert(phase === 'before' || phase === 'after', 'Choose before, after or compare');
  const [frontend, backend, output = join(tmpdir(), 'surowan-discord-qa'), language = 'zh-CN'] = rest;
  assert(Object.hasOwn(resources, language), 'Choose zh-CN, en, de-DE or ar');
  await capture(phase, frontend, backend, resolve(output), language);
}
