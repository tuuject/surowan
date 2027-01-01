/**
 * Scene list for `ui-capture.mjs`. Add a scene here; do not fork the runner.
 * Each scene receives a signed-in Playwright page plus helpers for the live
 * fixture origin (`http://localhost:<port>` when the server set `public_url`).
 */
import { strict as assert } from 'node:assert';
import { expect } from '@playwright/test';
import { AUDIT_SCENES } from './ui-capture-audit.mjs';
import { CHAT_OPTIONS_SCENES } from './ui-capture-chat-options.mjs';
import { CHAT_OPTIONS_FLOWS } from './ui-capture-chat-options-flows.mjs';
import { IMAGE_ASSETS_FLOWS, IMAGE_ASSETS_SCENES } from './ui-capture-image-assets.mjs';
import { IMAGE_GENERATE_FLOWS, IMAGE_GENERATE_SCENES } from './ui-capture-image-generate.mjs';
import { PROMPTS_LEAVE_FLOWS, PROMPTS_LEAVE_SCENES } from './ui-capture-prompts-leave.mjs';
import { SETTINGS_LEAVE_FLOWS, SETTINGS_LEAVE_SCENES } from './ui-capture-settings-leave.mjs';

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
  // Both the old and the new label, so a `before` run still finds the button.
  await page.getByRole('button', { name: /允许|Allow|同意授权|Authorize/ }).waitFor();
}

/** Answers the consent page's read in-process: the fixture cannot fetch a real app's metadata, nor fail on demand. */
async function stubPending(page, response) {
  await page.route('**/api/oauth/pending?*', (route) => route.fulfill(response));
}

/** The CIMD pending fixture the domain, partial and long-name scenes share. */
function stubCimdPending(page, ctx, clientName) {
  return stubPending(page, {
    json: {
      client_id: 'https://claude.ai/oauth/claude-code-client-metadata',
      client_name: clientName,
      redirect_uri: 'http://localhost:54321/callback',
      scope: 'mcp',
      resource: `${ctx.origin}/mcp`,
      state: null,
    },
  });
}

/** @type {readonly { id: string, afterOnly?: boolean, run: (page: import('@playwright/test').Page, ctx: CaptureContext) => Promise<void> }[]} */
export const SCENES = [
  {
    id: 'overview-status',
    async run(page) {
      await page.goto('/');
      await page.getByText(/机器人状态|Bot status/).scrollIntoViewIfNeeded();
    },
  },
  {
    id: 'api-keys',
    async run(page) {
      await page.goto('/api-keys');
      await page.getByRole('main').waitFor();
    },
  },
  // The permission text under the mode select changes with the mode, so each mode with a caveat gets a scene.
  ...['read_paid', 'all'].map((mode) => ({
    id: `api-keys-mode-${mode.replace('_', '-')}`,
    async run(page) {
      await page.goto('/api-keys');
      await page.getByRole('button', { name: /创建 API 密钥|Create API key/ }).click();
      await page.getByRole('dialog').getByRole('combobox').selectOption(mode);
    },
  })),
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
      await stubCimdPending(page, ctx, 'Claude Code');
      await openConsent(page, await ctx.authorizeUrl());
    },
  },
  {
    id: 'oauth-consent-partial',
    // The baseline has no write checkbox to untick, so only the new build can show it.
    afterOnly: true,
    async run(page, ctx) {
      await stubCimdPending(page, ctx, 'Claude Code');
      await openConsent(page, await ctx.authorizeUrl());
      // Untick the write extra, so the capture shows read + paid only.
      await page.getByRole('checkbox', { name: /写入|Write/ }).click();
    },
  },
  {
    id: 'oauth-consent-long-name',
    async run(page, ctx) {
      // One unbroken run: the header and the request sentence have to wrap it.
      await stubCimdPending(page, ctx, 'Supercalifragilisticexpialidocious'.repeat(4));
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
  {
    id: 'not-found',
    async run(page) {
      await page.goto('/no-such-page');
      await page
        .getByRole('main')
        .getByText(/404|Not Found/)
        .first()
        .waitFor();
    },
  },
  // Both labels so a baseline taken before the rename still reaches the same page.
  {
    id: 'recurring-alarms-page',
    async run(page) {
      await page.goto('/recurring-alarms');
      await page.getByRole('heading', { name: /循环闹钟|定时任务/, level: 1 }).waitFor();
    },
  },
  {
    id: 'recurring-alarms-new-dialog',
    async run(page) {
      await page.goto('/recurring-alarms');
      await page.getByRole('button', { name: /新建循环闹钟|新建定时任务/ }).click();
      await page.getByRole('dialog', { name: /新建循环闹钟|新建定时任务/ }).waitFor();
    },
  },
  ...IMAGE_GENERATE_SCENES,
  ...IMAGE_ASSETS_SCENES,
  ...CHAT_OPTIONS_SCENES,
  ...SETTINGS_LEAVE_SCENES,
  ...PROMPTS_LEAVE_SCENES,
  ...AUDIT_SCENES,
];

async function pause(page) {
  await page.waitForTimeout(700);
}

/** The mode the API keys page shows for each of the server's four values. */
const MODE_LABEL = {
  all: /全部|All/,
  read: /只读|Read only/,
  read_write: /读写|Read \+ write/,
  read_paid: /读取和计费|Read \+ paid/,
};

/** The JSON bodies of the consent POSTs, so a flow can assert the mode the two boxes folded into. */
function consentPosts(page) {
  const bodies = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/api/oauth/consent')) {
      bodies.push(JSON.parse(request.postData() ?? '{}'));
    }
  });
  return bodies;
}

