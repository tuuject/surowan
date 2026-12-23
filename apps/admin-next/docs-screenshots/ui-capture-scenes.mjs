/**
 * Scene list for `ui-capture.mjs`. Add a scene here; do not fork the runner.
 * Each scene receives a signed-in Playwright page plus helpers for the live
 * fixture origin (`http://localhost:<port>` when the server set `public_url`).
 */
import { IMAGE_GENERATE_FLOWS, IMAGE_GENERATE_SCENES } from './ui-capture-image-generate.mjs';

/**
 * @typedef {object} CaptureContext
 * @property {string} origin
 * @property {() => Promise<string>} authorizeUrl
 * @property {() => Promise<{ url: string, verifier: string, clientId: string, redirectUri: string }>} authorizeRequest
 * @property {(request: { url: string, verifier: string, clientId: string, redirectUri: string }, redirected: string) => Promise<void>} exchangeCode
 */

/** The heading is there while the request still loads, so this waits for the button that decides it. */
async function openConsent(page, url) {
  await page.goto(url);
  await page.getByRole('button', { name: /允许|Allow/ }).waitFor();
}

/** Answers the consent page's read in-process: the fixture cannot fetch a real app's metadata, nor fail on demand. */
async function stubPending(page, response) {
  await page.route('**/api/oauth/pending?*', (route) => route.fulfill(response));
}

/** @type {readonly { id: string, run: (page: import('@playwright/test').Page, ctx: CaptureContext) => Promise<void> }[]} */
export const SCENES = [
  {
    id: 'api-keys',
    async run(page) {
      await page.goto('/api-keys');
      await page.getByRole('main').waitFor();
    },
  },
  {
    id: 'oauth-authorize-login',
    async run(page, ctx) {
      await page.context().clearCookies();
      await page.goto(await ctx.authorizeUrl());
      await page.locator('input[autocomplete="username"]').waitFor();
    },
  },
  {
    id: 'oauth-consent',
    async run(page, ctx) {
      await openConsent(page, await ctx.authorizeUrl());
    },
  },
  {
    id: 'oauth-consent-domain',
    async run(page, ctx) {
      await stubPending(page, {
        json: {
          client_id: 'https://claude.ai/oauth/claude-code-client-metadata',
          client_name: 'Claude Code',
          redirect_uri: 'http://localhost:54321/callback',
          scope: 'mcp',
          resource: `${ctx.origin}/mcp`,
          state: null,
        },
      });
      await openConsent(page, await ctx.authorizeUrl());
    },
  },
  {
    id: 'oauth-consent-invalid',
    async run(page, ctx) {
      await stubPending(page, {
        status: 400,
        json: { error: 'invalid_request', message: 'redirect_uri is not registered for this client' },
      });
      await page.goto(await ctx.authorizeUrl());
      await page.getByRole('alert').waitFor();
    },
  },
  {
    id: 'oauth-consent-retry',
    async run(page, ctx) {
      await stubPending(page, { status: 503, json: { error: 'unavailable', message: 'The panel is restarting' } });
      await page.goto(await ctx.authorizeUrl());
      await page.getByRole('button', { name: /重试|Retry/ }).waitFor();
    },
  },
  ...IMAGE_GENERATE_SCENES,
];

async function pause(page) {
  await page.waitForTimeout(700);
}

export const RECORD_FLOWS = [
  {
    id: 'oauth-consent-allow',
    async run(page, ctx) {
      await openConsent(page, await ctx.authorizeUrl());
      await pause(page);
      await page.getByRole('radio', { name: /读写|Read \+ write/ }).click();
      await pause(page);
      await page.getByRole('button', { name: /允许|Allow/ }).click();
      await page.waitForURL(/chatgpt\.com\/connector_platform_oauth_redirect/);
      await page.getByRole('heading', { name: 'Authorized' }).waitFor();
      await pause(page);
    },
  },
  {
    id: 'oauth-consent-deny',
    async run(page, ctx) {
      await openConsent(page, await ctx.authorizeUrl());
      await pause(page);
      await page.getByRole('button', { name: /拒绝|Deny/ }).click();
      await page.waitForURL(/chatgpt\.com\/connector_platform_oauth_redirect/);
      await page.getByRole('heading', { name: 'Denied' }).waitFor();
      await pause(page);
    },
  },
  {
    id: 'oauth-grant-revoke',
    async run(page, ctx) {
      const request = await ctx.authorizeRequest();
      await openConsent(page, request.url);
      await pause(page);
      await page.getByRole('button', { name: /允许|Allow/ }).click();
      await page.waitForURL(/chatgpt\.com\/connector_platform_oauth_redirect/);
      await page.getByRole('heading', { name: 'Authorized' }).waitFor();
      await ctx.exchangeCode(request, page.url());
      await page.goto('/api-keys');
      await page.getByRole('main').waitFor();
      await page.getByRole('cell', { name: 'ChatGPT' }).first().waitFor();
      await pause(page);
      await page
        .getByRole('row')
        .filter({ has: page.getByRole('button', { name: /撤销|Revoke/ }) })
        .first()
        .getByRole('button', { name: /撤销|Revoke/ })
        .click();
      await page.getByRole('alertdialog').waitFor();
      await pause(page);
      await page.getByRole('button', { name: /撤销授权|Revoke access/ }).click();
      await page.getByText(/已撤销应用授权|App access revoked/).waitFor();
      await pause(page);
    },
  },
  ...IMAGE_GENERATE_FLOWS,
];
