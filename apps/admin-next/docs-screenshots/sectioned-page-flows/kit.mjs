/**
 * Everything the sectioned-page QA flows share: the run's configuration (read from the command line
 * and the `FLOW_*` variables), the sign-in and the small helpers that photograph, observe, jump and
 * measure the sticky chrome. The flows themselves live beside it, grouped by what they exercise.
 *
 * A QA flow logs what it saw as `note ...` lines instead of asserting, so a defect still leaves a
 * recording behind; a flow may still fail when the page itself throws, so the runner reports it.
 */
import { strict as assert } from 'node:assert';
import { join, resolve } from 'node:path';
import { expect } from '@playwright/test';
import { resources } from '../../src/locales/resources.ts';
import { trackRequests } from '../discord-flows/settle.mjs';

export const [
  frontend,
  backend,
  outputArg = join(process.env.HOME ?? '/root', '.cache', 'surowan-qa', 'admin-sectioned-page'),
  ...wanted
] = process.argv.slice(2);
export const language = process.env.FLOW_LOCALE ?? 'zh-CN';
assert(Object.hasOwn(resources, language), 'FLOW_LOCALE must be zh-CN or en');
export const text = resources[language].translation;
export const VIEWPORTS = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } };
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

const settlers = new WeakMap();
/** Starts tracking a page's requests; call once, before its first navigation. */
export const watch = (page) => settlers.set(page, trackRequests(page));
/** Waits until the page has loaded what it asked for, loaded or empty. */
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

// ---------------------------------------------------------------------------
// The sectioned page's parts, addressed structurally where it has hooks.
// ---------------------------------------------------------------------------

/** The wide layout's section list; absent (display:none) in the stacked layout. */
export const sectionNav = (page) => page.locator('main nav').first();
export const navButtons = (page) => sectionNav(page).getByRole('button');
/** The section titles in document order, with their marks appended by the panel. */
export const navTitles = (page) => navButtons(page).evaluateAll((buttons) => buttons.map((b) => b.textContent.trim()));
/** The title of the section the scrollspy marks current, or null. */
export const activeTitle = (page) =>
  page.evaluate(() => {
    const button = document.querySelector('main nav button[aria-current="location"]');
    return button?.textContent?.trim() ?? null;
  });
/** The `data-page-section` element whose Panel heading is `title`. */
export const sectionElement = (page, title) =>
  page.locator('main [data-page-section]').filter({
    has: page.getByRole('heading', { level: 2, name: title, exact: true }),
  });
export const heading = (page, title) => page.getByRole('heading', { level: 2, name: title, exact: true });

/** The action bar's own words and buttons; the bar is the last sticky element pinned to the bottom. */
export const barText = (page) =>
  page.evaluate(() => {
    const bars = [...document.querySelectorAll('main *')].filter((element) => {
      const style = getComputedStyle(element);
      return style.position === 'sticky' && style.bottom !== 'auto';
    });
    const bar = bars.at(-1);
    if (bar === undefined) {
      return null;
    }
    return {
      status: bar.querySelector('[role="status"]')?.textContent?.trim() ?? null,
      error: bar.querySelector('[role="alert"]')?.textContent?.trim() ?? null,
      buttons: [...bar.querySelectorAll('button')].map((button) => button.textContent.trim()),
    };
  });

/** The sticky section dropdown's box (the stacked layout), or null on a wide page. */
export const dropdownBox = (page) =>
  page.evaluate(() => {
    const trigger = document.querySelector('main button[role="combobox"]');
    let menu = trigger;
    while (menu !== null && getComputedStyle(menu).position !== 'sticky') {
      menu = menu.parentElement;
    }
    if (menu === null) {
      return null;
    }
    const box = menu.getBoundingClientRect();
    return { top: Math.round(box.top), bottom: Math.round(box.bottom), height: Math.round(box.height) };
  });

/** The action bar's box, or null when the page has none. */
export const barBox = (page) =>
  page.evaluate(() => {
    const bars = [...document.querySelectorAll('main *')].filter((element) => {
      const style = getComputedStyle(element);
      return style.position === 'sticky' && style.bottom !== 'auto';
    });
    const bar = bars.at(-1);
    if (bar === undefined) {
      return null;
    }
    const box = bar.getBoundingClientRect();
    return { top: Math.round(box.top), bottom: Math.round(box.bottom), height: Math.round(box.height) };
  });