/** Approve from the consent page and land on the client's redirect address. */
async function approve(page) {
  await page.getByRole('button', { name: /同意授权|Authorize/ }).click();
  await page.waitForURL(/chatgpt\.com\/connector_platform_oauth_redirect/);
  await page.getByRole('heading', { name: 'Authorized' }).waitFor();
}

/** The grant the API keys page lists for the app, asserted against the mode key it stands for. */
async function expectGrant(page, mode) {
  await page.goto('/api-keys');
  await page.getByRole('cell', { name: 'ChatGPT' }).first().waitFor();
  // The list is newest first, so the first row is the grant this flow just made.
  const row = page.getByRole('row').filter({ hasText: 'ChatGPT' }).first();
  await expect(row).toContainText(MODE_LABEL[mode]);
  await expect(row).toContainText(/有效|Active/);
}

/** Tabs until the target holds focus, which is also what scrolls it into view. */
async function tabTo(page, target, limit = 30) {
  for (let step = 0; step < limit; step += 1) {
    await page.keyboard.press('Tab');
    if (await target.evaluate((element) => element === document.activeElement)) {
      return;
    }
  }
  assert.fail('Tab never reached the target');
}

/**
 * The consent flows. Every one asserts the mode the server was sent and, where
 * the flow exchanges the code, the grant the API keys page then lists, so the
 * recording is not the only evidence.
 */
