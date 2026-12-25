/**
 * Local Admin UI acceptance captures. Photographs a running panel origin
 * (built SPA + AdminServer on one port). Same file names pair `before/` with
 * `after/`; `compare` writes side-by-side PNGs; `record` writes one webm per
 * flow.
 *
 * Start the fixture with a domain origin first, for example:
 *
 *   pnpm --filter surowan-admin-next run build
 *   E2E_PASSKEYS=1 node apps/admin-next/e2e/server.ts
 *
 * Then, from `apps/admin-next`:
 *
 *   node docs-screenshots/ui-capture.mjs before http://localhost:<port> [out]
 *   node docs-screenshots/ui-capture.mjs after  http://localhost:<port> [out]
 *   node docs-screenshots/ui-capture.mjs compare [out]
 *   node docs-screenshots/ui-capture.mjs record http://localhost:<port> [out]
 *
 * `UI_CAPTURE_ONLY=<prefix>` limits a run to the scenes and flows whose id
 * starts with the prefix. `UI_CAPTURE_LANGUAGE=<lang>` captures another panel
 * language; the file names stay the same, so give it its own output directory,
 * and pass `UI_CAPTURE_ONLY` because the image-generation scenes match Chinese
 * labels.
 */

import { strict as assert } from 'node:assert';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, expect } from '@playwright/test';
import { RECORD_FLOWS, SCENES } from './ui-capture-scenes.mjs';
import { SceneSkipped } from './ui-capture-skip.mjs';

const DEFAULT_OUTPUT = join(tmpdir(), 'surowan-ui-capture');
const VIEWPORTS = [
  { id: 'desktop', width: 1440, height: 1000 },
  { id: 'mobile', width: 390, height: 844 },
];
const THEMES = ['light', 'dark'];
const LANGUAGES = ['en', 'zh-CN'];
const LANGUAGE = process.env.UI_CAPTURE_LANGUAGE ?? 'zh-CN';
assert(LANGUAGES.includes(LANGUAGE), `UI_CAPTURE_LANGUAGE must be one of ${LANGUAGES.join(', ')}: ${LANGUAGE}`);
const ONLY = process.env.UI_CAPTURE_ONLY ?? '';

/**
 * The selected scenes or flows. The prefix is checked before the phase filter,
 * so a prefix that only names `afterOnly` scenes is an empty `before` run, not
 * an error; a prefix that matches nothing at all is a typo.
 */
function selected(entries, phase) {
  const matched = entries.filter((entry) => entry.id.startsWith(ONLY));
  assert(matched.length > 0, `UI_CAPTURE_ONLY matches nothing: ${ONLY}`);
  return matched.filter((entry) => !(phase === 'before' && entry.afterOnly === true));
}

function panelOrigin(value) {
  const url = new URL(value);
  assert(
    url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1'),
    'Use the local fixture origin',
  );
  return url.origin;
}

async function pairingCode(origin) {
  const response = await fetch(new URL('/__e2e/pairing-create?purpose=web&ttl=300', origin), { method: 'POST' });
  assert(response.ok, `pairing-create failed: ${response.status}`);
  const body = await response.json();
  assert(typeof body.code === 'string' && body.code.length > 0, 'pairing-create returned no code');
  return body.code;
}

async function signIn(page, origin) {
  const code = await pairingCode(origin);
  await page.goto('/');
  await page.getByTestId('auth-switch-to-code').click();
  await page.locator('input[autocomplete="one-time-code"]').fill(code);
  await page.locator('button[type="submit"]').click();
  await expect(page.getByRole('main')).toBeVisible();
}

async function authorizeRequest(origin) {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const registered = await fetch(new URL('/oauth/register', origin), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client_name: 'ChatGPT',
      redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
      token_endpoint_auth_method: 'none',
    }),
  });
  const clientId = registered.ok ? (await registered.json()).client_id : 'https://chatgpt.com/oauth/client.json';
  const redirectUri = 'https://chatgpt.com/connector_platform_oauth_redirect';
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    resource: `${origin}/mcp`,
    scope: 'mcp offline_access',
    state: 'ui-capture',
  });
  return { url: `/oauth/authorize?${params.toString()}`, verifier, clientId, redirectUri };
}

async function authorizeUrl(origin) {
  return (await authorizeRequest(origin)).url;
}

async function exchangeCode(origin, request, redirected) {
  const code = new URL(redirected).searchParams.get('code');
  assert(typeof code === 'string' && code.startsWith('pwo_'), 'Authorize redirect returned no code');
  const response = await fetch(new URL('/oauth/token', origin), {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: request.redirectUri,
      client_id: request.clientId,
      code_verifier: request.verifier,
      resource: `${origin}/mcp`,
    }),
  });
  assert(response.ok, `token exchange failed: ${response.status}`);
}

async function preparePage(browser, origin, viewport, colorScheme, storageState, recordDir) {
  const context = await browser.newContext({
    baseURL: origin,
    timezoneId: 'Asia/Shanghai',
    viewport: { width: viewport.width, height: viewport.height },
    colorScheme,
    locale: LANGUAGE,
    reducedMotion: 'reduce',
    storageState,
    ...(recordDir === undefined
      ? {}
      : { recordVideo: { dir: recordDir, size: { width: viewport.width, height: viewport.height } } }),
  });
  await context.addInitScript(
    ({ language, colorScheme }) => {
      localStorage.setItem('admin-language', language);
      localStorage.setItem('admin-theme', colorScheme);
    },
    { language: LANGUAGE, colorScheme },
  );
  return context;
}

