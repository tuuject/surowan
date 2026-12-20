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
import { trackRequests } from './settle.mjs';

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
/** The seeded channel with the messages, the run, the context and the memo (see `e2e/server-discord.ts`). */
export const GENERAL = '1122334455667788990';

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

const settlers = new WeakMap();
/** Starts tracking a page's requests; call once, before its first navigation. */
export const watch = (page) => settlers.set(page, trackRequests(page));
/** Waits until the page has loaded what it asked for (the live streams do not count), loaded or empty. */
export const settled = (page) => settlers.get(page)();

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

/** Runs a save trigger together with its connection-form PATCH waiter so neither outlives the other. */
export async function patchResponse(page, host, trigger) {
  const [response] = await Promise.all([
    page.waitForResponse(
      (candidate) => candidate.request().method() === 'PATCH' && new URL(candidate.url()).pathname === `/api/${host}`,
    ),
    Promise.resolve().then(trigger),
  ]);
  return response;
}

/** Arms the E2E fixture's one-shot apply failure for the next config write. */
export async function failNextConfigApply() {
  const response = await fetch(new URL('/__e2e/fail-next-config-apply', fixtureURL), { method: 'POST' });
  assert(response.ok, `fail-next-config-apply answered ${response.status}`);
}

/** Disarms any still-armed one-shot apply failure before cleanup writes. */
export async function clearFailNextConfigApply() {
  const response = await fetch(new URL('/__e2e/clear-fail-next-config-apply', fixtureURL), { method: 'POST' });
  assert(response.ok, `clear-fail-next-config-apply answered ${response.status}`);
}

/** The connection form's action-bar status, addressed by its stable status id. */
export const connectionActionStatus = (page) => page.locator('#connection-form-status');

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

/**
 * Runs a flow that adds channels and removes the ones it may have left behind, whatever step it stopped
 * at. The note says whether a channel was still configured when the flow ended (`false`: the flow removed
 * it itself). A DELETE answers 200 for an id that is not configured, so its status says nothing about that.
 */
export async function withChannels(page, ids, body) {
  try {
    await body();
  } finally {
    for (const id of ids) {
      const configured = await page.evaluate(
        async (channel) =>
          (await (await fetch('/api/chats?host=discord')).json()).items.some((chat) => chat.id === channel),
        id,
      );
      observe(`channel ${id} still configured when the flow ended`, configured);
      if (configured) {
        observe(`cleanup DELETE of ${id} answered`, await dropChannel(page, id));
      }
    }
  }
}

/**
 * Puts the seeded token reference and bucket timing back (the seed is `e2e/server-discord.ts`), whatever a
 * flow did to them: a later capture or flow must start from the connection the seed describes.
 */
export async function restoreSeededConnection(page) {
  const restored = await page.evaluate(async () => {
    const view = async () => (await fetch('/api/discord')).json();
    const put = async (path, body) => {
      const current = await view();
      const response = await fetch(path, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'if-match': current.revision },
        body: JSON.stringify(body),
      });
      return response.status;
    };
    const current = await view();
    const keepsToken = current.token_source?.kind === 'entry' && current.token_source.name === 'e2e-discord';
    return {
      token: keepsToken ? 'unchanged' : await put('/api/discord', { token: { entry: 'e2e-discord' } }),
      timing: await put('/api/discord/bucket-timing', {
        bucket_window_seconds: 15,
        bucket_max_seconds: 60,
        bucket_bump_seconds: 5,
      }),
    };
  });
  observe('seeded token and timing restored', restored);
}

/** Opens each list straight at its `?host=discord` address and photographs it, under the flow's own name. */
export async function visitLists(page, flow, stops) {
  for (const [name, path] of stops) {
    await page.goto(path);
    await expect(page.getByRole('main')).toBeVisible();
    await expect(page.locator('[data-route-error]')).toHaveCount(0);
    await settled(page);
    const rows = (await page.getByRole('row').allInnerTexts())
      .slice(1)
      .map((row) => row.replace(/\s+/g, ' ').slice(0, 48));
    const hostBox = page.getByLabel(text.layout.business.host);
    observe(name, { host: (await hostBox.count()) === 0 ? 'no host box' : await hostBox.inputValue(), rows });
    await still(page, flow, name);
  }
}

/**
 * The ids SQLite gave the seeded Discord rows. Nothing may hardcode them: with `E2E_DOCS_RUNS=1` the docs
 * seed runs first and takes the numbers a bare Discord seed would have had.
 */
export async function discordIds(page) {
  if (page.url() === 'about:blank') {
    await page.goto('/');
  }
  if (page.url() === 'about:blank') {
    await page.goto('/');
  }
  const ids = await page.evaluate(async (channel) => {
    const first = async (path) => (await (await fetch(path)).json()).items[0]?.id ?? null;
    return {
      message: await first(`/api/messages?host=discord&chat=${channel}&limit=1`),
      context: await first(`/api/contexts?host=discord&chat=${channel}&limit=1`),
    };
  }, GENERAL);
  assert(
    ids.message !== null && ids.context !== null,
    `The mock has no Discord message or context: ${JSON.stringify(ids)}`,
  );
  return ids;
}

export { assert, expect, join };