export const CONSENT_FLOWS = [
  {
    id: 'oauth-consent-defaults-all',
    async run(page, ctx) {
      const request = await ctx.authorizeRequest();
      const posts = consentPosts(page);
      await openConsent(page, request.url);
      // Read is a settled fact rather than a control, and both extras start ticked.
      await expect(page.getByRole('checkbox')).toHaveCount(2);
      await expect(page.getByRole('checkbox', { name: /写入|Write/ })).toBeChecked();
      await expect(page.getByRole('checkbox', { name: /计费操作|Billed operations/ })).toBeChecked();
      await expect(page.getByRole('heading', { name: /基本权限|Basic permissions/ })).toBeVisible();
      await expect(page.getByRole('heading', { name: /额外权限|Extra permissions/ })).toBeVisible();
      await pause(page);
      await approve(page);
      assert.equal(posts.length, 1, `approving posted ${posts.length} times`);
      assert.equal(posts[0].mode, 'all', `untouched defaults sent mode ${String(posts[0].mode)}`);
      await ctx.exchangeCode(request, page.url());
      await expectGrant(page, 'all');
      await pause(page);
    },
  },
  {
    id: 'oauth-consent-none-read',
    async run(page, ctx) {
      const request = await ctx.authorizeRequest();
      const posts = consentPosts(page);
      await openConsent(page, request.url);
      await page.getByRole('checkbox', { name: /写入|Write/ }).click();
      await page.getByRole('checkbox', { name: /计费操作|Billed operations/ }).click();
      await expect(page.getByRole('checkbox', { name: /写入|Write/ })).not.toBeChecked();
      await expect(page.getByRole('checkbox', { name: /计费操作|Billed operations/ })).not.toBeChecked();
      await pause(page);
      await approve(page);
      assert.equal(posts.length, 1, `approving posted ${posts.length} times`);
      assert.equal(posts[0].mode, 'read', `two unticked boxes sent mode ${String(posts[0].mode)}`);
      await ctx.exchangeCode(request, page.url());
      await expectGrant(page, 'read');
      await pause(page);
    },
  },
  {
    id: 'oauth-consent-approve-failure',
    async run(page, ctx) {
      const request = await ctx.authorizeRequest();
      const posts = consentPosts(page);
      let failed = false;
      await page.route('**/api/oauth/consent', async (route) => {
        if (route.request().method() === 'POST' && !failed) {
          failed = true;
          await route.fulfill({
            status: 503,
            json: { error: 'unavailable', message: 'The panel is restarting' },
          });
          return;
        }
        await route.fallback();
      });
      await openConsent(page, request.url);
      // One extra off, so the failure has a choice to preserve.
      await page.getByRole('checkbox', { name: /计费操作|Billed operations/ }).click();
      await expect(page.getByRole('checkbox', { name: /计费操作|Billed operations/ })).not.toBeChecked();
      await pause(page);
      await page.getByRole('button', { name: /同意授权|Authorize/ }).click();
      // The unverified-app warning is an alert too, so name the failure itself.
      await expect(page.getByRole('alert').filter({ hasText: /unavailable|The panel is restarting/ })).toBeVisible();
      // The choices survive the failure, and the page takes a second try.
      await expect(page.getByRole('checkbox', { name: /写入|Write/ })).toBeChecked();
      await expect(page.getByRole('checkbox', { name: /计费操作|Billed operations/ })).not.toBeChecked();
      await expect(page.getByRole('button', { name: /同意授权|Authorize/ })).toBeEnabled();
      await pause(page);
      await approve(page);
      assert.equal(posts.length, 2, `approving posted ${posts.length} times`);
      assert.equal(posts[1].mode, 'read_write', `the retry sent mode ${String(posts[1].mode)}`);
      await ctx.exchangeCode(request, page.url());
      await expectGrant(page, 'read_write');
      await pause(page);
    },
  },
  {
    id: 'oauth-consent-load-retry',
    async run(page, ctx) {
      let failed = false;
      await page.route('**/api/oauth/pending?*', async (route) => {
        if (!failed) {
          failed = true;
          await route.fulfill({
            status: 503,
            json: { error: 'unavailable', message: 'The panel is restarting' },
          });
          return;
        }
        await route.fallback();
      });
      await page.goto(await ctx.authorizeUrl());
      await page.getByRole('button', { name: /重试|Retry/ }).waitFor();
      await expect(page.getByRole('alert')).toContainText(/unavailable|The panel is restarting/);
      await pause(page);
      await page.getByRole('button', { name: /重试|Retry/ }).click();
      await page.getByRole('button', { name: /同意授权|Authorize/ }).waitFor();
      await expect(page.getByRole('checkbox', { name: /写入|Write/ })).toBeChecked();
      await pause(page);
    },
  },
  {
    id: 'oauth-consent-invalid-no-retry',
    async run(page, ctx) {
      await stubPending(page, {
        status: 400,
        json: { error: 'invalid_request', message: 'redirect_uri is not registered for this client' },
      });
      await page.goto(await ctx.authorizeUrl());
      await expect(page.getByRole('heading', { name: /授权请求无效|Invalid authorization request/ })).toBeVisible();
      // A 400 means the request itself is wrong, so there is nothing to retry.
      await expect(page.getByRole('button', { name: /重试|Retry/ })).toHaveCount(0);
      await expect(page.getByRole('checkbox')).toHaveCount(0);
      await expect(page.getByRole('button', { name: /同意授权|Authorize/ })).toHaveCount(0);
      await pause(page);
    },
  },
  {
    id: 'oauth-consent-double-click',
    async run(page, ctx) {
      const request = await ctx.authorizeRequest();
      const posts = consentPosts(page);
      await openConsent(page, request.url);
      await pause(page);
      await page.getByRole('button', { name: /同意授权|Authorize/ }).dblclick();
      await page.waitForURL(/chatgpt\.com\/connector_platform_oauth_redirect/);
      await page.getByRole('heading', { name: 'Authorized' }).waitFor();
      assert.equal(posts.length, 1, `a double click posted ${posts.length} times`);
      assert.equal(posts[0].mode, 'all', `the double click sent mode ${String(posts[0].mode)}`);
      await ctx.exchangeCode(request, page.url());
      await pause(page);
    },
  },
  {
    id: 'oauth-consent-mobile-keyboard',
    viewport: { id: 'mobile', width: 390, height: 844 },
    colorScheme: 'dark',
    async run(page, ctx) {
      const request = await ctx.authorizeRequest();
      const posts = consentPosts(page);
      await openConsent(page, request.url);
      assert.equal(await page.evaluate(() => window.innerWidth), 390);
      assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
      // The card outgrows the viewport, so the buttons start below the fold.
      assert(
        await page.evaluate(() => document.documentElement.scrollHeight > window.innerHeight),
        'the 390x844 page did not scroll',
      );
      await page.mouse.wheel(0, 600);
      await pause(page);
      // Keyboard only from here on: Tab to the write box, Space to untick it,
      // then Tab to Authorize and Enter.
      const write = page.getByRole('checkbox', { name: /写入|Write/ });
      await tabTo(page, write);
      await page.keyboard.press('Space');
      await expect(write).not.toBeChecked();
      await pause(page);
      await tabTo(page, page.getByRole('button', { name: /同意授权|Authorize/ }));
      await page.keyboard.press('Enter');
      await page.waitForURL(/chatgpt\.com\/connector_platform_oauth_redirect/);
      await page.getByRole('heading', { name: 'Authorized' }).waitFor();
      assert.equal(posts.length, 1, `the keyboard flow posted ${posts.length} times`);
      assert.equal(posts[0].mode, 'read_paid', `the keyboard flow sent mode ${String(posts[0].mode)}`);
      await pause(page);
    },
  },
  {
    id: 'oauth-not-found',
    async run(page, ctx) {
      await page.goto('/no-such-page-at-all');
      await expect(page.getByText('404', { exact: true })).toBeVisible();
      await expect(page.getByText(/这个页面不存在|This page does not exist/)).toBeVisible();
      // Inside the shell: the main navigation is still there around the 404.
      await expect(page.getByRole('navigation', { name: /主导航|Main navigation/ })).toBeVisible();
      await pause(page);
      await page.getByRole('link', { name: /返回首页|Back to home/ }).click();
      await page.waitForURL((url) => url.origin === ctx.origin && url.pathname === '/');
      await page.getByRole('main').waitFor();
      await pause(page);
    },
  },
];

export const RECORD_FLOWS = [
  {
    id: 'oauth-consent-allow',
    async run(page, ctx) {
      const posts = consentPosts(page);
      await openConsent(page, await ctx.authorizeUrl());
      await pause(page);
      // Untick one extra before approving, so the recorded grant is read + paid.
      await page.getByRole('checkbox', { name: /写入|Write/ }).click();
      await pause(page);
      await approve(page);
      assert.equal(posts.length, 1, `approving posted ${posts.length} times`);
      assert.equal(posts[0].approve, true, 'the allow flow did not send approve: true');
      assert.equal(posts[0].mode, 'read_paid', `the allow flow sent mode ${String(posts[0].mode)}`);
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
      await page.getByRole('button', { name: /同意授权|Authorize/ }).click();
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
  ...CONSENT_FLOWS,
  ...IMAGE_GENERATE_FLOWS,
  ...IMAGE_ASSETS_FLOWS,
  ...CHAT_OPTIONS_FLOWS,
  ...SETTINGS_LEAVE_FLOWS,
  ...PROMPTS_LEAVE_FLOWS,
];