async function capture(phase, origin, output) {
  const root = join(output, phase);
  await mkdir(root, { recursive: true });
  const browser = await chromium.launch();
  try {
    const setup = await browser.newContext({ baseURL: origin });
    await signIn(await setup.newPage(), origin);
    const storageState = await setup.storageState();
    await setup.close();
    const ctx = {
      origin,
      authorizeUrl: () => authorizeUrl(origin),
      authorizeRequest: () => authorizeRequest(origin),
      exchangeCode: (request, redirected) => exchangeCode(origin, request, redirected),
    };
    for (const scene of selected(SCENES, phase)) {
      for (const viewport of VIEWPORTS) {
        for (const colorScheme of THEMES) {
          const context = await preparePage(browser, origin, viewport, colorScheme, storageState);
          const page = await context.newPage();
          if (scene.id === 'oauth-authorize-login') {
            await context.clearCookies();
          }
          try {
            await scene.run(page, ctx);
          } catch (error) {
            // A scene that does not apply to this revision writes no file; it is not a failure.
            if (error instanceof SceneSkipped) {
              console.log(`skipped ${scene.id}: ${error.message}`);
              await context.close();
              continue;
            }
            throw error;
          }
          await page.evaluate(async () => {
            await document.fonts.ready;
          });
          // A full-page capture renders sticky chrome at the current scroll offset, so a
          // scene that scrolled to a section would paint the sidebar and the save bar
          // mid-page. Return to the top first; they then sit where they are laid out.
          await page.evaluate(() => {
            window.scrollTo(0, 0);
          });
          const path = join(root, `${scene.id}.${viewport.id}.${colorScheme}.png`);
          await page.screenshot({ path, animations: 'disabled', caret: 'hide', fullPage: true });
          console.log(path);
          await context.close();
        }
      }
    }
  } finally {
    await browser.close();
  }
}

async function record(origin, output) {
  const root = join(output, 'record');
  await mkdir(root, { recursive: true });
  const browser = await chromium.launch({ slowMo: 250 });
  try {
    const setup = await browser.newContext({ baseURL: origin });
    await signIn(await setup.newPage(), origin);
    const storageState = await setup.storageState();
    await setup.close();
    const ctx = {
      origin,
      authorizeUrl: () => authorizeUrl(origin),
      authorizeRequest: () => authorizeRequest(origin),
      exchangeCode: (request, redirected) => exchangeCode(origin, request, redirected),
    };
    for (const flow of selected(RECORD_FLOWS, 'record')) {
      const videoDir = join(root, flow.id);
      await mkdir(videoDir, { recursive: true });
      // A flow may name its own viewport or theme, such as the keyboard-only
      // mobile capture; every other flow keeps the desktop light default.
      const viewport = flow.viewport ?? VIEWPORTS[0];
      const colorScheme = flow.colorScheme ?? 'light';
      const context = await preparePage(browser, origin, viewport, colorScheme, storageState, videoDir);
      await context.route('https://chatgpt.com/**', async (route) => {
        const redirected = new URL(route.request().url());
        const denied = redirected.searchParams.get('error') === 'access_denied';
        const title = denied ? 'Denied' : 'Authorized';
        const detail = redirected.search.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
        await route.fulfill({
          status: 200,
          contentType: 'text/html; charset=utf-8',
          body: `<!doctype html><title>${title}</title><h1>${title}</h1><pre>${detail}</pre>`,
        });
      });
      const page = await context.newPage();
      await flow.run(page, ctx);
      await context.close();
      console.log(videoDir);
    }
  } finally {
    await browser.close();
  }
}

async function compare(output) {
  const beforeDir = join(output, 'before');
  const afterDir = join(output, 'after');
  const compareDir = join(output, 'compare');
  await mkdir(compareDir, { recursive: true });
  const before = new Set(await readdir(beforeDir));
  const names = (await readdir(afterDir))
    .filter((name) => name.endsWith('.png') && name.startsWith(ONLY) && before.has(name))
    .sort();
  const browser = await chromium.launch();
  try {
    for (const name of names) {
      const cell = (label, dir) =>
        `<figure><figcaption>${label}</figcaption><img src="${pathToFileURL(join(dir, name)).href}"></figure>`;
      const html = `<!doctype html><meta charset="utf-8"><style>
        body{margin:0;padding:16px;background:#888;font:600 14px system-ui;color:#fff}
        h1{margin:0 0 12px;font-size:14px}
        .row{display:flex;gap:16px;align-items:flex-start}
        figure{margin:0}figcaption{margin-bottom:6px}
        img{display:block;max-width:720px;height:auto;border:1px solid #000}
      </style><h1>${name}</h1><div class="row">${cell('before', beforeDir)}${cell('after', afterDir)}</div>`;
      const htmlPath = join(compareDir, `${name}.html`);
      await writeFile(htmlPath, html);
      const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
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
  const [output = DEFAULT_OUTPUT] = rest;
  await compare(resolve(output));
} else if (phase === 'record') {
  const [base, output = DEFAULT_OUTPUT] = rest;
  await record(panelOrigin(base), resolve(output));
} else {
  assert(phase === 'before' || phase === 'after', 'Choose before, after, compare or record');
  const [base, output = DEFAULT_OUTPUT] = rest;
  await capture(phase, panelOrigin(base), resolve(output));
}