/** Whether the document scrolls sideways, and by how much. */
export const horizontalOverflow = (page) =>
  page.evaluate(() => {
    const root = document.documentElement;
    return {
      scrollWidth: root.scrollWidth,
      clientWidth: root.clientWidth,
      overflow: root.scrollWidth - root.clientWidth,
    };
  });

/** Opens a route, waits for its h1 and for a heading inside the loaded settings data. */
export async function open(page, path, title, ready) {
  await page.goto(path);
  await expect(page.locator('[data-route-error]')).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1, name: title, exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: ready, exact: true }).first()).toBeVisible();
  await settled(page);
}

/** Saves through the bar's submit button and waits for the write to answer. */
export async function saveAndWait(page, button) {
  const [response] = await Promise.all([
    page.waitForResponse(
      (candidate) => candidate.request().method() !== 'GET' && new URL(candidate.url()).pathname.startsWith('/api/'),
      { timeout: 15_000 },
    ),
    button.click(),
  ]);
  await settled(page).catch(() => undefined);
  return response;
}

/** The route's own first-party writes, for the note line. */
export const writes = () => takeWrites();

/** Text that does not fit its box: the nav entries and the bar's words, checked for truncation. */
export const clippedText = (page) =>
  page.evaluate(() => {
    const nodes = [
      ...document.querySelectorAll(
        'main nav button, main [role="status"], main [role="alert"], main button[role="combobox"]',
      ),
    ];
    return nodes
      .filter((element) => element.scrollWidth > element.clientWidth + 1)
      .map((element) => element.textContent.trim().slice(0, 60));
  });

/** Puts the viewport in place for a flow that walks more than one size in one recording. */
export async function setViewport(page, width, height, label) {
  await page.setViewportSize({ width, height });
  await pause(page, 400);
  observe(`viewport ${label}`, `${width}x${height}`);
}

/** Every visible section heading's box, for the clearance checks. */
export const headingBoxes = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('main [data-page-section] h2')].map((element) => {
      const box = element.getBoundingClientRect();
      return { title: element.textContent.trim(), top: Math.round(box.top), bottom: Math.round(box.bottom) };
    }),
  );

/** Whether a focused element is under the sticky dropdown or the action bar. */
export const focusAudit = (page) =>
  page.evaluate(() => {
    const element = document.activeElement;
    if (element === null || element === document.body || element === document.documentElement) {
      return null;
    }
    const label = (element.getAttribute('aria-label') ?? element.textContent ?? element.tagName).trim().slice(0, 40);
    const box = element.getBoundingClientRect();
    // The sticky chrome the element is not part of: a section entry inside the wide list, or the
    // dropdown's own trigger, is not covered by that chrome.
    const sticks = [...document.querySelectorAll('main *')].filter((candidate) => {
      const style = getComputedStyle(candidate);
      return style.position === 'sticky' && !candidate.contains(element);
    });
    const overlap = (other) =>
      box.left < other.right && other.left < box.right && box.top < other.bottom && other.top < box.bottom;
    const under = sticks
      .map((candidate) => {
        const style = getComputedStyle(candidate);
        const other = candidate.getBoundingClientRect();
        return {
          kind: style.bottom !== 'auto' ? 'bar' : 'dropdown',
          overlap: overlap(other),
        };
      })
      .filter((entry) => entry.overlap)
      .map((entry) => entry.kind);
    const root = document.documentElement;
    return {
      tag: element.tagName,
      label,
      top: Math.round(box.top),
      bottom: Math.round(box.bottom),
      under: [...new Set(under)],
      offscreen: box.bottom < 0 || box.top > window.innerHeight,
      atPageEnd: Math.round(window.scrollY + window.innerHeight) >= root.scrollHeight - 1,
    };
  });

/** Presses Tab and reports what took focus, for the clearance walks. */
export async function tabStep(page) {
  await page.keyboard.press('Tab');
  await pause(page, 120);
  return focusAudit(page);
}

export { assert, expect, join };
