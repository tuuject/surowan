/**
 * Everything the Discord flows share: the run's configuration (read from the command line and
 * `FLOW_*` variables), the sign-in and test-hook calls, and the small helpers that photograph,
 * observe and set up data. The flows themselves live beside it, grouped by what they exercise.
 */
import { strict as assert } from 'node:assert';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect } from '@playwright/test';
import { resources } from '../../src/locales/resources.ts';

export const [frontend, backend, outputArg = join(tmpdir(), 'surowan-discord-qa'), ...wanted] = process.argv.slice(2);
export const language = process.env.FLOW_LOCALE ?? 'zh-CN';
assert(Object.hasOwn(resources, language), 'FLOW_LOCALE must be zh-CN, en, de-DE or ar');
export const text = resources[language].translation;
export const VIEWPORTS = { desktop: { width: 1280, height: 800 }, phone: { width: 390, height: 844 } };
export const viewportName = process.env.FLOW_VIEWPORT ?? 'desktop';
assert(Object.hasOwn(VIEWPORTS, viewportName), 'FLOW_VIEWPORT must be desktop or phone');
export const viewport = VIEWPORTS[viewportName];
export const colorScheme = process.env.FLOW_THEME ?? 'light';
assert(colorScheme === 'light' || colorScheme === 'dark', 'FLOW_THEME must be light or dark');
/** A run in another language, size or theme lands next to the default one under a suffixed name. */
export const variant = [
  language === 'zh-CN' ? null : language,
  viewportName === 'desktop' ? null : viewportName,
  colorScheme === 'light' ? null : colorScheme,
]
  .filter((part) => part !== null)
  .join('.');
export const stem = (flow) => (variant === '' ? flow : `${flow}.${variant}`);

export function loopbackOrigin(value) {
  const url = new URL(value);
  assert(url.protocol === 'http:' && url.hostname === '127.0.0.1', 'Use only the local admin:dev:mock fixture');
  return url.origin;
}

export const baseURL = loopbackOrigin(frontend);
export const fixtureURL = loopbackOrigin(backend);
export const output = join(resolve(outputArg), 'flows');
export const SNOWFLAKE = '1122334455667788999';

export async function signIn(page) {
  const response = await fetch(new URL('/__e2e/pairing-create?purpose=web&ttl=300', fixtureURL), { method: 'POST' });
  assert(response.ok);
  const { code } = await response.json();
  await page.goto('/');
  await page.getByTestId('auth-switch-to-code').click();
  await page.locator('input[autocomplete="one-time-code"]').fill(code);
  await page.locator('button[type="submit"]').click();
  await expect(page.getByRole('main')).toBeVisible();
}

export async function hook(name, body) {
  const response = await fetch(new URL(`/__e2e/${name}`, fixtureURL), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  assert(response.ok, `${name} answered ${response.status}`);
}

/** A beat between steps, so the recording can be followed. */
export const pause = (page, ms = 700) => page.waitForTimeout(ms);

export async function still(page, flow, step, { fullPage = false } = {}) {
  await page.screenshot({
    path: join(output, `${stem(flow)}.${step}.png`),
    animations: 'disabled',
    caret: 'hide',
    fullPage,
  });
}

/** What a QA flow saw, printed as `note` lines under the flow's result. */
export const notes = [];
/** What the runner tracks for the flow in progress: its name and the writes the panel has sent. */
export const state = { currentFlow: '', writes: [] };
export function observe(label, value) {
  const shown = typeof value === 'string' ? value : JSON.stringify(value);
  notes.push(`${state.currentFlow}: ${label} = ${shown}`);
}

/** The writes (anything but GET) the panel sent since the last call, as `METHOD /path`. */
export const takeWrites = () => state.writes.splice(0).map((write) => write.replace(/\?.*$/, ''));

/** The toasts on screen right now. */
export const toasts = (page) => page.locator('.koi-toast__root').allInnerTexts();

/**
 * Setup and teardown the recording has no reason to show: the same writes the
 * panel makes, sent from inside its own signed-in page.
 */
export async function panelCall(page, method, path, body) {
  return page.evaluate(
    async ({ method, path, body }) => {
      const view = await (await fetch('/api/chats?host=discord')).json();
      const response = await fetch(path, {
        method,
        headers: { 'content-type': 'application/json', 'if-match': view.revision },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return response.status;
    },
    { method, path, body },
  );
}
/** The allowlist is a table wide and a list of cards narrow; whichever shows, one entry per channel. */
export const chatRows = (page) => page.locator('tbody tr:visible, li[data-chat-card]:visible');
export const chatRow = (page, needle) => chatRows(page).filter({ hasText: needle }).first();
export const addChannel = (page, id) =>
  panelCall(page, 'POST', '/api/chats?host=discord', { id, provider: null, model: null, thinking_level: null });
export const dropChannel = (page, id) => panelCall(page, 'DELETE', `/api/chats/${id}?host=discord`);

/** Opens each list straight at its `?host=discord` address and photographs it. */
export async function visitLists(page, stops) {
  for (const [name, path] of stops) {
    await page.goto(path);
    await expect(page.getByRole('main')).toBeVisible();
    await expect(page.locator('[data-route-error]')).toHaveCount(0);
    await pause(page, 1000);
    const rows = (await page.getByRole('row').allInnerTexts())
      .slice(1)
      .map((row) => row.replace(/\s+/g, ' ').slice(0, 48));
    const hostBox = page.getByLabel(text.layout.business.host);
    observe(name, { host: (await hostBox.count()) === 0 ? 'no host box' : await hostBox.inputValue(), rows });
    await still(page, 'lists-discord', name);
  }
}

export { assert, expect, join };
