/**
 * Scene list for `ui-capture.mjs`. Add a scene here; do not fork the runner.
 * Each scene receives a signed-in Playwright page plus helpers for the live
 * fixture origin (`http://localhost:<port>` when the server set `public_url`).
 */

/**
 * @typedef {object} CaptureContext
 * @property {string} origin
 * @property {() => Promise<string>} authorizeUrl
 * @property {() => Promise<{ url: string, verifier: string, clientId: string, redirectUri: string }>} authorizeRequest
 * @property {(request: { url: string, verifier: string, clientId: string, redirectUri: string }, redirected: string) => Promise<void>} exchangeCode
 */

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
      await page.goto(await ctx.authorizeUrl());
      await page.getByRole('heading', { name: /授权应用|Authorize/ }).waitFor();
    },
  },
];

async function pause(page) {
  await page.waitForTimeout(700);
}

export const RECORD_FLOWS = [
  {
    id: 'oauth-consent-allow',
    async run(page, ctx) {
      await page.goto(await ctx.authorizeUrl());
      await page.getByRole('heading', { name: /授权应用|Authorize/ }).waitFor();
      await pause(page);
      await page.getByRole('radio', { name: /读写|Read and write/ }).click();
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
      await page.goto(await ctx.authorizeUrl());
      await page.getByRole('heading', { name: /授权应用|Authorize/ }).waitFor();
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
      await page.goto(request.url);
      await page.getByRole('heading', { name: /授权应用|Authorize/ }).waitFor();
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
];
